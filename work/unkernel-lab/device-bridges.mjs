// SPDX-License-Identifier: AGPL-3.0-only
// Tabphone v9 native desktop hardware & UX bridges:
// 1. Landscape frame coordinate & wheel transforms (Portrait / Landscape L / Landscape R).
// 2. Native browser TouchEvent multi-touch forwarding (up to 5 IDTC fingers).
// 3. Hardware Gamepad API polling bridge (zero overhead when idle).
// 4. Simulated GPS location presets + validation.
// 5. Drag-and-drop photo/document classification & filename sanitization.
// 6. Feature-detected Microphone (PCM16) & Camera (JPEG) capture bridges.

import { HID_PAGE_KEYBOARD } from './hid-keyboard.mjs';

export const ORIENT_PORTRAIT = 1;
export const ORIENT_LANDSCAPE_LEFT = 3;
export const ORIENT_LANDSCAPE_RIGHT = 4;

export const GPS_PRESETS = [
  { id: 'sf', name: 'San Francisco', lat: 37.7749, lon: -122.4194 },
  { id: 'nyc', name: 'New York', lat: 40.7128, lon: -74.0060 },
  { id: 'ldn', name: 'London', lat: 51.5074, lon: -0.1278 },
  { id: 'ber', name: 'Berlin', lat: 52.5200, lon: 13.4050 },
  { id: 'tok', name: 'Tokyo', lat: 35.6762, lon: 139.6503 },
  { id: 'syd', name: 'Sydney', lat: -33.8688, lon: 151.2093 },
];

const clamp01 = (n) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));

/**
 * Maps normalized pointer/touch coordinates (nx, ny) in the visible #phone frame
 * into the portrait iOS digitizer coordinate space [0, 1] x [0, 1].
 * - Portrait (1): identity
 * - Landscape L (3, canvas rotated -90deg CCW): portrait x = 1 - ny, y = nx
 * - Landscape R (4, canvas rotated +90deg CW):  portrait x = ny, y = 1 - nx
 */
export function mapScreenPoint(nx, ny, orient = ORIENT_PORTRAIT) {
  const x = clamp01(nx);
  const y = clamp01(ny);
  if (orient === ORIENT_LANDSCAPE_LEFT) {
    return { x: clamp01(1 - y), y: x };
  }
  if (orient === ORIENT_LANDSCAPE_RIGHT) {
    return { x: y, y: clamp01(1 - x) };
  }
  return { x, y };
}

/**
 * Rotates desktop scroll wheel deltas (dx, dy) into the portrait iOS digitizer frame.
 */
export function rotateWheelDelta(dx, dy, orient = ORIENT_PORTRAIT) {
  if (orient === ORIENT_LANDSCAPE_LEFT) return { dx: -dy, dy: dx };
  if (orient === ORIENT_LANDSCAPE_RIGHT) return { dx: dy, dy: -dx };
  return { dx, dy };
}

export function validateLocation(lat, lon) {
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  return { lat: Math.round(la * 1e6) / 1e6, lon: Math.round(lo * 1e6) / 1e6 };
}

export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
const PHOTO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.heic', '.webp', '.gif']);
const DOC_EXTS = new Set(['.pdf', '.txt', '.md', '.json', '.csv', '.zip', '.html', '.svg']);

export function sanitizeGuestFilename(name) {
  const base = String(name || 'file').replace(/^.*[/\\]/, '').replace(/[^A-Za-z0-9._-]/g, '_');
  const trimmed = base.replace(/^\.+/, '') || 'import.bin';
  return trimmed.slice(0, 120);
}

export function classifyDroppedFile(file) {
  if (!file || typeof file.name !== 'string') return { kind: 'unsupported', reason: 'Invalid file' };
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.ipa')) return { kind: 'ipa', safeName: sanitizeGuestFilename(file.name) };
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '';
  if (file.size <= 0) return { kind: 'unsupported', reason: 'Empty file' };
  if (file.size > MAX_IMPORT_BYTES) return { kind: 'unsupported', reason: 'File exceeds 32 MiB limit' };
  if (PHOTO_EXTS.has(ext)) return { kind: 'photo', safeName: sanitizeGuestFilename(file.name) };
  if (DOC_EXTS.has(ext)) return { kind: 'document', safeName: sanitizeGuestFilename(file.name) };
  return { kind: 'unsupported', reason: `Unsupported file type (${ext || 'unknown'})` };
}

export function hasNonAscii(text) {
  if (typeof text !== 'string') return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x7e && c !== 0x0a && c !== 0x0d && c !== 0x09) return true;
  }
  return false;
}

/**
 * Multi-touch TouchEvent -> Carryseed IDTC finger slots (0..4).
 * Uses a 5-slot active identifier table so simultaneous multi-finger gestures
 * (pinch, rotate, two-finger scroll) forward natively on touchscreens, with
 * zero-latency 125 Hz (8 ms) per-finger move coalescing matching bindPointer().
 */
export function createMultiTouchBridge({
  getFrameRect,
  getOrientation,
  send,
  stamp,
  coalesceMs = 8,
  now = () => performance.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  const slots = new Array(5).fill(null);
  const pendingMoves = new Array(5).fill(null);
  const lastMoveSent = new Float64Array(5);
  let moveTimer = 0;

  const allocSlot = (id) => {
    const existing = slots.indexOf(id);
    if (existing >= 0) return existing;
    const free = slots.indexOf(null);
    if (free < 0) return -1;
    slots[free] = id;
    lastMoveSent[free] = 0;
    pendingMoves[free] = null;
    return free;
  };
  const releaseSlot = (id) => {
    const idx = slots.indexOf(id);
    if (idx >= 0) slots[idx] = null;
    return idx;
  };

  function flushPending(finger = -1) {
    const fn = send();
    if (!fn) {
      if (finger >= 0) pendingMoves[finger] = null;
      else pendingMoves.fill(null);
      return;
    }
    const ts = now();
    if (finger >= 0) {
      const ev = pendingMoves[finger];
      if (ev) {
        pendingMoves[finger] = null;
        lastMoveSent[finger] = ts;
        fn(ev);
      }
      return;
    }
    moveTimer = 0;
    let nextWait = Infinity;
    for (let i = 0; i < 5; i++) {
      const ev = pendingMoves[i];
      if (!ev) continue;
      const wait = coalesceMs - (ts - lastMoveSent[i]);
      if (wait <= 0) {
        pendingMoves[i] = null;
        lastMoveSent[i] = ts;
        fn(ev);
      } else if (wait < nextWait) {
        nextWait = wait;
      }
    }
    if (nextWait < Infinity && !moveTimer) {
      moveTimer = setTimer(() => flushPending(-1), nextWait);
    }
  }

  function handle(phase, event) {
    const fn = send();
    if (!fn) return false;
    const rect = getFrameRect();
    if (!rect || !rect.width || !rect.height) return false;
    const orient = getOrientation();
    const list = event.changedTouches || [];
    let sentAny = false;
    const ts = phase === 1 && coalesceMs > 0 ? now() : 0;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const finger = phase === 0 ? allocSlot(t.identifier)
        : phase >= 2 ? releaseSlot(t.identifier)
        : slots.indexOf(t.identifier);
      if (finger < 0) continue;
      const nx = (t.clientX - rect.left) / rect.width;
      const ny = (t.clientY - rect.top) / rect.height;
      const pt = mapScreenPoint(nx, ny, orient);
      const ev = {
        phase,
        finger,
        ...(stamp ? { at: stamp(event) } : {}),
        x: pt.x,
        y: pt.y,
      };
      if (phase === 1 && coalesceMs > 0) {
        const wait = coalesceMs - (ts - lastMoveSent[finger]);
        if (wait <= 0) {
          pendingMoves[finger] = null;
          lastMoveSent[finger] = ts;
          fn(ev);
          sentAny = true;
        } else {
          pendingMoves[finger] = ev;
          if (!moveTimer) moveTimer = setTimer(() => flushPending(-1), wait);
        }
      } else {
        if (phase >= 2) {
          flushPending(finger);
          lastMoveSent[finger] = 0;
        }
        fn(ev);
        sentAny = true;
      }
    }
    return sentAny;
  }

  return {
    activeCount: () => slots.filter((s) => s !== null).length,
    onTouchStart: (e) => handle(0, e),
    onTouchMove: (e) => handle(1, e),
    onTouchEnd: (e) => handle(2, e),
    onTouchCancel: (e) => handle(3, e),
    reset() {
      if (moveTimer) {
        clearTimer(moveTimer);
        moveTimer = 0;
      }
      pendingMoves.fill(null);
      lastMoveSent.fill(0);
      const fn = send();
      for (let i = 0; i < slots.length; i++) {
        if (slots[i] !== null) {
          fn?.({ phase: 3, finger: i, x: 0.5, y: 0.5 });
          slots[i] = null;
        }
      }
    },
  };
}

// Standard W3C MFi / Extended Gamepad button index -> HID keyboard/consumer mapping.
const GAMEPAD_MAP = [
  { btn: 0, page: HID_PAGE_KEYBOARD, key: 0x28 }, // A -> Enter
  { btn: 1, page: HID_PAGE_KEYBOARD, key: 0x29 }, // B -> Escape
  { btn: 2, page: HID_PAGE_KEYBOARD, key: 0x2c }, // X -> Space
  { btn: 3, page: HID_PAGE_KEYBOARD, key: 0x1c }, // Y -> Y
  { btn: 4, page: HID_PAGE_KEYBOARD, key: 0x14 }, // L1 -> Q
  { btn: 5, page: HID_PAGE_KEYBOARD, key: 0x08 }, // R1 -> E
  { btn: 6, page: HID_PAGE_KEYBOARD, key: 0xe1 }, // L2 -> Left Shift
  { btn: 7, page: HID_PAGE_KEYBOARD, key: 0xe5 }, // R2 -> Right Shift
  { btn: 8, page: HID_PAGE_KEYBOARD, key: 0x2b }, // Select -> Tab
  { btn: 9, page: HID_PAGE_KEYBOARD, key: 0x28 }, // Start -> Enter
  { btn: 10, page: HID_PAGE_KEYBOARD, key: 0x09 }, // L3 -> F
  { btn: 11, page: HID_PAGE_KEYBOARD, key: 0x0a }, // R3 -> G
  { btn: 12, page: HID_PAGE_KEYBOARD, key: 0x52 }, // D-Pad Up -> Up Arrow
  { btn: 13, page: HID_PAGE_KEYBOARD, key: 0x51 }, // D-Pad Down -> Down Arrow
  { btn: 14, page: HID_PAGE_KEYBOARD, key: 0x50 }, // D-Pad Left -> Left Arrow
  { btn: 15, page: HID_PAGE_KEYBOARD, key: 0x4f }, // D-Pad Right -> Right Arrow
  { btn: 16, page: 12, key: 64 },                  // Guide/Home -> iOS Home
];

/**
 * Hardware Gamepad polling bridge with strictly zero overhead when no gamepad
 * is connected. Emits edge-triggered HID keyboard/consumer events only on state changes.
 */
export function createGamepadBridge({
  send,
  onStatus = null,
  env = globalThis,
}) {
  const held = new Map(); // token -> { page, key }
  let rafId = 0;
  let active = false;
  let lastLabel = '';

  const setKey = (token, page, key, down) => {
    const was = held.has(token);
    if (down === was) return;
    const fn = send();
    if (down) {
      if (!fn) return;
      held.set(token, { page, key });
      fn({ page, key, down: true });
    } else {
      held.delete(token);
      fn?.({ page, key, down: false });
    }
  };

  function releaseAll() {
    const fn = send();
    for (const { page, key } of held.values()) {
      fn?.({ page, key, down: false });
    }
    held.clear();
  }

  function pollOnce() {
    const pads = typeof env.navigator?.getGamepads === 'function'
      ? [...env.navigator.getGamepads()].filter(Boolean)
      : [];
    const label = pads.length ? `${pads.length} connected (${pads[0].id.slice(0, 36)})` : 'No gamepad';
    if (label !== lastLabel) {
      lastLabel = label;
      onStatus?.({ connected: pads.length, label });
    }
    if (!pads.length) {
      releaseAll();
      active = false;
      rafId = 0;
      return;
    }
    const pad = pads[0];
    const btns = pad.buttons || [];
    for (const m of GAMEPAD_MAP) {
      const pressed = !!(btns[m.btn]?.pressed || (btns[m.btn]?.value > 0.5));
      setKey('b' + m.btn, m.page, m.key, pressed);
    }
    const ax = pad.axes?.[0] || 0;
    const ay = pad.axes?.[1] || 0;
    const rx = pad.axes?.[2] || 0;
    const ry = pad.axes?.[3] || 0;
    const dead = 0.35;
    setKey('ax-', HID_PAGE_KEYBOARD, 0x50, ax < -dead);
    setKey('ax+', HID_PAGE_KEYBOARD, 0x4f, ax > dead);
    setKey('ay-', HID_PAGE_KEYBOARD, 0x52, ay < -dead);
    setKey('ay+', HID_PAGE_KEYBOARD, 0x51, ay > dead);
    setKey('rx-', HID_PAGE_KEYBOARD, 0x0d, rx < -dead); // J
    setKey('rx+', HID_PAGE_KEYBOARD, 0x0f, rx > dead);  // L
    setKey('ry-', HID_PAGE_KEYBOARD, 0x0c, ry < -dead); // I
    setKey('ry+', HID_PAGE_KEYBOARD, 0x0e, ry > dead);  // K
  }

  function tick() {
    if (!active) { rafId = 0; return; }
    pollOnce();
    if (active && typeof env.requestAnimationFrame === 'function') {
      rafId = env.requestAnimationFrame(tick);
    }
  }

  function startLoop() {
    if (active) return;
    active = true;
    pollOnce();
    if (active && !rafId && typeof env.requestAnimationFrame === 'function') {
      rafId = env.requestAnimationFrame(tick);
    }
  }

  const onConnect = () => startLoop();
  const onDisconnect = () => pollOnce();

  if (typeof env.addEventListener === 'function') {
    env.addEventListener('gamepadconnected', onConnect);
    env.addEventListener('gamepaddisconnected', onDisconnect);
  }

  return {
    pollOnce,
    releaseAll,
    dispose() {
      active = false;
      if (rafId && typeof env.cancelAnimationFrame === 'function') env.cancelAnimationFrame(rafId);
      rafId = 0;
      releaseAll();
      if (typeof env.removeEventListener === 'function') {
        env.removeEventListener('gamepadconnected', onConnect);
        env.removeEventListener('gamepaddisconnected', onDisconnect);
      }
    },
  };
}

/**
 * Feature-detected browser Microphone (16 kHz PCM16 level + frame capture) and
 * Camera (640x480 JPEG snapshot stream) bridge. Never prompts unless toggled by user.
 */
export function createMediaBridge({ send, onMicStatus = null, onCamStatus = null, env = globalThis }) {
  let micStream = null;
  let micCtx = null;
  let micTimer = 0;
  let camStream = null;
  let camVideo = null;
  let camCanvas = null;
  let camTimer = 0;

  const supported = !!(env.navigator?.mediaDevices?.getUserMedia);

  async function toggleMic() {
    if (micStream) {
      stopMic();
      return false;
    }
    if (!supported) {
      onMicStatus?.('Unavailable in this browser');
      return false;
    }
    try {
      micStream = await env.navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const Ctx = env.AudioContext || env.webkitAudioContext;
      if (Ctx) {
        micCtx = new Ctx({ sampleRate: 16000 });
        const src = micCtx.createMediaStreamSource(micStream);
        const analyser = micCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        micTimer = setInterval(() => {
          if (!micStream) return;
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          const pcm = new Int16Array(buf.length);
          for (let i = 0; i < buf.length; i++) {
            const s = Math.max(-1, Math.min(1, buf[i]));
            sum += s * s;
            pcm[i] = (s * 32767) | 0;
          }
          const rms = Math.sqrt(sum / buf.length);
          const db = rms > 1e-5 ? Math.round(20 * Math.log10(rms)) : -60;
          onMicStatus?.(`Active · ${db} dB`);
          send()?.({ media: 'mic', pcm: new Uint8Array(pcm.buffer) });
        }, 200);
      } else {
        onMicStatus?.('Active');
      }
      return true;
    } catch (err) {
      stopMic();
      onMicStatus?.(err?.name === 'NotAllowedError' ? 'Permission denied' : 'No microphone');
      return false;
    }
  }

  function stopMic() {
    if (micTimer) { clearInterval(micTimer); micTimer = 0; }
    if (micCtx) { void micCtx.close().catch(() => {}); micCtx = null; }
    if (micStream) {
      for (const t of micStream.getTracks()) t.stop();
      micStream = null;
    }
    onMicStatus?.('Off');
  }

  async function toggleCamera() {
    if (camStream) {
      stopCamera();
      return false;
    }
    if (!supported) {
      onCamStatus?.('Unavailable in this browser');
      return false;
    }
    try {
      camStream = await env.navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } });
      const track = camStream.getVideoTracks()[0];
      const settings = track?.getSettings?.() || {};
      const w = settings.width || 640;
      const h = settings.height || 480;
      if (typeof document !== 'undefined') {
        camVideo = document.createElement('video');
        camVideo.muted = true;
        camVideo.playsInline = true;
        camVideo.srcObject = camStream;
        await camVideo.play().catch(() => {});
        camCanvas = document.createElement('canvas');
        camCanvas.width = Math.min(w, 640);
        camCanvas.height = Math.min(h, 480);
        const ctx = camCanvas.getContext('2d');
        camTimer = setInterval(() => {
          if (!camStream || !camVideo || camVideo.readyState < 2 || !ctx) return;
          ctx.drawImage(camVideo, 0, 0, camCanvas.width, camCanvas.height);
          camCanvas.toBlob((blob) => {
            if (!blob || !camStream) return;
            blob.arrayBuffer().then((ab) => {
              send()?.({ media: 'camera', jpeg: new Uint8Array(ab), width: camCanvas.width, height: camCanvas.height });
            }).catch(() => {});
          }, 'image/jpeg', 0.72);
        }, 500);
      }
      onCamStatus?.(`Active · ${w}×${h}`);
      return true;
    } catch (err) {
      stopCamera();
      onCamStatus?.(err?.name === 'NotAllowedError' ? 'Permission denied' : 'No camera');
      return false;
    }
  }

  function stopCamera() {
    if (camTimer) { clearInterval(camTimer); camTimer = 0; }
    if (camVideo) { camVideo.srcObject = null; camVideo = null; }
    camCanvas = null;
    if (camStream) {
      for (const t of camStream.getTracks()) t.stop();
      camStream = null;
    }
    onCamStatus?.('Off');
  }

  return {
    supported,
    isMicActive: () => !!micStream,
    isCameraActive: () => !!camStream,
    toggleMic,
    stopMic,
    toggleCamera,
    stopCamera,
    dispose() {
      stopMic();
      stopCamera();
    },
  };
}
