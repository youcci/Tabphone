// SPDX-License-Identifier: AGPL-3.0-only
// Desktop KeyboardEvent -> USB HID Usage Page 0x07 mapping, ASCII clipboard
// paste synthesizer, and synchronized two-finger pinch/rotate gesture helpers
// matching Carryseed kernel/hostlink.h ('IDKY', 'IDTC', 'IDCR', 'IDSN').

export const HID_PAGE_KEYBOARD = 0x07;
export const HID_PAGE_CONSUMER = 0x0c;
export const HID_LEFT_SHIFT = 0xe1;

export const CODE_TO_HID = Object.freeze({
  KeyA: 0x04, KeyB: 0x05, KeyC: 0x06, KeyD: 0x07, KeyE: 0x08, KeyF: 0x09,
  KeyG: 0x0a, KeyH: 0x0b, KeyI: 0x0c, KeyJ: 0x0d, KeyK: 0x0e, KeyL: 0x0f,
  KeyM: 0x10, KeyN: 0x11, KeyO: 0x12, KeyP: 0x13, KeyQ: 0x14, KeyR: 0x15,
  KeyS: 0x16, KeyT: 0x17, KeyU: 0x18, KeyV: 0x19, KeyW: 0x1a, KeyX: 0x1b,
  KeyY: 0x1c, KeyZ: 0x1d,
  Digit1: 0x1e, Digit2: 0x1f, Digit3: 0x20, Digit4: 0x21, Digit5: 0x22,
  Digit6: 0x23, Digit7: 0x24, Digit8: 0x25, Digit9: 0x26, Digit0: 0x27,
  Enter: 0x28, NumpadEnter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b,
  Space: 0x2c, Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30,
  Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35, Comma: 0x36,
  Period: 0x37, Slash: 0x38, CapsLock: 0x39,
  F1: 0x3a, F2: 0x3b, F3: 0x3c, F4: 0x3d, F5: 0x3e, F6: 0x3f,
  F7: 0x40, F8: 0x41, F9: 0x42, F10: 0x43, F11: 0x44, F12: 0x45,
  Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e,
  ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3,
  ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
});

const ASCII_MAP = new Map([
  ['\n', [0x28, false]], ['\r', [0x28, false]], ['\t', [0x2b, false]], [' ', [0x2c, false]],
  ['-', [0x2d, false]], ['_', [0x2d, true]], ['=', [0x2e, false]], ['+', [0x2e, true]],
  ['[', [0x2f, false]], ['{', [0x2f, true]], [']', [0x30, false]], ['}', [0x30, true]],
  ['\\', [0x31, false]], ['|', [0x31, true]], [';', [0x33, false]], [':', [0x33, true]],
  ["'", [0x34, false]], ['"', [0x34, true]], ['`', [0x35, false]], ['~', [0x35, true]],
  [',', [0x36, false]], ['<', [0x36, true]], ['.', [0x37, false]], ['>', [0x37, true]],
  ['/', [0x38, false]], ['?', [0x38, true]],
  ['!', [0x1e, true]], ['@', [0x1f, true]], ['#', [0x20, true]], ['$', [0x21, true]],
  ['%', [0x22, true]], ['^', [0x23, true]], ['&', [0x24, true]], ['*', [0x25, true]],
  ['(', [0x26, true]], [')', [0x27, true]],
]);

export function codeToHid(code) {
  return CODE_TO_HID[code] ?? 0;
}

export function charToHid(ch) {
  if (!ch || ch.length !== 1) return null;
  const c = ch.charCodeAt(0);
  if (c >= 97 && c <= 122) return { key: 0x04 + (c - 97), shift: false };
  if (c >= 65 && c <= 90) return { key: 0x04 + (c - 65), shift: true };
  if (c >= 49 && c <= 57) return { key: 0x1e + (c - 49), shift: false };
  if (c === 48) return { key: 0x27, shift: false };
  const mapped = ASCII_MAP.get(ch);
  return mapped ? { key: mapped[0], shift: mapped[1] } : null;
}

export function textToHidBatch(text, maxChars = 512) {
  const batch = [];
  const s = String(text ?? '').slice(0, maxChars);
  for (let i = 0; i < s.length; i++) {
    const info = charToHid(s[i]);
    if (!info) continue;
    if (info.shift) batch.push({ page: HID_PAGE_KEYBOARD, key: HID_LEFT_SHIFT, down: true, delay: 0.008 });
    batch.push({ page: HID_PAGE_KEYBOARD, key: info.key, down: true, delay: 0.012 });
    batch.push({ page: HID_PAGE_KEYBOARD, key: info.key, down: false, delay: 0.012 });
    if (info.shift) batch.push({ page: HID_PAGE_KEYBOARD, key: HID_LEFT_SHIFT, down: false, delay: 0.008 });
  }
  return batch;
}

const clamp = (n, lo = 0.04, hi = 0.96) => Math.min(hi, Math.max(lo, n));

// Generates a synchronized dual-finger (finger 0 + finger 1) pinch or rotate
// gesture around normalized panel center (cx, cy).
// zoomIn > 0 diverges fingers (pinch out / zoom in); zoomIn < 0 converges (zoom out).
export function pinchGestureBatch({
  cx = 0.5,
  cy = 0.5,
  zoomIn = 1,
  rotateRad = 0,
  steps = 8,
} = {}) {
  const x0 = clamp(cx, 0.18, 0.82);
  const y0 = clamp(cy, 0.18, 0.82);
  const rStart = zoomIn >= 0 ? 0.08 : 0.22;
  const rEnd = zoomIn >= 0 ? 0.22 : 0.08;
  const baseAngle = 0.45; // diagonal separation looks natural for iOS pinch recognizers
  const batch = [];
  const n = Math.max(3, Math.min(20, steps | 0));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const r = rotateRad ? 0.15 : (rStart + (rEnd - rStart) * t);
    const a = baseAngle + rotateRad * t;
    const dx = Math.cos(a) * r;
    const dy = Math.sin(a) * r * (1170 / 2532);
    const phase = i === 0 ? 0 : 1;
    batch.push({ finger: 0, phase, x: clamp(x0 - dx), y: clamp(y0 - dy), delay: 0 });
    batch.push({ finger: 1, phase, x: clamp(x0 + dx), y: clamp(y0 + dy), delay: 0.016 });
  }
  const rFinal = rotateRad ? 0.15 : rEnd;
  const aFinal = baseAngle + rotateRad;
  const dx = Math.cos(aFinal) * rFinal;
  const dy = Math.sin(aFinal) * rFinal * (1170 / 2532);
  batch.push({ finger: 0, phase: 2, x: clamp(x0 - dx), y: clamp(y0 - dy), delay: 0 });
  batch.push({ finger: 1, phase: 2, x: clamp(x0 + dx), y: clamp(y0 + dy), delay: 0.016 });
  return batch;
}
