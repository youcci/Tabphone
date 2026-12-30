// touch-clock.mjs
var nowMs = () => performance.timeOrigin + performance.now();
function eventTime(e) {
  const t = e.timeStamp;
  return Number.isFinite(t) && t >= 0 && t <= performance.now() ? performance.timeOrigin + t : nowMs();
}

// frame-trace.mjs
function schema() {
  return {
    "input.receive": ["phase", "sourceMs", "inputSeq"],
    "input.write": ["phase", "durationMs", "inputSeq"],
    "guest.submit": ["client", "queue", "commandSeq", "bytes"],
    "displayWait.add": ["slot", "surface", "timeoutMs", "requested", "actual"],
    "displayWait.complete": ["slot", "surface", "outcome", "requested", "actual"],
    "metal.command": ["client", "commandSeq", "encodeMs", "uploadMs", "commandMs", "waitMs"],
    "gpu.submit": ["submitMs"],
    "scanout.stage": ["surface", "path"],
    "scanout.present": ["surface"],
    "scanout.hardware": ["surface", "swap"],
    "scanout.unstaged": ["surface"],
    "frame.receive": ["surface", "swap", "directGpu"],
    "jit.request": ["cpu", "slot", "gen", "bytes"],
    "jit.ready": ["cpu", "slot", "gen", "batchSize"],
    "jit.receive": ["cpu", "slot", "gen", "batchSize"],
    "jit.install": ["cpu", "slot", "gen", "batchSize", "installed", "durationMs"],
    "input.coalesce": ["phase", "inputSeq", "replacedBy"],
    "input.dispatch": ["phase", "inputSeq"],
    "input.guest": ["phase", "inputSeq"],
    "jit.compile_start": ["cpu", "slot", "gen", "batchSize"],
    "jit.tf_ready": ["cpu", "slot", "gen"],
    // Append only. Existing readers and writers agree on the earlier IDs.
    "jit.emit": ["cpu", "slot", "gen", "durationMs", "bytes"],
    "jit.compile": ["cpu", "slot", "gen", "durationMs", "batchSize"],
    "jit.firstExec": ["cpu", "slot", "gen", "sinceInstallMs"],
    "reenter.doorbell": ["durationMs"],
    "reenter.park": ["durationMs"],
    "swap.wait": ["durationMs", "slot", "surface", "signaled"],
    "pointer.reversal": []
  };
}
function createFrameTrace(capacity = 131072) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw Error("Invalid frame trace capacity");
  const kinds = Object.fromEntries(Object.keys(schema()).map((key, i) => [key, i]));
  return { buffer: new SharedArrayBuffer(64 * (capacity + 1)), timeOrigin: performance.timeOrigin, kinds };
}
function frameWriter({ buffer, timeOrigin, kinds }) {
  const words = new Uint32Array(buffer), values = new Float64Array(buffer), wide = new BigUint64Array(buffer);
  const capacity = buffer.byteLength / 64 - 1;
  const offset = performance.timeOrigin - timeOrigin;
  const pending = [];
  let current;
  function write(kind, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0) {
    if (kinds[kind] === void 0) throw Error("Unknown frame trace event " + kind);
    if (kind === "input.receive" && a >= 0 && a <= 3) {
      c = Atomics.add(words, 1, 1) + 1;
      if (pending.length === 256) pending.shift();
      pending.push({ phase: a, inputSeq: c, point: current });
      current = void 0;
    }
    const seq = Atomics.add(words, 0, 1) + 1;
    const i = 8 * (1 + (seq - 1) % capacity);
    Atomics.store(words, 2 * i, 0);
    words[2 * i + 1] = kinds[kind];
    values[i + 1] = offset + performance.now();
    values[i + 2] = a;
    values[i + 3] = b;
    values[i + 4] = c;
    if (typeof d === "bigint") {
      wide[i + 5] = d;
      wide[i + 6] = e;
    } else {
      values[i + 5] = d;
      values[i + 6] = e;
    }
    values[i + 7] = f;
    Atomics.store(words, 2 * i, seq);
    return kind === "input.receive" ? c : seq;
  }
  ;
  write.capture = ({ phase, x, y }) => {
    current = phase >= 0 && Number.isFinite(x) && Number.isFinite(y) ? [Math.fround(x), Math.fround(y)] : void 0;
  };
  write.dispatch = (phase, x, y) => {
    const at = pending.findIndex((e) => e.phase === phase && (!e.point || e.point[0] === x && e.point[1] === y));
    if (at < 0) return 0;
    const inputSeq = pending[at].inputSeq;
    for (const e of pending.splice(0, at + 1)) {
      if (e.phase === 1 && e.inputSeq !== inputSeq) write("input.coalesce", 1, e.inputSeq, inputSeq);
    }
    write("input.dispatch", phase, inputSeq);
    return inputSeq;
  };
  return write;
}
function frameSnapshot({ buffer, timeOrigin }) {
  const words = new Uint32Array(buffer), values = new Float64Array(buffer), wide = new BigUint64Array(buffer);
  const capacity = buffer.byteLength / 64 - 1;
  const total = Atomics.load(words, 0), events = [], fields = schema(), names2 = Object.keys(fields);
  const exact = (n) => n <= Number.MAX_SAFE_INTEGER ? Number(n) : n.toString();
  for (let seq = Math.max(1, total - capacity + 1); seq <= total; seq++) {
    const i = 8 * (1 + (seq - 1) % capacity);
    if (Atomics.load(words, 2 * i) !== seq) continue;
    const kind = names2[words[2 * i + 1]];
    const event = { seq, atMs: values[i + 1], kind };
    for (let j = 0; j < fields[kind].length; j++) {
      const field = fields[kind][j];
      event[field] = field === "requested" || field === "actual" ? exact(wide[i + 2 + j]) : values[i + 2 + j];
    }
    if (kind === "swap.wait") event.longWait = event.durationMs >= 33;
    if (kind === "displayWait.complete") event.outcome = event.outcome ? "signal" : "timeout";
    if (kind === "scanout.stage") event.path = ["cpu", "async", "gpu"][event.path];
    if (Atomics.load(words, 2 * i) === seq) events.push(event);
  }
  events.sort((a, b) => a.atMs - b.atMs || a.seq - b.seq);
  let delivered = 0, submitted = 0;
  const swaps = /* @__PURE__ */ new Map();
  for (const event of events) {
    if (event.kind === "input.guest") delivered = event.inputSeq;
    if (event.kind === "guest.submit") event.inputSeq = submitted = delivered;
    if (event.kind === "gpu.submit" || event.kind === "scanout.present" || event.kind === "scanout.hardware")
      event.inputSeq = submitted;
    if (event.kind === "scanout.hardware") swaps.set(event.swap, submitted);
  }
  for (const event of events) if (event.kind === "frame.receive") event.inputSeq = swaps.get(event.swap) ?? 0;
  return { timeOrigin, capacity, total, dropped: total - events.length, events };
}

// diagnostics.mjs
var Diagnostics = class {
  chunks = [];
  incidents = [];
  size = 0;
  partial = "";
  append(s) {
    this.chunks.push(s);
    this.size += s.length;
    if (this.size > 1048576 || this.chunks.length > 4096) {
      const recent = this.chunks.join("").slice(-9e5);
      this.chunks = [recent];
      this.size = recent.length;
    }
    const lines = (this.partial + s).split(/\r?\n/);
    this.partial = lines.pop().slice(-2048);
    for (const line of lines) {
      if (/ikernel: guest (?:fault |breakpoint |process ends on signal )/.test(line) || /abort_with_payload|BOOTEXIT=|kernel panic|pipeline rejected|metal link failed|fault at|fatal signal|segmentation fault|uncaught exception|terminated by signal|rejected (?:Metal buffer|GPU call)|WebGPU lost|kernel exited/i.test(line)) {
        this.incidents.push(line.slice(-2048));
        if (this.incidents.length > 64) this.incidents.shift();
      }
    }
  }
  report() {
    return ["Guest incidents", ...this.incidents, "", "Recent console", this.chunks.join("")].join("\n");
  }
};

// ../app/metal.mjs
function translateGlass(file, workerCode, wasm, signal) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([workerCode], { type: "text/javascript" }));
    let worker;
    try {
      worker = new Worker(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const stop = () => finish(null);
    const timer = setTimeout(stop, 15e3);
    function finish(source) {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      worker.terminate();
      if (source) resolve(source);
      else reject(Error("Unsupported Metal library"));
    }
    signal.addEventListener("abort", stop, { once: true });
    worker.onmessage = ({ data }) => finish(data.source);
    worker.onerror = stop;
    if (signal.aborted) return stop();
    try {
      worker.postMessage({ file, wasm }, [wasm.buffer]);
    } catch {
      stop();
    }
  });
}
function glassConstants(width, height) {
  const values = new Float32Array(92);
  const write = (offset, ...floats) => values.set(floats, offset / 4);
  const unit = Math.max(0.8, width / 390);
  write(0, unit / width, 0, 0, unit / height);
  write(16, 18, 1 / 9, 5, 1 / 5, -1, 1, 6, 9, 0.3, 1 / 6, 0, 1 / 8);
  write(72, 4, 0.25);
  const halves = new Uint16Array(values.buffer);
  for (const start of [80, 104, 128]) for (let row = 0; row < 3; row++) halves[start / 2 + row * 5] = 15360;
  write(160, 1, 1, 1, 1, 0, 2, 5, 10, 0, 6, 0.22, 1);
  write(224, 1, 0, 0, 1);
  write(248, 1, 2, 0, 1, -0.62, -0.79, 4, 0.5);
  write(292, 6, 0, 0, 1, 0, 1, 0);
  write(320, 0.2, 0, 1, 1, 0);
  write(352, 1);
  return values;
}
var bindings = `
@group(0) @binding(8) var<uniform> metalData: array<vec4u,23>;
fn airSource(uv:vec2f,lod:f32)->vec4f {
  let coord=(uv*g.screen.xy-vec2f(0,g.screen.z))/size();
  return textureSampleLevel(backdrop,linearFilter,coord,lod);
}
fn airSdf(uv:vec2f,i:u32)->vec4f {
  let b=g.plates[i];
  let extent=b.rect.zw*.5;
  let d=uv*g.screen.xy-b.rect.xy-extent;
  let r=min(extent.x,extent.y);
  let e=b.curve.x;
  let q=max((abs(d)-extent+r)/r,vec2f(0));
  let power=pow(q,vec2f(e));
  let depth=r*(1.0-pow(power.x+power.y,1.0/e))/max(.8,g.screen.x/390.0);
  let grad=pow(q,vec2f(e-1.0))*sign(d);
  return vec4f(-depth,grad/max(0.00001,length(grad)),1.0);
}
`;
var translated = `
  let uv=p/g.screen.xy;
  let metalColor=airGlass(v.pos,uv,uv,v.index,footprint);
  if(metalColor.a>0.001 && all(abs(metalColor.rgb)<vec3f(16))){
    sheet=vivid(metalColor.rgb/metalColor.a,1.25);
  }
`;
async function variant(device, layout, shader2, source) {
  if (!source) return null;
  const code = shader2.replace("// AIR background", translated).replace("// AIR derivative", "let footprint=fwidth(airSdf(p/g.screen.xy,min(23u,v.index)).x);") + bindings + source;
  let built, errors;
  device.pushErrorScope("validation");
  try {
    const module = device.createShaderModule({ label: "QuartzCore glass background", code });
    built = Promise.all(["rgba8unorm", "bgra8unorm"].map((format) => device.createRenderPipelineAsync({
      label: "Translated glass",
      layout,
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint: "shade", targets: [{ format }] }
    })));
  } finally {
    errors = device.popErrorScope();
  }
  const [[rgba, bgra], failure] = await Promise.all([built, errors]);
  if (failure) throw Error("WebGPU rejected the Metal shader");
  return { rgba8unorm: rgba, bgra8unorm: bgra };
}
async function makeMetalPipelines(device, shader2, sources) {
  const visibility = GPUShaderStage.FRAGMENT;
  const group = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility, buffer: {} },
    { binding: 1, visibility, texture: {} },
    { binding: 2, visibility, sampler: {} },
    { binding: 3, visibility, texture: {} },
    { binding: 5, visibility, texture: { viewDimension: "2d-array" } },
    { binding: 8, visibility, buffer: {} }
  ] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] });
  const functions = await Promise.all(Array.from({ length: 4 }, (_, i) => variant(device, layout, shader2, sources[i]).catch(() => null)));
  const first = functions.findIndex(Boolean);
  if (first < 0) throw Error("No compatible QuartzCore shader");
  return { group, functions, first };
}

// ../app/materials.mjs
var BAR = 1;
var SEARCH = 2;
var SELECTION = 3;
var MODULE = 4;
var PLATTER = 5;
var materialColors = [0, 15921911, 1842206, 6513510, 3815996, 13750742];
function samples(frame) {
  const { w, h, backdrop } = frame;
  if (frame.command !== "SwapEnd" || frame.format !== "bgra8unorm" || !backdrop || backdrop.byteLength !== 4 * Math.ceil(w / 8) * Math.ceil(h / 8)) return;
  return new Uint32Array(backdrop);
}
var LIGHT = 15921911;
var DARK = 1842206;
var TILE = 6513510;
var swap = (c) => (c & 255) << 16 | c & 65280 | c >> 16 & 255;
var clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
var MaterialScanner = class {
  // A coarse connected-component scan followed by full-resolution edge
  // checks. Keep the queue bounded even on a large uniform surface.
  scan(frame, previous) {
    const { w, h, format, pixels, stride = w * 4 } = frame;
    const field = samples(frame);
    const extended = !!field || previous?.some((p) => p.kind === PLATTER);
    const portrait = h >= 1.6 * w && h <= 2.6 * w && w <= 2048;
    if (w < 300 || h < 300 || w > 4096 || h > 4096 || !portrait && (!extended || h < w * 0.35 || h > w * 2.6) || format && format !== "rgba8unorm" && format !== "bgra8unorm" || stride < w * 4 || stride % 4 || pixels.byteLength < stride * (h - 1) + w * 4 || pixels.byteLength % 4) return [];
    const step = Math.round(w / 168), offset = step >> 1;
    const nx = Math.floor(w / step), ny = Math.floor(h / step), pitch = stride / 4;
    const words = new Uint32Array(pixels), convert = format === "bgra8unorm" ? (c) => c : swap;
    const light = convert(LIGHT), dark = convert(DARK), tile = convert(TILE);
    const selectedLight = convert(13750742), selectedDark = convert(3815996);
    const at = (x, y) => words[y * pitch + x] & 16777215;
    const size = nx * ny;
    if (!this.keys || this.keys.length < size) {
      this.keys = new Uint8Array(size);
      this.queue = new Uint32Array(size);
    }
    const { keys, queue } = this;
    let hits = 0;
    for (let y = 0, k = 0; y < ny; y++) {
      let i = (offset + y * step) * pitch + offset;
      for (let x = 0; x < nx; x++, k++, i += step) {
        const c = words[i] & 16777215;
        const key = c === tile ? 1 : !extended && y < ny * 0.69 ? 0 : c === light ? 2 : c === dark ? 3 : c === selectedDark ? 4 : c === selectedLight ? 5 : 0;
        keys[k] = key;
        if (key) hits++;
      }
    }
    if (hits < 100) return [];
    const colors = [0, tile, light, dark, selectedDark, selectedLight];
    const found = [];
    for (let seed = 0; seed < size; seed++) {
      const key = keys[seed];
      if (!key) continue;
      let l = nx, r = 0, t = ny, b = 0, count2 = 1;
      queue[0] = seed;
      keys[seed] = 0;
      for (let j = 0; j < count2; j++) {
        const i = queue[j], x = i % nx, y = i / nx | 0;
        l = Math.min(l, x);
        r = Math.max(r, x);
        t = Math.min(t, y);
        b = Math.max(b, y);
        if (x > 0 && keys[i - 1] === key) {
          keys[i - 1] = 0;
          queue[count2++] = i - 1;
        }
        if (x + 1 < nx && keys[i + 1] === key) {
          keys[i + 1] = 0;
          queue[count2++] = i + 1;
        }
        if (y > 0 && keys[i - nx] === key) {
          keys[i - nx] = 0;
          queue[count2++] = i - nx;
        }
        if (y + 1 < ny && keys[i + nx] === key) {
          keys[i + nx] = 0;
          queue[count2++] = i + nx;
        }
      }
      const cols = r - l + 1, rows = b - t + 1;
      if (l === 0 || t === 0 || b === ny - 1 || r === nx - 1 || count2 < 100 || count2 < 0.28 * cols * rows) continue;
      const ww = cols / nx, hh = rows / nx;
      let kind;
      if (key === 1) {
        if (Math.min(ww, hh) < 0.12 || Math.max(ww, hh) > 0.48 || b > ny * 0.92) continue;
        kind = MODULE;
      } else if (key >= 4) {
        if (ww < 0.11 || ww > 0.43 || hh < 0.07 || hh > 0.215 || ww < hh * 0.95) continue;
        kind = SELECTION;
      } else {
        const bottom = portrait && Math.abs(l + r + 1 - nx) <= nx * 0.035 && t >= ny * 0.72;
        if (bottom && ww > 0.66 && ww < 0.98 && hh > 0.105 && hh < 0.37 && t > ny * 0.78) kind = BAR;
        else if (bottom && ww > 0.13 && ww < 0.48 && hh > 0.044 && hh < 0.15 && ww > 1.55 * hh) kind = SEARCH;
        else if (extended && ww > 0.12 && ww < 0.98 && hh > 0.043 && hh < 0.21 && ww > 1.65 * hh) kind = PLATTER;
        else continue;
      }
      const target = colors[key];
      const rect = refine(at, target, l * step + offset, t * step + offset, r * step + offset, b * step + offset, step);
      if (rect) found.push({ ...rect, kind, color: convert(target) });
    }
    const modules = found.filter((v) => v.kind === MODULE);
    if (modules.length >= 4 && modules.length <= 24 && modules.some((v) => v.x < w * 0.4) && modules.some((v) => v.x > w * 0.6)) {
      let dim = 0;
      for (let j = 0; j < 20; j++) {
        const c = at(j % 2 ? w - 4 : 3, Math.floor(h * (0.16 + 0.034 * j)));
        if ((c & 255) <= 36 && (c >> 8 & 255) <= 36 && c >> 16 <= 36) dim++;
      }
      if (dim >= 17) return modules;
    }
    const bar = found.find((v) => v.kind === BAR);
    const result = bar ? [bar] : [];
    const pitch8 = Math.ceil(w / 8);
    const confirmed = (v) => {
      if (!extended || v.exponent > 3.5) return false;
      if (previous?.some((p) => p.kind === PLATTER && p.color === v.color && p.x === v.x && p.y === v.y && p.w === v.w && p.h === v.h)) return true;
      if (!field) return false;
      let hits2 = 0;
      const tag = materialColors.indexOf(v.color);
      for (let y = v.y >> 3; y * 8 < v.y + v.h; y++) for (let x = v.x >> 3; x * 8 < v.x + v.w; x++) {
        if (field[y * pitch8 + x] >>> 24 === tag) hits2++;
      }
      return hits2 >= Math.max(12, v.w * v.h * 0.18 / 64);
    };
    for (const v of found) {
      if (bar && v.kind === SEARCH && v.color === bar.color && v.y + v.h < bar.y && bar.y - v.y < 0.24 * w && bar.h > 0.2 * w)
        result.push(v);
      else if ((v.kind === PLATTER || v.kind === SEARCH) && confirmed(v)) result.push({ ...v, kind: PLATTER });
      if (bar && v.kind === SELECTION && v.color === (bar.color === LIGHT ? 13750742 : 3815996) && v.x > bar.x && v.x + v.w < bar.x + bar.w && v.y > bar.y && v.y + v.h < bar.y + bar.h && Math.abs(v.y + v.h * 0.5 - bar.y - bar.h * 0.5) < step && v.h > 0.69 * bar.h)
        result.push(v);
    }
    return result.slice(0, 24);
  }
};
function refine(at, key, left, top, right, bottom, step) {
  function edge(a, b, c, dir, vertical) {
    let best = -step - 1;
    for (let j = -4; j <= 4; j++) {
      const pos = Math.round((a + b) * 0.5 + (b - a) * j * 0.025);
      for (let k = step; k > best; k--) {
        const v = c + k * dir;
        if ((vertical ? at(pos, v) : at(v, pos)) === key) {
          best = k;
          break;
        }
      }
    }
    return c + best * dir;
  }
  const x = edge(top, bottom, left, -1, false), y = edge(left, right, top, -1, true);
  const x2 = edge(top, bottom, right, 1, false), y2 = edge(left, right, bottom, 1, true);
  const w = x2 - x + 1, h = y2 - y + 1, rad = Math.min(w, h) * 0.5;
  if (rad < 5) return;
  const cuts = [];
  for (const [u, dx] of [[x, 1], [x2, -1]]) for (const [v, dy] of [[y, 1], [y2, -1]]) {
    let n = 0;
    while (n < rad * 0.4 && at(u + dx * n, v + dy * n) !== key) n++;
    if (n < rad * 0.065 || n >= rad * 0.4) return;
    cuts.push(n);
  }
  if (Math.max(...cuts) - Math.min(...cuts) > Math.max(3, rad * 0.06)) return;
  const inset = cuts.reduce((a, b) => a + b) / 4;
  const exponent = clamp(-Math.LN2 / Math.log1p(-inset / rad), 1.85, 6);
  return { x, y, w, h, exponent };
}

// ../app/material-pass.mjs
var BACKDROP = 1;
var GLASS = 2;
var LENS = 3;
var TILE2 = 4;
var OVERLAY = 5;
var materialShader = `
@group(0) @binding(5) var response: texture_2d_array<f32>;
@fragment fn optics(v:Vertex)->@location(0) vec4f {
  let z=v.uv.x*32.0;
  let incidence=v.uv.y*2.0-1.0;
  let highlight=pow(abs(incidence),6.0);
  // CoreMaterial backdrop, UIViewGlass, tab selection, module platter.
  let widths=array<f32,4>(5.4,6.2,4.0,7.2);
  let thickness=array<f32,4>(16,22,12,25);
  let strength=array<f32,4>(0.62,0.87,0.78,1.0);
  let k=v.index;
  let slope=exp(-z/widths[k]);
  let angle=slope*1.24;
  let refracted=asin(sin(angle)/1.46);
  let shift=thickness[k]*tan(angle-refracted);
  let fresnel=0.035+0.965*pow(1.0-cos(angle),5.0);
  let reflection=slope*(0.26+fresnel);
  let rim=exp(-z/0.82);
  let specular=strength[k]*min(1.0,rim*(0.54+highlight*0.91)+0.03*slope);
  let gain=(1.0-specular)*(1.0-0.18*exp(-abs(z-2.6)*0.67)-0.055*slope);
  let shine=specular+slope*(0.033+0.13*highlight)*(1.0-specular);
  return vec4f(shift,reflection,gain,shine);
}

// The overlay's software path applies a black 7/8 tint. Filter the actual
// visible underlay before that happens, keeping extra precision for highlights.
// All taps use screen coordinates, so moving controls do not drag the backdrop.
// Reduce first. Sparse taps on the full-resolution image would alias
// fine glyphs into vertical stripes during the horizontal pass.
@fragment fn reduce(v:Vertex)->@location(0) vec4f {
  let dims=vec2f(textureDimensions(src));
  let step=vec2f(1.0,dims.x/dims.y)/(192.0*3.0);
  var sum=vec3f(0);
  for(var y=-1;y<=1;y++){
    for(var x=-1;x<=1;x++){
      sum+=textureSampleLevel(src,linearFilter,v.uv+vec2f(f32(x),f32(y))*step,0).rgb;
    }
  }
  return vec4f(sum/9.0,1.0);
}
fn gaussian(uv:vec2f,dir:vec2f)->vec3f {
  var sum=vec3f(0);
  var norm=0.0;
  for(var i=-24;i<=24;i++){
    let weight=exp(-0.009*f32(i*i));
    sum+=weight*textureSampleLevel(src,linearFilter,uv+dir*f32(i),0).rgb;
    norm+=weight;
  }
  return sum/norm;
}
@fragment fn prefilter(v:Vertex)->@location(0) vec4f {
  let c=gaussian(v.uv,vec2f(1.0/192.0,0.0));
  return vec4f(c,1);
}
@fragment fn overlay(v:Vertex)->@location(0) vec4f {
  let c=gaussian(v.uv,vec2f(0.0,1.0/f32(textureDimensions(src).y)));
  return vec4f(select(c,vivid(c,1.10)*0.125,v.index==5u),1);
}`;
var MaterialPass = class {
  constructor(device, pipelines, sampler) {
    this.device = device;
    this.pipelines = pipelines;
    this.sampler = sampler;
    this.profiles = device.createTexture({
      label: "Glass optical profiles",
      size: [192, 64, 4],
      format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT
    });
    this.reset();
  }
  reset() {
    this.kinds = this.prepared = this.requests = 0;
  }
  close() {
    this.profiles.destroy();
  }
  profile(shape) {
    const mask = this.kinds;
    const id = shape === MODULE ? TILE2 : shape === SELECTION ? LENS : shape === PLATTER && mask & 1 ? BACKDROP : GLASS;
    if (mask & 1 << id - 1) return id;
    return id === GLASS && mask & 1 ? BACKDROP : 0;
  }
  submit(kind, pending, source) {
    if (!Number.isInteger(kind) || kind < 1 || kind > OVERLAY) return;
    const d = this.device, bit = 1 << kind - 1;
    this.requests++;
    if (kind !== OVERLAY && !(this.kinds & bit)) {
      const encoder = d.createCommandEncoder();
      const view = this.profiles.createView({ dimension: "2d", baseArrayLayer: kind - 1, arrayLayerCount: 1 });
      const pass = encoder.beginRenderPass({ label: "Prepare glass profile", colorAttachments: [
        { view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }
      ] });
      pass.setPipeline(this.pipelines.optics);
      pass.draw(3, 1, 0, kind - 1);
      pass.end();
      d.queue.submit([encoder.finish()]);
    }
    this.kinds |= bit;
    if (!pending || pending.filtered || pending.confirmed || !source || pending.w !== source.width || pending.h !== source.height || performance.now() >= pending.expires) return;
    const appropriate = pending.view ? kind === BACKDROP || kind === GLASS || kind === LENS : kind === OVERLAY;
    if (appropriate) {
      this.preblur(pending, source, kind);
      this.prepared++;
    }
  }
  preblur(pending, source, kind) {
    const d = this.device;
    const size = [192, Math.max(1, Math.round(192 * pending.h / pending.w))];
    const image = (label) => d.createTexture({
      size,
      label,
      format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT
    });
    const rows = image("Material horizontal blur");
    let reduced, filtered;
    try {
      reduced = image("Reduced visible source");
      filtered = image("Pre-composition material");
      const encoder = d.createCommandEncoder();
      const filter = (pipeline, input, output) => {
        const bind = d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 1, resource: input.createView() },
          { binding: 2, resource: this.sampler }
        ] });
        const pass = encoder.beginRenderPass({ label: "Filter backdrop before fill", colorAttachments: [
          { view: output.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }
        ] });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bind);
        pass.draw(3, 1, 0, kind);
        pass.end();
      };
      filter(this.pipelines.reduce, source, reduced);
      filter(this.pipelines.prefilter, reduced, rows);
      filter(this.pipelines.overlay, rows, filtered);
      d.queue.submit([encoder.finish()]);
      pending.filtered = filtered;
    } finally {
      reduced?.destroy();
      rows.destroy();
      if (!pending.filtered) filtered?.destroy();
    }
  }
};

// ../app/layers.mjs
var layerShader = `
struct Geometry {
  // normalized center XY, clip height as a fraction of the display, scale
  window: vec4f,
  // background scale, opacity, aspect ratio, normalized corner radius
  scene: vec4f,
  // Source window center, scale and background scale. A zero background
  // scale means that the entire source is covered by the window.
  origin: vec4f,
}
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn vertex(@builtin(vertex_index) n: u32) -> Vertex {
  let uv=vec2f(f32((n<<1u)&2u),f32(n&2u));
  return Vertex(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),uv);
}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var<uniform> g: Geometry;
fn pixel(uv:vec2f)->vec3f {
  return textureSampleLevel(source,linearSampler,uv,0).rgb;
}
// Two columns, one per edge. Each row serves every layer frame until
// the next swap. Include the extra vertical range for scales down to 0.8.
@fragment fn edges(in: Vertex) -> @location(0) vec4f {
  let y=(in.uv.y-0.5)*1.25+0.5;
  var sum=vec3f(0);
  for(var i=0;i<12;i++){
    let row=y+(f32(i)-5.5)*0.024;
    let x=0.01+fract(f32(i)*0.618)*0.047;
    sum+=pixel(vec2f(select(x,1.0-x,in.uv.x>0.5),row));
  }
  return vec4f(sum/12.0,1.0);
}
@group(0) @binding(3) var borders: texture_2d<f32>;
fn background(uv:vec2f)->vec3f {
  // A partial app surface can already expose the real background on
  // this swap. Move that plane with its own Core Animation transform.
  let center=(uv-0.5)/g.scene.x;
  let src=center*g.origin.w+0.5;
  let outside=abs(src-g.origin.xy)-g.origin.z*0.5;
  let distance=max(outside.x,outside.y*g.scene.z);
  let onScreen=all(src>=vec2f(0))&&all(src<=vec2f(1));
  let exposed=select(0.0,smoothstep(0.004,0.026,distance),g.origin.w>0.0&&onScreen);
  if(exposed>=1.0){return pixel(src);}
  // Pixels behind the source window are unavailable. Fill only those
  // areas from the current swap's filtered edges.
  let coord=vec2f(0.25+0.5*smoothstep(-0.5,0.5,center.x),0.5+center.y*0.8);
  let fill=textureSampleLevel(borders,linearSampler,coord,0).rgb*0.612+vec3f(0.027,0.03,0.038);
  if(exposed<=0.0){return fill;}
  return mix(fill,pixel(src),exposed);
}
@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
  let s=g.window.w;
  let p=(in.uv-g.window.xy) / select(s,0.0001,abs(s)<0.0001);
  let clip=vec2f(0.5,g.window.z*0.5);
  let units=vec2f(1,g.scene.z);
  // The actual container mask isn't in the resolved IOSurface. Use
  // the measured radius, limited by the currently interpolated bounds.
  let corner=min(g.scene.w,min(clip.x,clip.y*units.y));
  let edge=(abs(p)-clip)*units+corner;
  let dist=min(max(edge.x,edge.y),0.0)+length(max(edge,vec2f(0)))-corner;
  let aa=max(fwidth(dist),0.0001);
  let cover=1.0-smoothstep(-aa,aa,dist);
  let foreground=pixel(g.origin.xy+p*g.origin.z)*g.scene.y;
  if(cover>=1.0){return vec4f(foreground,1);}
  return vec4f(mix(background(in.uv),foreground,cover),1);
}`;
function interpolate(x, y, v0, v1, dt, t) {
  const delta = y - x;
  if (!delta || t === 0) return x;
  if (t === 1) return y;
  const slope = (v) => Math.max(0, Math.min(1.5, v * dt / delta));
  const progress = t * t * (3 - 2 * t) + t * (1 - t) * ((1 - t) * slope(v0) - t * slope(v1));
  return x + delta * progress;
}
function approach(t, rate = 8) {
  if (t <= 0 || t >= 1) return t <= 0 ? 0 : 1;
  return (1 - (1 + rate * t) * Math.exp(-rate * t)) / (1 - (1 + rate) * Math.exp(-rate));
}
function samePlane(previous, next, origin, proposal) {
  if (previous?.command !== "SwapEnd" || next?.command !== "SwapEnd" || previous.w !== next.w || previous.h !== next.h || previous.format !== next.format) return false;
  const half = next.format === "rgba16float";
  if (half && typeof Float16Array === "undefined") return false;
  const view = (frame) => {
    const pitch = (frame.stride || frame.w * (half ? 8 : 4)) / (half ? 2 : 1);
    return (x, y) => {
      if (!(x >= 0 && y >= 0 && x < 1 && y < 1)) return -1;
      return Math.floor(y * frame.h) * pitch + 4 * Math.floor(x * frame.w);
    };
  };
  const old = view(previous), fresh = view(next);
  const bytes2 = half ? Float16Array : Uint8Array;
  const a = new bytes2(previous.pixels), b = new bytes2(next.pixels);
  const similar = (i, j) => i >= 0 && j >= 0 && Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]) < (half ? 0.21 : 54);
  let match = 0, total = 0, different = 0;
  for (let y = -10; y <= 10; y++) for (let x = -5; x <= 5; x++) {
    const u = x * 0.074, v = y * 0.04;
    const i = old(origin[0] + u * origin[2], origin[1] + v * origin[2]);
    const j = fresh(proposal[0] + u * proposal[2], proposal[1] + v * proposal[2]);
    if (i < 0 || j < 0) continue;
    total++;
    if (similar(i, j)) match++;
    if (!similar(i, fresh(origin[0] + u * origin[2], origin[1] + v * origin[2]))) different++;
  }
  return total >= 160 && match >= total * 0.88 && (origin[3] > 0 || different > total * 0.1);
}
var Layers = class {
  constructor(display2, format) {
    this.display = display2;
    const { device } = display2;
    const module = device.createShaderModule({ code: layerShader });
    this.params = device.createBuffer({
      label: "Layer geometry",
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    const pipeline = (entryPoint, format2) => device.createRenderPipelineAsync({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint, targets: [{ format: format2 }] }
    });
    Promise.all([pipeline("edges", "rgba16float"), pipeline("fragment", format)]).then(([edges, main]) => {
      this.edges = edges;
      this.pipeline = main;
    }).catch(() => {
      this.pipeline = null;
    });
    this.frames = 0;
  }
  cancel() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.borders?.destroy();
    this.borders = this.filter = this.edgeSource = null;
    this.current = this.target = this.bind = this.tracks = null;
    this.samples = null;
    this.presentedAt = void 0;
    delete this.display.canvas.dataset.transition;
  }
  rebase(source, frame) {
    if (!source || this.expanding || !this.current || !this.edgeSource) return false;
    if (!samePlane(this.display.last, frame, this.origin, source)) return false;
    this.origin = source;
    this.filter = this.edgeSource;
    return true;
  }
  move({ expanding, values, cancel, origin, velocity, seconds, radius, backgroundOrigin, model, drag, release, continuing }) {
    const d = this.display;
    if (cancel) {
      if (this.current) {
        this.cancel();
        d.draw();
      }
      return;
    }
    if (!this.pipeline || d.last?.command !== "SwapEnd" || !d.ctx || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (continuing && (!this.current || this.expanding !== expanding)) return;
    if (this.current && this.expanding !== expanding) this.cancel();
    const estimate = (s) => Math.min(0.16, 0.5 * Math.max(0, 1 - Math.abs(s)));
    if (!this.current) {
      if (values[3] === 1 && values[5] === 1) return;
      const exposed = !expanding && origin[2] > 0 && origin[2] < 1 && backgroundOrigin >= 0.8 && backgroundOrigin <= 1.05;
      this.expanding = expanding;
      this.origin = [...origin, exposed ? backgroundOrigin : 0];
      this.current = [origin[0], origin[1], 1, origin[2], values[4], 1, estimate(origin[2])];
      const source = [{ binding: 0, resource: d.texture.createView() }, { binding: 1, resource: d.sampler }];
      this.borders = d.device.createTexture({
        label: "Layer edges",
        size: [2, 640],
        format: "rgba16float",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
      this.filter = this.edgeSource = d.device.createBindGroup({ layout: this.edges.getBindGroupLayout(0), entries: source });
      this.bind = d.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [...source, { binding: 2, resource: { buffer: this.params } }, { binding: 3, resource: this.borders.createView() }]
      });
      d.canvas.dataset.transition = expanding ? "expand" : "collapse";
    }
    const target = [...values, radius ?? estimate(values[3])];
    if (this.target && target.every((x, i) => x === this.target[i])) return;
    const now = performance.now();
    this.samples ??= [];
    this.tracks = target.map((to, i) => {
      if (this.target?.[i] === to) return this.tracks[i];
      const prev = this.samples[i];
      const interval = prev ? now - prev.at : 260;
      const dt = Number.isFinite(seconds - prev?.seconds) ? Math.min(0.125, Math.max(0, seconds - prev.seconds)) : 0;
      const duration = drag || model ? 1180 : release ? 480 : Math.min(520, Math.max(385, interval * 1.55));
      const from = this.current[i];
      const v1 = velocity?.[i] ?? 0;
      this.samples[i] = { at: now, seconds, velocity: v1 };
      const started = this.tracks?.[i] && this.presentedAt !== void 0 ? Math.max(now - 1e3 / 60, this.presentedAt) : now;
      return from === to ? null : {
        from,
        started,
        duration,
        spring: !!(model || drag),
        v0: prev?.velocity ?? 0,
        v1,
        dt
      };
    });
    this.target = target;
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.tick(t));
  }
  tick(time) {
    this.raf = null;
    if (!this.target) return;
    let pending = false;
    const next = this.target.map((to, i) => {
      const track = this.tracks[i];
      if (!track) return to;
      const { from, started, duration, spring, v0, v1, dt } = track;
      const t = Math.max(0, (time - started) / duration);
      if (t >= 1) {
        this.tracks[i] = null;
        return to;
      }
      pending = true;
      return spring ? from + (to - from) * approach(t, 10) : interpolate(from, to, v0, v1, dt, t);
    });
    if (this.display.pendingSurface || next.some((x, i) => Math.fround(x) !== Math.fround(this.current[i]))) {
      this.presentedAt = time;
      this.current = next;
      this.display.draw();
      if (this.current) this.display.canvas.dataset.layerFrames = ++this.frames;
    }
    if (this.target && pending) this.raf = requestAnimationFrame((t) => this.tick(t));
  }
  prepare(encoder) {
    if (!this.filter) return;
    const pass = encoder.beginRenderPass({ label: "Filter current swap edges", colorAttachments: [{
      view: this.borders.createView(),
      loadOp: "clear",
      storeOp: "store",
      clearValue: [0, 0, 0, 1]
    }] });
    pass.setPipeline(this.edges);
    pass.setBindGroup(0, this.filter);
    pass.draw(3);
    pass.end();
    this.filter = null;
  }
  encode(pass) {
    const { device, last } = this.display;
    device.queue.writeBuffer(this.params, 0, new Float32Array([...this.current.slice(0, 6), last.h / last.w, this.current[6], ...this.origin]));
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
  }
};

// ../app/merge.mjs
var mergeShader = `
@group(0) @binding(0) var<storage,read> scale: array<f32>;
@group(0) @binding(1) var<storage,read_write> table: array<vec4u>;
fn h(x:f32)->f32{
  let bits=bitcast<u32>(x);
  return bitcast<f32>((bits+4095u+((bits>>13u)&1u))&0xffffe000u);
}
fn component(x:f32)->u32{
  return u32(i32(clamp(h(x*127.0),-128.0,127.0)))&255u;
}
@compute @workgroup_size(128)
fn mergeTable(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  if(i>=arrayLength(&table)){return;}
  let k=scale[0];
  let d=h(h(f32(i32(i<<16u)>>16u))*k);
  let u=h(f32(i32(i<<24u)>>24u)*k);
  let v=h(f32(i32(i<<16u)>>24u)*k);
  let diff=h(v-u);
  let z=u32(i32(clamp(h(d*127.0),-32768.0,32767.0)))&65535u;
  let packed=z|(component(u)<<16u)|(component(h(u+diff))<<24u);
  table[i]=vec4u(bitcast<u32>(d),bitcast<u32>(h(u*v)),bitcast<u32>(diff),packed);
}`;

// ../app/luma.mjs
var lumaShader = `
@group(0) @binding(0) var<storage,read> params: array<u32>;
@group(0) @binding(1) var<storage,read_write> table: array<u32>;
fn curve(v:u32)->u32{
  return (v*v+v)>>8u;
}
@compute @workgroup_size(128)
fn lumaTable(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  if(i>=arrayLength(&table)){return;}
  let coverage=curve(curve(i&255u))+1u;
  let inverse=params[0]-(((i>>8u)*coverage)>>8u);
  table[i]=coverage|(inverse<<16u);
}`;

// ../app/half-span.mjs
var halfSpanShader = `
@group(0) @binding(0) var<storage, read> pair: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
fn color(j:u32)->vec4i{
  let h=vec4u(pair[j+1u]&65535u,pair[j]>>16u,pair[j]&65535u,pair[j+1u]>>16u);
  let e=(h>>vec4u(10))&vec4u(31);
  let f=h&vec4u(1023);
  let sig=vec4u(8388608)|(f<<vec4u(13))|(f<<vec4u(3))|(f>>vec4u(7));
  let shift=vec4u(37)-clamp(e,vec4u(6),vec4u(14));
  let doubled=(sig*255u)>>shift;
  var c=(doubled+vec4u(1))>>vec4u(1);
  // One finite input rounds up at the guest's single-precision FMA.
  c=select(c,vec4u(213),h==vec4u(0x3aaau));
  c=select(c,vec4u(255),e>=vec4u(15));
  c=select(c,vec4u(0),e<vec4u(6));
  return vec4i(select(c,vec4u(0),h>=vec4u(32768)));
}
fn mix8(a:vec4i,b:vec4i,w:i32)->vec4i {
  return a+(((b-a)*w+vec4i(128))>>vec4u(8));
}
@compute @workgroup_size(128)
fn sampleHalf(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&dst)){return;}
  let j=id.x*9u;
  let frac=pair[j+8u];
  let fy=i32(frac>>8u);
  let l=mix8(color(j),color(j+4u),fy);
  let r=mix8(color(j+2u),color(j+6u),fy);
  let c=vec4u(mix8(l,r,i32(frac&255u)));
  dst[id.x]=c.x|(c.y<<8u)|(c.z<<16u)|(c.w<<24u);
}`;

// ../app/tint.mjs
var tintShader = `
@group(0) @binding(0) var<storage, read> data:array<u32>;
@group(0) @binding(1) var<storage, read_write> dst:array<u32>;
const one=2097152u;
fn column(i:u32)->vec4i {
  return bitcast<vec4i>(vec4u(data[i],data[i+1u],data[i+2u],data[i+3u]));
}
// floor(abs(x*y)/2^21), clamped. Split at bit 12 to fit 32-bit lanes.
fn premultiply(x:i32, y:i32)->u32 {
  if ((x<0)!=(y<0)) {return 0u;}
  let a=u32(abs(x));
  let b=u32(abs(y));
  let hi=a>>12u;
  let lo=a&4095u;
  let h=b>>12u;
  let l=b&4095u;
  let product=((hi*h)<<3u)+((hi*l+lo*h+((lo*l)>>12u))>>9u);
  return min(one,product);
}
@compute @workgroup_size(128)
fn tint(@builtin(global_invocation_id) id:vec3u) {
  let n=arrayLength(&dst)/2u;
  let i=id.x;
  if(i>=n){return;}
  let p=data[20u+i];
  let a=i32(p>>24u);
  let rgb=vec3i((vec3u(p)>>vec3u(16,8,0))&vec3u(255));
  dst[i]=0u;
  dst[n+i]=0u;
  if(a==0){return;}
  if(any(rgb>vec3i(a))){dst[n+i]=1u;return;}
  var t=column(16u);
  t+=(column(0u)*rgb.r)/vec4i(a);
  t+=(column(4u)*rgb.g)/vec4i(a);
  t+=(column(8u)*rgb.b)/vec4i(a);
  t+=(column(12u)*a)/vec4i(255);
  let values=vec4u(premultiply(t.z,t.w),premultiply(t.y,t.w),
                   premultiply(t.x,t.w),u32(clamp(t.w,0,i32(one))));
  let scaled=values*255u;
  // Each validated column contribution has at most 1.5 Q21 units
  // of error. With row L1 <= 4, including the bias, the four guest
  // roundings, the reciprocal and final multiply, the byte error
  // stays under 1/32. Send every possible half-way tie back to Wasm.
  let frac=vec4i(scaled&vec4u(one-1u));
  if(any(abs(frac-vec4i(i32(one/2u)))<=vec4i(i32(one/32u)))) {
    dst[n+i]=1u;return;
  }
  let bytes=(scaled+vec4u(one/2u))>>vec4u(21);
  dst[i]=bytes.x|(bytes.y<<8u)|(bytes.z<<16u)|(bytes.w<<24u);
}`;

// ../app/color.mjs
var colorShader = `
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;

fn halves(index:u32)->vec4u {
  let bits=vec2u(src[index],src[index+1u]);
  return (bits.xxyy >> vec4u(0,16,0,16)) & vec4u(65535);
}
fn significand(h:u32)->u32 {
  return (h&1023u) | select(0u,1024u,(h&31744u)!=0u);
}
fn exponent(h:u32)->i32 {
  return max(1,i32((h>>10u)&31u))-25;
}
// Normalize at bit 28 with room for addition and sign. Shift toward
// the larger term, keeping a sticky low bit for all discarded bits.
fn alignTerm(m:u32, top:u32, delta:i32, negative:bool)->i32 {
  let normalized=m << ((28u-top)&31u);
  let shift=u32(min(30,delta));
  let lost=(normalized & ((1u<<shift)-1u))!=0u;
  let v=i32((normalized>>shift)|select(0u,1u,lost));
  return select(v,-v,negative);
}
// Low 16 bits are the result. The upper bits carry FPSR or a retry.
fn fused(a:u32,b:u32,c:u32)->u32 {
  let product=significand(a)*significand(b);
  let add=significand(c);
  let negative=((a^b)&32768u)!=0u;
  if(product==0u){
    if(add!=0u){return c;}
    return select(0u,c,negative);
  }
  let p=31u-countLeadingZeros(product);
  let q=31u-countLeadingZeros(max(1u,add));
  let pe=i32(p)+exponent(a)+exponent(b);
  let qe=select(-64,i32(q)+exponent(c),add!=0u);
  let hi=max(pe,qe);
  let sum=alignTerm(product,p,hi-pe,negative)+alignTerm(add,q,hi-qe,c>=32768u);
  if(sum==0){return 0u;}
  let sign=select(0u,32768u,sum<0);
  let mag=u32(abs(sum));
  let top=i32(31u-countLeadingZeros(mag));
  let e=hi+top-28;
  // Normal: keep 11 bits. Subnormal: one output unit is 2^-24.
  let distance=max(top-10,4-hi);
  var mantissa=mag<<u32(clamp(-distance,0,30));
  var flags=0u;
  if(distance>0){
    let shift=u32(min(31,distance));
    let rem=mag&((1u<<shift)-1u);
    let half=1u<<(shift-1u);
    let base=mag>>shift;
    mantissa=base+select(0u,1u,rem>half||(rem==half&&(base&1u)!=0u));
    if(rem!=0u){flags=select(16u,24u,e< -14);}
  }
  let bits=(u32(max(0,e+14))<<10u)+mantissa;
  if(bits>=31744u){return 0x80000000u;}
  return sign|bits|(flags<<16u);
}

@compute @workgroup_size(128)
fn matrix(@builtin(global_invocation_id) id:vec3u) {
  let n=arrayLength(&dst)/3u;
  if(id.x>=n){return;}
  let input=halves(10u+id.x*2u);
  var color=halves(8u);
  var flags=0u;
  for(var k=0u;k<4u;k++){
    let weights=halves(2u*k);
    for(var i=0u;i<4u;i++){
      let v=fused(weights[i],input[k],color[i]);
      flags|=v>>16u;
      color[i]=v&65535u;
    }
  }
  dst[2u*id.x]=color.x|(color.y<<16u);
  dst[2u*id.x+1u]=color.z|(color.w<<16u);
  dst[2u*n+id.x]=flags;
}`;

// ../Vetro/web/node/blend.mjs
var MAX_PIXELS = 1024 * 1024;
var CONTROL = 16;
var OFF = -1;
var REQUEST = 1;
var DONE = 2;
var OVER = 0;
var EXPAND = 1;
var SAMPLE = 2;
var PACK = 3;
var MASK = 4;
var MATRIX = 5;
var TINT = 6;
var SAMPLE_HALF = 7;
var MERGE_TABLE = 8;
var LUMA_TABLE = 9;
var MATERIAL = 10;
var disabledBit = (op) => op === MATRIX ? 1 : op === TINT ? 2 : op === SAMPLE_HALF ? 4 : op === MERGE_TABLE ? 8 : op === LUMA_TABLE ? 16 : 0;
function sizes(op, n) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_PIXELS) return;
  switch (op) {
    case MATERIAL:
      if (n === 1) return { input: 4, output: 0 };
      break;
    case OVER:
    case PACK:
      return { input: n * 8, output: n * 4 };
    case EXPAND:
      return { input: n * 2, output: n * 4 };
    case SAMPLE:
    case MASK:
      return n <= 4096 ? { input: n * 20, output: n * 4 } : void 0;
    case SAMPLE_HALF:
      if (n <= 4096) return { input: n * 36, output: n * 4 };
      break;
    case LUMA_TABLE:
      if (n === 65536) return { input: 4, output: n * 4 };
      break;
    case MERGE_TABLE:
      if (n === 65536) return { input: 4, output: n * 16 };
      break;
    case TINT:
      if (n <= 4096) return { input: 80 + n * 4, output: n * 8 };
      break;
    case MATRIX:
      if (n <= 128 * 128) return { input: 40 + n * 8, output: n * 12 };
  }
}

// ../app/blend.mjs
var blendShader = `
@group(0) @binding(0) var<storage, read> pair: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(128)
fn over(@builtin(global_invocation_id) id: vec3u) {
  let n = arrayLength(&dst);
  if (id.x >= n) { return; }
  let f = pair[id.x];
  let b = pair[id.x + n];
  let shift = vec4u(0, 8, 16, 24);
  let fg = (vec4u(f) >> shift) & vec4u(255);
  let bg = (vec4u(b) >> shift) & vec4u(255);
  let attenuated = ((bg * fg.w + vec4u(128)) * 257u) >> vec4u(16);
  let c = min(vec4u(255), fg + (bg - attenuated));
  dst[id.x] = c.x | (c.y << 8u) | (c.z << 16u) | (c.w << 24u);
}
// Planar binary16 to binary32. Form the output bits directly, so no
// optional shader-f16 feature or GPU denormal mode is required.
@compute @workgroup_size(128)
fn expand(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&dst)) { return; }
  let h = (pair[id.x / 2u] >> ((id.x & 1u) * 16u)) & 65535u;
  let sign = (h & 32768u) << 16u;
  let normal = ((h & 32767u) << 13u) + 0x38000000u;
  let small = bitcast<u32>(f32(h & 1023u) * (1.0 / 16777216.0));
  dst[id.x] = sign | select(normal, small, (h & 0x7c00u) == 0u);
}

// QuartzCore applies SQRDMULH vertically, then horizontally. A single
// bilinear texture fetch would round only once and has different ties.
fn channels(p:u32)->vec4i{
  return vec4i((vec4u(p)>>vec4u(0,8,16,24)) & vec4u(255));
}
fn lerp8(a:vec4i,b:vec4i,w:i32)->vec4i{
  return a+(((b-a)*w+vec4i(128))>>vec4u(8));
}
@compute @workgroup_size(128)
fn resample(@builtin(global_invocation_id) id: vec3u) {
  if(id.x>=arrayLength(&dst)){return;}
  let j=id.x*5u;
  let frac=pair[j+4u];
  let fy=i32(frac>>8u);
  let l=lerp8(channels(pair[j]),channels(pair[j+2u]),fy);
  let r=lerp8(channels(pair[j+1u]),channels(pair[j+3u]),fy);
  let out=vec4u(lerp8(l,r,i32(frac&255u)));
  dst[id.x]=out.x|(out.y<<8u)|(out.z<<16u)|(out.w<<24u);
}

// Only finite f32 inputs in the finite half range reach this kernel.
// Round once to nearest, ties to even, including at the subnormal boundary.
fn halfBits(v:u32)->u32{
  let sign=(v>>16u)&32768u;
  let x=v&0x7fffffffu;
  let e=x>>23u;
  if(e<102u){return sign;}
  if(e>112u){return sign|((x-0x38000000u+4095u+((x>>13u)&1u))>>13u);}
  let m=(x&0x7fffffu)|0x800000u;
  let k=126u-e;
  return sign|((m+((1u<<(k-1u))-1u)+((m>>k)&1u))>>k);
}
@compute @workgroup_size(128)
fn compress(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&dst)){return;}
  let i=id.x*2u;
  dst[id.x]=halfBits(pair[i])|(halfBits(pair[i+1u])<<16u);
}`;
var BlendQueue = class {
  constructor(device, slots, onComplete, onMaterial) {
    this.onMaterial = onMaterial;
    this.device = device;
    this.onComplete = onComplete;
    this.channels = slots.map((slot) => ({ slot, control: new Int32Array(slot, 0, CONTROL / 4) }));
  }
  async start() {
    const d = this.device;
    try {
      const module = d.createShaderModule({ code: blendShader, label: "QuartzCore and vImage" });
      this.pipelines = await Promise.all(["over", "expand", "resample", "compress"].map((entryPoint) => d.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint } })));
      await Promise.all([
        [LUMA_TABLE, lumaShader, "lumaTable", "QuartzCore luma blend weights"],
        [MERGE_TABLE, mergeShader, "mergeTable", "QuartzCore distance and normal table"],
        [MATRIX, colorShader, "matrix", "RenderBox color matrix"],
        [TINT, tintShader, "tint", "QuartzCore BGRA8 color transform"],
        [SAMPLE_HALF, halfSpanShader, "sampleHalf", "QuartzCore half-float sampling"]
      ].map(async ([op, code, entryPoint, label]) => {
        try {
          const module2 = d.createShaderModule({ code, label });
          this.pipelines[op] = await d.createComputePipelineAsync({ layout: "auto", compute: { module: module2, entryPoint } });
        } catch {
          this.pipelines[op] = null;
        }
      }));
      if (this.closed) return;
      for (const channel of this.channels) this.listen(channel).catch(() => this.close());
    } catch {
      this.close();
    }
  }
  async listen(c) {
    const { control: control2, slot } = c;
    while (!this.closed) {
      const state = Atomics.load(control2, 0);
      if (state === OFF) break;
      if (state !== REQUEST) {
        const wait = Atomics.waitAsync(control2, 0, state);
        if (wait.async) await wait.value;
        continue;
      }
      const n = Atomics.load(control2, 1);
      const start = performance.now();
      const op = Atomics.load(control2, 2);
      const dims = sizes(op, n);
      if (!dims) throw Error("Invalid graphics job");
      if (op === MATERIAL) {
        const kind = new DataView(slot, CONTROL, 4).getUint32(0, true);
        try {
          if (kind >= 1 && kind <= 5) this.onMaterial?.(kind);
        } catch (error) {
          console.warn("Material skipped", error.message);
        }
        if (Atomics.compareExchange(control2, 0, REQUEST, DONE) === REQUEST) Atomics.notify(control2, 0);
        continue;
      }
      if (disabledBit(op) && !this.pipelines[op]) {
        Atomics.or(control2, 3, disabledBit(op));
        if (Atomics.compareExchange(control2, 0, REQUEST, DONE) === REQUEST) Atomics.notify(control2, 0);
        continue;
      }
      const pair = new Uint8Array(slot, CONTROL, Math.max(dims.input, dims.output));
      await this.run(c, pair, n, op, Math.ceil(dims.input / 4) * 4);
      if (Atomics.compareExchange(control2, 0, REQUEST, DONE) === REQUEST) {
        Atomics.notify(control2, 0);
        this.onComplete?.(n, performance.now() - start, op);
      }
    }
  }
  // Reuse storage between calls. Limit bindings to the exact number of
  // pixels so the shader handles row tails and non-workgroup multiples.
  async run(c, pair, n, op, srcSize) {
    const pipeline = this.pipelines[op === MASK ? SAMPLE : op];
    const d = this.device, bytes2 = sizes(op, n).output;
    d.pushErrorScope("validation");
    let ready;
    try {
      const need = Math.max(bytes2, srcSize / 2);
      if (!c.capacity || c.capacity < need) {
        this.release(c);
        const size = c.capacity = 2 ** Math.ceil(Math.log2(need));
        const u = GPUBufferUsage;
        c.src = d.createBuffer({ size: 2 * size, usage: u.STORAGE | u.COPY_DST });
        c.dst = d.createBuffer({ size, usage: u.STORAGE | u.COPY_SRC });
        c.read = d.createBuffer({ size, usage: u.COPY_DST | u.MAP_READ });
      }
      if (c.bound !== bytes2 || c.op !== op) {
        c.op = op;
        c.bind = d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: c.src, size: srcSize } },
          { binding: 1, resource: { buffer: c.dst, size: bytes2 } }
        ] });
        c.bound = bytes2;
      }
      d.queue.writeBuffer(c.src, 0, pair, 0, srcSize);
      const encoder = d.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, c.bind);
      pass.dispatchWorkgroups(Math.ceil(n / 128));
      pass.end();
      encoder.copyBufferToBuffer(c.dst, 0, c.read, 0, bytes2);
      d.queue.submit([encoder.finish()]);
      ready = c.read.mapAsync(GPUMapMode.READ, 0, bytes2);
    } finally {
      const error = d.popErrorScope();
      const [failure] = await Promise.all([error, ready]);
      if (failure) throw failure;
    }
    try {
      if (!this.closed) pair.set(new Uint8Array(c.read.getMappedRange(0, bytes2)));
    } finally {
      c.read.unmap();
    }
  }
  release(c) {
    c.src?.destroy();
    c.dst?.destroy();
    c.read?.destroy();
    c.bound = 0;
    c.capacity = 0;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const c of this.channels) {
      Atomics.store(c.control, 0, OFF);
      Atomics.notify(c.control, 0);
      this.release(c);
    }
  }
};

// ../app/backdrop.mjs
var Backdrop = class {
  get pending() {
    return this.pull;
  }
  set pending(value) {
    this.pull?.filtered?.destroy();
    this.pull = value;
  }
  reset() {
    this.pending = null;
    this.clearField();
  }
  clearField() {
    this.field = this.scene = this.plates = null;
    this.count = this.fresh = 0;
  }
  // One sample per 8x8 cell. Control Center uses the 1/8 dim level.
  // Ordinary glass needs undimmed BGRA samples for the separate check
  // against the next source-over draw. Never keep the full frame.
  begin({ w, h, pixels, stride = w * 4, format, swap: swap2 }, now = performance.now(), view = false) {
    this.pending = null;
    if (w < 300 || h < 300 || w > 2048 || h > 4096 || stride % 4 || stride < 4 * w || format && format !== "bgra8unorm" && format !== "rgba8unorm" || pixels.byteLength < stride * (h - 1) + w * 4 || pixels.byteLength % 4) return;
    const cols = Math.ceil(w / 8), rows = Math.ceil(h / 8);
    const grid2 = new Uint32Array(cols * rows), src = new Uint32Array(pixels);
    for (let i = 0; i < grid2.length; i++) {
      const x = Math.min(w - 1, i % cols * 8 + 4), y = Math.min(h - 1, Math.floor(i / cols) * 8 + 4);
      const c = src[y * (stride / 4) + x];
      if (view) {
        grid2[i] = c & 16777215;
        continue;
      }
      const r = c >>> 16 & 255, g = c >>> 8 & 255, b = c & 255;
      const lo = format === "bgra8unorm" ? r : b, hi = format === "bgra8unorm" ? b : r;
      grid2[i] = 50331648 | lo + 4 >> 3 | g + 4 >> 3 << 8 | hi + 4 >> 3 << 16;
    }
    this.pending = { grid: grid2, w, h, view, swap: swap2, expires: now + (view ? 6e3 : 3e4) };
  }
  // An app can set up glass before it has presented any of its content.
  // Never assume a previous app is the backdrop. Require unchanged exposed
  // pixels AND independent source-over samples beneath every shape.
  matchesView(frame, plates, field, now = performance.now()) {
    const p = this.pending;
    if (!p?.view || !p.filtered) return false;
    const { w, h, swap: swap2, pixels, stride = w * 4 } = frame;
    if (!field || !this.fresh || !frame.backdrop || frame.command !== "SwapEnd" || frame.format !== "bgra8unorm" || !p.swap || !swap2 || swap2 <= p.swap || swap2 - p.swap > 4 || now >= p.expires || p.w !== w || p.h !== h) return false;
    const words = new Uint32Array(pixels), cols = Math.ceil(w / 8), live = samples(frame);
    if (!live || field.length !== p.grid.length || !plates.length) return false;
    const counts = new Uint32Array(plates.length);
    let exposed = 0;
    for (let i = 0; i < field.length; i++) {
      const x = Math.min(w - 1, i % cols * 8 + 4), y = Math.min(h - 1, Math.floor(i / cols) * 8 + 4);
      const old = p.grid[i];
      if (live[i] && field[i] === live[i]) {
        const cell = live[i];
        if (Math.abs((cell & 255) - (old >>> 16)) > 4 || Math.abs((cell >>> 8 & 255) - (old >>> 8 & 255)) > 4 || Math.abs((cell >>> 16 & 255) - (old & 255)) > 4) return false;
        for (let j = 0; j < plates.length; j++) {
          const r = plates[j];
          if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h && materialColors[cell >>> 24] === r.color) counts[j]++;
        }
      } else if (!plates.some((r) => x >= r.x - 1 && x < r.x + r.w + 1 && y >= r.y - 1 && y < r.y + r.h + 1)) {
        if ((words[y * (stride / 4) + x] & 16777215) !== old) return false;
        exposed++;
      }
    }
    return exposed > field.length * 0.5 && plates.every((r, i) => counts[i] >= Math.max(12, r.w * r.h * 0.45 / 64));
  }
  // Only accept the pull if a dense set of exposed, dimmed pixels
  // still matches the pre-gesture image. Exclude the status bar.
  confirm(w, h, cols, rgbAt, plates) {
    const p = this.pending;
    if (!p || w !== p.w || h !== p.h) return;
    let seen = 0, same = 0, lit = 0;
    const changed = new Uint16Array(8 * 16);
    for (let i = 0; i < p.grid.length; i += 3) {
      const x = i % cols * 8 + 4, y = Math.floor(i / cols) * 8 + 4;
      if (x >= w || y >= h || y < 0.09 * h) continue;
      if (plates.some((r2) => x >= r2.x - 2 && x < r2.x + r2.w + 2 && y >= r2.y - 2 && y < r2.y + r2.h + 2)) continue;
      const rgb = rgbAt(x, y);
      const r = rgb >>> 16, g = rgb >>> 8 & 255, b = rgb & 255;
      if (Math.max(r, g, b) > 36) continue;
      const c = p.grid[i];
      seen++;
      if (Math.abs(r - (c & 255)) <= 1 && Math.abs(g - (c >>> 8 & 255)) <= 1 && Math.abs(b - (c >>> 16 & 255)) <= 1) {
        same++;
        if ((r | g | b) > 2) lit++;
      } else changed[Math.floor(y * 16 / h) * 8 + Math.floor(x * 8 / w)]++;
    }
    if (seen < p.grid.length * 0.1 || same < seen * 0.92 || lit < 12) {
      this.pending = null;
      return;
    }
    p.confirmed = true;
    p.invalid ??= new Uint8Array(8 * 16);
    for (let i = 0; i < changed.length; i++) if (changed[i] > 1) p.invalid[i] = 1;
    const verified = p.grid.slice();
    for (let i = 0; i < p.grid.length; i++) {
      const bin = Math.floor(Math.floor(i / cols) * 8 * 16 / h) * 8 + Math.floor(i % cols * 8 * 8 / w);
      if (p.invalid[bin]) verified[i] = 0;
    }
    return verified;
  }
  update(frame, plates, now = performance.now()) {
    const incoming = samples(frame);
    const { w, h, pixels, stride = w * 4, swap: swap2 } = frame;
    if (this.pending && (now >= this.pending.expires || w !== this.pending.w || h !== this.pending.h)) this.pending = null;
    const center = plates[0]?.kind === MODULE;
    if (center && this.pending?.view || !center && this.pending?.confirmed) this.pending = null;
    const direct = frame.command === "SwapEnd" && frame.format === "bgra8unorm" && frame.surface && swap2;
    const panel = center && !frame.command && !frame.format;
    if (!plates.length || !incoming && !this.field && !(center && this.pending) || !direct && !panel || stride % 4) {
      this.clearField();
      return;
    }
    const words = new Uint32Array(pixels), pitch = stride / 4;
    const cols = Math.ceil(w / 8), rows = Math.ceil(h / 8);
    const rgbAt = (x, y) => {
      const c = words[y * pitch + x] & 16777215;
      return panel ? (c & 255) << 16 | c & 65280 | c >>> 16 : c;
    };
    const original = center ? this.confirm(w, h, cols, rgbAt, plates) : null;
    const stable = this.field && this.w === w && this.h === h && (panel || this.swap === void 0 || swap2 > this.swap && swap2 - this.swap <= 8) && plates.length === this.plates.length && plates.every(({ x, y, w: w2, h: h2, kind, color }, i) => {
      const p = this.plates[i];
      const drift = center ? 2 : 0;
      return kind === p.kind && color === p.color && Math.abs(w2 - p.w) <= drift && Math.abs(h2 - p.h) <= drift && Math.abs(x - p.x) <= drift && Math.abs(y - p.y) <= (center ? 8 : 0);
    });
    if (!stable && !incoming && !original) {
      this.clearField();
      return;
    }
    const scene = new Uint32Array(32 * 52);
    let same = 0, compared = 0;
    const changed = new Uint8Array(8 * 16);
    for (let i = 0; i < scene.length; i++) {
      const x = Math.floor((i % 32 + 0.5) * w / 32);
      const y = Math.floor((0.08 + Math.floor(i / 32) * 0.0175) * h);
      const rgb = rgbAt(x, y);
      scene[i] = rgb;
      if (stable) {
        const prev = this.scene[i];
        if (center && (rgb | prev) & 12632256) continue;
        compared++;
        if (rgb === prev) same++;
        else changed[Math.floor(y * 16 / h) * 8 + Math.floor(x * 8 / w)] = 1;
      }
    }
    const keep = stable && compared >= 200 && same >= compared * (center ? 0.92 : 1);
    const prior = keep ? this.field : null;
    if (!prior && !incoming && !original) {
      this.clearField();
      return;
    }
    const field = new Uint32Array(cols * rows);
    const misses = original && this.pending.filtered ? new Uint16Array(8 * 16) : null;
    let count2 = 0, fresh = 0, disagree = 0;
    for (const plate of plates) {
      const tag = materialColors.indexOf(plate.color);
      if (tag <= 0) continue;
      for (let y = plate.y >> 3; y * 8 < plate.y + plate.h; y++) {
        for (let x = plate.x >> 3; x * 8 < plate.x + plate.w; x++) {
          const i = y * cols + x;
          const cell = incoming?.[i];
          const live = cell >>> 24 === tag;
          const bin = Math.floor(y * 8 * 16 / h) * 8 + Math.floor(x * 8 * 8 / w);
          const data = live ? cell : !changed[bin] && prior?.[i] || original?.[i];
          if (data >>> 24 !== tag || field[i]) continue;
          const cx = Math.min(w - 1, 8 * x + 4), cy = Math.min(h - 1, 8 * y + 4);
          if (rgbAt(cx, cy) !== plate.color) continue;
          field[i] = data;
          if (live) {
            fresh++;
            if (misses) {
              const prev = this.pending.grid[i];
              for (let bit = 0; bit <= 16; bit += 8) {
                if (Math.abs((cell >>> bit & 255) - (prev >>> bit & 255)) > 3) {
                  misses[bin]++;
                  disagree++;
                  break;
                }
              }
            }
          }
          count2++;
        }
      }
    }
    if (misses) {
      const p = this.pending;
      if (fresh > 64 && disagree >= fresh * 0.9) p.invalid.fill(1);
      for (let i = 0; i < misses.length; i++) if (misses[i] > 1) p.invalid[i] = 1;
      p.matched = !p.invalid.some(Boolean);
      p.mask = p.matched ? null : validRegions(p.invalid);
    }
    if (!count2) {
      this.clearField();
      return;
    }
    this.w = w;
    this.h = h;
    this.swap = swap2;
    if (!keep) this.scene = scene;
    this.plates = plates;
    this.field = field;
    this.count = count2;
    this.fresh = fresh;
    return field;
  }
};
function validRegions(invalid) {
  const valid = new Uint8Array(8 * 16).fill(255);
  for (let i = 0; i < invalid.length; i++) {
    if (!invalid[i]) continue;
    const x = i % 8, y = i >> 3;
    for (let j = Math.max(0, y - 1); j <= Math.min(15, y + 1); j++)
      valid.fill(0, j * 8 + Math.max(0, x - 1), j * 8 + Math.min(8, x + 2));
  }
  return valid.some(Boolean) ? valid : null;
}

// ../app/glass.mjs
var glassShader = `
struct Plate {
  rect: vec4f,
  key: vec4f,
  curve: vec4f,
}
struct Uniforms {
  // Pixel dimensions, first copied row, signed shape count (negative for Control Center).
  screen: vec4f,
  plates: array<Plate,24>,
}
@group(0) @binding(0) var<uniform> g: Uniforms;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var linearFilter: sampler;
@group(0) @binding(3) var backdrop: texture_2d<f32>;
@group(0) @binding(4) var captured: texture_2d<f32>;

@group(0) @binding(6) var earlyField: texture_2d<f32>;
@group(0) @binding(7) var agreement: texture_2d<f32>;

struct Vertex {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) index: u32,
}
@vertex fn vertex(@builtin(vertex_index) n:u32, @builtin(instance_index) index:u32)->Vertex {
  let uv=vec2f(f32((n<<1u)&2u),f32(n&2u));
  return Vertex(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),uv,index);
}
fn peak(c:vec3f)->f32 {return max(max(c.x,c.y),c.z);}
fn size()->vec2f {return g.screen.xy-vec2f(0,g.screen.z);}
fn hidden(p:vec2f)->bool {
  for(var i=0u;i<u32(g.screen.w);i++){
    let b=g.plates[i].rect;
    if(all(p>=b.xy-1.0)&&all(p<=b.xy+b.zw+1.0)){return true;}
  }
  return false;
}
@fragment fn across(v:Vertex)->@location(0) vec4f {
  let center=v.uv*size()+vec2f(0,g.screen.z);
  var sum=vec4f(0);
  for(var j=-28;j<=28;j++){
    let p=center+vec2f(f32(j)*g.screen.x/112.0,0);
    var c=textureSampleLevel(src,linearFilter,p/g.screen.xy,0).rgb;
    var valid=false;
    if(g.plates[0].curve.y>0.0 && p.x>=0.0 && p.x<g.screen.x){
      let cell=textureLoad(captured,vec2i(p/8.0),0);
      if(cell.a>0.0){c=cell.rgb;valid=true;}
    }
    if(!valid){
      if(g.screen.w<0){
        // Control Center leaves its underlying surface visible at 1/8.
        if(peak(c)>0.136){continue;}
      }else if(hidden(p)){continue;}
    }
    sum+=vec4f(c,1)*exp(-g.plates[0].curve.z*f32(j*j));
  }
  return sum*0.04;
}
@fragment fn down(v:Vertex)->@location(0) vec4f {
  var sum=vec4f(0);
  let dy=g.screen.x/(112.0*size().y);
  for(var j=-28;j<=28;j++){
    let uv=v.uv+vec2f(0,f32(j)*dy);
    sum+=textureSampleLevel(src,linearFilter,uv,0)*exp(-g.plates[0].curve.z*f32(j*j));
  }
  let fresh=sum.rgb/max(sum.a,0.0001);
  if(g.plates[0].curve.y>1.5){
    let weight=textureSampleLevel(agreement,linearFilter,v.uv,0).r;
    let early=textureSampleLevel(earlyField,linearFilter,v.uv,0).rgb;
    return vec4f(mix(fresh,early,weight),1);
  }
  return vec4f(fresh,1);
}
fn field(p:vec2f)->vec3f {
  let uv=(p-vec2f(0,g.screen.z))/size();
  return textureSampleLevel(backdrop,linearFilter,uv,0).rgb;
}
fn vivid(c:vec3f,s:f32)->vec3f {
  let y=dot(c,vec3f(0.2126,0.7152,0.0722));
  return clamp(mix(vec3f(y),c,s),vec3f(0),vec3f(1));
}
@fragment fn shade(v:Vertex)->@location(0) vec4f {
  let p=v.pos.xy;
  // AIR derivative
  let original=textureLoad(src,vec2i(p),0);
  // A dimmed Control Center backdrop must not show sharp app text between
  // the glass tiles. This pass only draws dimmed background pixels.
  if(v.index==24u){
    if(peak(original.rgb)>0.136){discard;}
    return vec4f(vivid(field(p)*2.65,1.35)+vec3f(.021,.024,.034),1);
  }
  let plate=g.plates[v.index];
  let key=plate.key.rgb;
  let kind=u32(plate.key.w);
  let color=original.rgb;
  let delta=peak(abs(color-key));
  // The guest rounds alpha-blended subcontrol backgrounds a few levels
  // below their plate, especially around the slider glyphs.
  let tolerance=select(0.002,4.5/255.0,kind==4u);
  let child=kind==4u && (peak(abs(color-vec3f(129,129,134)/255.0))<tolerance ||
                        peak(abs(color-vec3f(114,114,117)/255.0))<tolerance);
  // Search text is white antialiased against an almost-white material.
  // Recover the original coverage before replacing the background.
  let ink=kind==2u && key.r>0.8 && all(color>=key-0.002);
  // The full-screen dim pass cannot distinguish a black glyph from
  // a background pixel. Restore those pixels inside confirmed tiles.
  let darkInk=kind==4u && peak(color)<=0.136;
  if(delta>tolerance && !child && !ink && !darkInk){discard;}
  let extent=plate.rect.zw*.5;
  let d=p-plate.rect.xy-extent;
  let r=min(extent.x,extent.y);
  let e=plate.curve.x;
  let q=max((abs(d)-extent+r)/r,vec2f(0));
  let power=pow(q,vec2f(e));
  let depth=r*(1.0-pow(power.x+power.y,1.0/e));
  if(depth < -1.5){discard;}
  if(darkInk){
    if(depth<1.0){discard;}
    return original;
  }
  let grad=pow(q,vec2f(e-1.0))*sign(d);
  let normal=grad/max(0.00001,length(grad));
  let pos=d/extent;
  let unit=max(0.8,g.screen.x/390.0);
  let z=max(0.0,depth/unit);
  let bevel=exp(-z/5.4);
  let rim=exp(-z/0.85);
  let edgeLight=dot(normal,normalize(vec2f(-.62,-.79)));
  let glint=pow(abs(edgeLight),5.0);
  let profile=i32(plate.curve.w);
  var optics=vec4f(min(r*.6/unit,26.0)*bevel,bevel*.42,1.0,0.0);
  if(profile>0){
    optics=textureSampleLevel(response,linearFilter,vec2f(z/32.0,edgeLight*0.5+0.5),profile-1,0);
  }
  let bend=normal*min(r*.6,optics.r*unit);
  let thru=field(p-bend);
  let reflection=field(p+normal*unit*36.0);
  var sheet=vivid(mix(thru,reflection,optics.g),1.25);
  // AIR background
  let light=clamp(.5-.35*pos.x-.45*pos.y,0.0,1.0);
  let pearl=vec3f(.94,.97,1);
  if(kind==4u){
    sheet=vivid(sheet*3.35,1.32)+pearl*(.115+.084*light);
    if(child){sheet=mix(sheet,pearl,.16);}
  }else if(kind==3u){
    sheet=mix(sheet,pearl,.17)+pearl*(.052+.09*light);
  }else if(kind==2u){
    sheet=vivid(sheet,1.9)*.49+pearl*.036;
  }else if(key.r<.5){
    sheet=mix(sheet,pearl,.061)+pearl*(.071*light);
  }else{
    sheet=mix(sheet,pearl,.23+.12*light);
  }
  // Opposite edges catch the grazing light. A narrow, darker band makes
  // the rim readable on both black and white surroundings.
  if(profile>0){
    sheet=sheet*optics.b+pearl*optics.a;
  }else{
    let shadeBand=exp(-abs(z-2.6)*.67);
    sheet=sheet*(1.0-.17*shadeBand-.064*bevel);
    sheet+=pearl*bevel*(.035+.103*glint);
    sheet=mix(sheet,pearl,clamp(rim*(.39+.74*glint)+.025*bevel,0.0,1.0));
  }
  if(ink){
    let alpha=clamp((color.r-key.r)/(1.0-key.r),0.0,1.0);
    sheet=mix(sheet,vec3f(1),min(1.0,alpha*1.25));
  }
  return vec4f(sheet,original.a);
}
${materialShader}`;
var count = 24;
var grid = 128;
var bytes = 16 + 48 * count;
var Glass = class {
  constructor(device) {
    this.device = device;
    this.scanner = new MaterialScanner();
    this.capture = new Backdrop();
    this.values = new Float32Array(bytes / 4);
    this.ready = this.compile();
  }
  async compile() {
    const d = this.device;
    try {
      let built, error;
      d.pushErrorScope("validation");
      try {
        const module = d.createShaderModule({ label: "Glass material", code: glassShader });
        const pipeline = (entryPoint, format = "rgba16float") => d.createRenderPipelineAsync({
          label: "Glass " + entryPoint,
          layout: "auto",
          vertex: { module, entryPoint: "vertex" },
          fragment: { module, entryPoint, targets: [{ format }] }
        });
        built = Promise.all([
          pipeline("across"),
          pipeline("down"),
          pipeline("shade", "bgra8unorm"),
          pipeline("shade", "rgba8unorm"),
          pipeline("optics"),
          pipeline("reduce"),
          pipeline("prefilter"),
          pipeline("overlay")
        ]);
      } finally {
        error = d.popErrorScope();
      }
      const [[x, y, bgra, rgba, optics, reduce, prefilter, overlay], failure] = await Promise.all([built, error]);
      if (failure) throw Error(failure.message);
      if (this.closed) return false;
      this.pipelines = { x, y, bgra8unorm: bgra, rgba8unorm: rgba };
      this.params = d.createBuffer({ label: "Glass shapes", size: bytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.sampler = d.createSampler({ magFilter: "linear", minFilter: "linear" });
      this.material = new MaterialPass(d, { optics, reduce, prefilter, overlay }, this.sampler);
      return true;
    } catch (error) {
      console.warn("Glass unavailable", error.message);
      return false;
    }
  }
  async installMetal(source) {
    const pipelines = await makeMetalPipelines(this.device, glassShader, source);
    if (this.closed) return;
    this.constants = this.device.createBuffer({
      label: "Glass constants",
      size: 368,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.metal = pipelines;
    this.disposeImages();
  }
  disposeImages() {
    this.raw?.destroy();
    this.rows?.destroy();
    this.blur?.destroy();
    this.agreement?.destroy();
    this.samples?.destroy();
    this.raw = this.rows = this.blur = this.samples = this.groups = null;
  }
  close() {
    this.closed = true;
    this.capture.reset();
    this.disposeImages();
    this.material?.close();
    this.params?.destroy();
    this.constants?.destroy();
  }
  resize(w, h, format) {
    if (this.raw?.width === w && this.raw.height === h && this.raw.format === format) return;
    this.disposeImages();
    const d = this.device;
    if (this.metal) d.queue.writeBuffer(this.constants, 0, glassConstants(w, h));
    this.raw = d.createTexture({
      label: "Current plate source",
      size: [w, h],
      format,
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING
    });
    const field = () => d.createTexture({
      label: "Glass color field",
      size: [grid, Math.round(grid * h / w)],
      format: "rgba16float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    this.rows = field();
    this.blur = field();
    this.samples = d.createTexture({
      label: "Pre-blend backdrop",
      size: [Math.ceil(w / 8), Math.ceil(h / 8)],
      format: "rgba8unorm",
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING
    });
    const group = (pipeline, src, extra = []) => d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.params } },
      { binding: 1, resource: src.createView() },
      { binding: 2, resource: this.sampler },
      ...extra
    ] });
    this.agreement = d.createTexture({
      label: "Unchanged regions",
      size: [8, 16],
      format: "r8unorm",
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING
    });
    this.groups = [
      group(this.pipelines.x, this.raw, [{ binding: 4, resource: this.samples.createView() }]),
      this.downGroup(this.samples),
      this.shadeGroup(this.blur)
    ];
  }
  downGroup(field) {
    return this.device.createBindGroup({ layout: this.pipelines.y.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.params } },
      { binding: 1, resource: this.rows.createView() },
      { binding: 2, resource: this.sampler },
      { binding: 6, resource: field.createView() },
      { binding: 7, resource: this.agreement.createView() }
    ] });
  }
  shadeGroup(field) {
    return this.device.createBindGroup({ layout: this.metal?.group || this.pipelines[this.raw.format].getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.params } },
      { binding: 1, resource: this.raw.createView() },
      { binding: 2, resource: this.sampler },
      { binding: 3, resource: field.createView() },
      { binding: 5, resource: this.material.profiles.createView() },
      ...this.metal ? [{ binding: 8, resource: { buffer: this.constants } }] : []
    ] });
  }
  encode(encoder, texture, frame) {
    this.early = this.mixed = false;
    this.shaped = 0;
    this.variants = 0;
    if (!this.pipelines || !this.pipelines[texture.format]) {
      this.capture.reset();
      return 0;
    }
    let plates = this.scanner.scan(frame, this.capture.plates);
    const samples2 = this.capture.update(frame, plates);
    if (!samples2) plates = plates.filter((p) => p.kind !== PLATTER);
    if (!plates.length) {
      if (this.capture.pending?.view) this.capture.pending = null;
      return 0;
    }
    const center = plates[0].kind === MODULE;
    const { w, h } = frame;
    this.resize(w, h, texture.format);
    const pending = this.capture.pending;
    const full = center ? !!(samples2 && pending?.matched && pending.filtered) : this.capture.matchesView(frame, plates, samples2);
    if (pending?.view && !full) this.capture.pending = null;
    this.mixed = !!(center && samples2 && pending?.mask && pending.filtered);
    this.early = full || this.mixed;
    if (this.mixed) this.device.queue.writeTexture({ texture: this.agreement }, pending.mask, { bytesPerRow: 8 }, [8, 16]);
    if (samples2 && !full) this.device.queue.writeTexture(
      { texture: this.samples },
      samples2,
      { bytesPerRow: this.samples.width * 4 },
      [this.samples.width, this.samples.height]
    );
    const top = center || this.early ? 0 : Math.max(0, Math.min(Math.floor(h * 0.55), ...plates.map((p) => p.y - Math.ceil(w * 0.26))));
    this.values.set([w, h, top, center ? -plates.length : plates.length]);
    plates.forEach(({ x, y, w: w2, h: h2, kind, color, exponent }, i) => {
      const profile = this.material.profile(kind);
      if (profile) this.shaped++;
      this.values[15 + 12 * i] = profile;
      this.values.set([x, y, w2, h2, (color >> 16) / 255, (color >> 8 & 255) / 255, (color & 255) / 255, kind, exponent], 4 + 12 * i);
    });
    this.values[13] = this.mixed ? 2 : samples2 ? 1 : 0;
    const area = plates.reduce((sum, p) => sum + p.w * p.h, 0);
    this.values[14] = 5e-3 + 0.012 * Math.min(1, this.capture.count * 160 / area);
    this.device.queue.writeBuffer(this.params, 0, this.values, 0, 4 + 12 * plates.length);
    const origin = [0, top];
    encoder.copyTextureToTexture({ texture, origin }, { texture: this.raw, origin }, [w, h - top]);
    const render = (target, loadOp) => encoder.beginRenderPass({ label: "Glass", colorAttachments: [{
      view: target.createView(),
      loadOp,
      storeOp: "store",
      clearValue: [0, 0, 0, 0]
    }] });
    if (!full) {
      const filter = (pipeline, target, bind) => {
        const pass2 = render(target, "clear");
        pass2.setPipeline(pipeline);
        pass2.setBindGroup(0, bind);
        pass2.draw(3);
        pass2.end();
      };
      filter(this.pipelines.x, this.rows, this.groups[0]);
      filter(this.pipelines.y, this.blur, this.mixed ? this.downGroup(pending.filtered) : this.groups[1]);
    }
    const pass = render(texture, "load");
    let current = null;
    const select = (kind) => {
      const wanted = [0, 0, 1, 3, 2, 0][kind];
      let next = this.pipelines[texture.format];
      if (this.metal) {
        const { functions, first } = this.metal;
        const id = functions[wanted] ? wanted : first;
        next = functions[id][texture.format];
        if (kind) this.variants |= 1 << id;
      }
      if (next !== current) {
        pass.setPipeline(next);
        current = next;
      }
    };
    select(0);
    pass.setBindGroup(0, full ? this.shadeGroup(pending.filtered) : this.groups[2]);
    if (center) pass.draw(3, 1, 0, count);
    for (let i = 0; i < plates.length; i++) {
      const b = plates[i];
      select(b.kind);
      pass.setScissorRect(b.x, b.y, b.w, b.h);
      pass.draw(3, 1, 0, i);
    }
    pass.end();
    return plates.length;
  }
};

// ../app/display.mjs
var shader = `
struct Vertex {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn vertex(@builtin(vertex_index) n: u32) -> Vertex {
  let uv = vec2f(f32((n << 1u) & 2u), f32(n & 2u));
  return Vertex(vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), 0, 1), uv);
}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
  // A wider footprint on small screens keeps thin text strokes visible.
  // Leave native-size pixels and magnified pixels on a single bilinear tap.
  let texel = 1.0 / vec2f(textureDimensions(source));
  let span = fwidth(in.uv);
  if (all(span <= texel * 1.01)) {
    return vec4f(textureSampleLevel(source, linearSampler, in.uv, 0).rgb, 1);
  }
  let d = 0.25 * span;
  let e = vec2f(d.x, -d.y);
  let sum = textureSampleLevel(source, linearSampler, in.uv - d, 0)
          + textureSampleLevel(source, linearSampler, in.uv + d, 0)
          + textureSampleLevel(source, linearSampler, in.uv - e, 0)
          + textureSampleLevel(source, linearSampler, in.uv + e, 0);
  return vec4f(sum.rgb * 0.25, 1);
}`;
var Display = class {
  constructor(canvas2, changed, glassEnabled = true) {
    this.glassEnabled = glassEnabled;
    this.canvas = canvas2;
    this.changed = changed;
    this.ready = this.prepare();
  }
  async prepare() {
    try {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter || adapter.info?.isFallbackAdapter || this.closed || this.software) return;
      const device = await adapter.requestDevice();
      if (this.closed || this.software) {
        device.destroy();
        return;
      }
      this.device = device;
      device.lost.then(() => this.fallback());
      device.addEventListener("uncapturederror", () => this.fallback());
      const format = navigator.gpu.getPreferredCanvasFormat();
      const module = device.createShaderModule({ code: shader });
      const pipeline = await device.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module, entryPoint: "vertex" },
        fragment: { module, entryPoint: "fragment", targets: [{ format }] }
      });
      if (this.closed || this.software) return;
      this.pipeline = pipeline;
      this.glass = new Glass(device);
      if (!await this.glass.ready) {
        this.glass?.close();
        this.glass = null;
      }
      if (this.closed || this.software) return;
      this.layers = new Layers(this, format);
      this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
      this.ctx = this.canvas.getContext("webgpu");
      this.ctx.configure({ device, format, alphaMode: "opaque" });
      this.observer = new ResizeObserver(() => {
        if (this.texture && this.resize()) this.draw();
      });
      this.observer.observe(this.canvas);
    } catch {
      this.fallback();
    }
  }
  async attachBlends(slots) {
    await this.ready;
    if (this.closed || !this.ctx) return;
    const c = this.canvas;
    const counters = ["blends", "expansions", "resamples", "packs", "masks", "matrices", "tints", "halfSpans", "mergeTables", "lumaTables"];
    const totals = counters.map(() => 0);
    let pixels = 0;
    this.blends = new BlendQueue(this.device, slots, (n, ms, op) => {
      c.dataset[counters[op]] = ++totals[op];
      if (counters[op] === "mergeTables" || counters[op] === "lumaTables") return;
      c.dataset.processedPixels = pixels += op === 3 ? n * 2 : n;
    }, (kind) => this.materialCommand(kind));
    await this.blends.start();
  }
  materialCommand(kind) {
    if (!this.glassEnabled || !this.glass || !this.ctx || this.closed || document.hidden) return;
    const source = this.layers?.current || this.pendingSurface ? null : this.texture;
    const { material, capture } = this.glass;
    const state = this.canvas.dataset;
    const pending = capture.pending;
    if (source) {
      if (kind === OVERLAY && state.glass < 4 && (pending?.view || !pending?.filtered && !pending?.confirmed)) {
        this.beginBackdrop();
      } else if ((kind === GLASS || kind === BACKDROP || kind === LENS) && state.glass === "0" && !pending && this.last.command === "SwapEnd" && this.last.format === "bgra8unorm") {
        this.beginBackdrop(true);
      }
    }
    material.submit(kind, capture.pending, source);
    state.materialRequests = material.requests;
    state.materialKinds = material.kinds;
    state.prepared = material.prepared;
  }
  resize() {
    const c = this.canvas;
    const rect = c.getBoundingClientRect();
    const { w, h } = this.last;
    const scale = Math.min(
      devicePixelRatio * Math.min(rect.width / w, rect.height / h),
      this.device.limits.maxTextureDimension2D / Math.max(w, h)
    );
    const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
    if (c.width === width && c.height === height) return false;
    c.width = width;
    c.height = height;
    return true;
  }
  draw() {
    try {
      const encoder = this.device.createCommandEncoder();
      if (this.pendingSurface) {
        this.pendingSurface = false;
        if (this.glassEnabled && this.glass) {
          this.canvas.dataset.glass = this.glass.encode(encoder, this.texture, this.last);
          this.canvas.dataset.metal = this.glass.variants ? this.canvas.dataset.glass : 0;
          this.canvas.dataset.metalVariants = this.glass.variants;
          this.canvas.dataset.backdrop = this.glass.capture.count;
          this.canvas.dataset.captured = this.glass.capture.fresh;
          this.canvas.dataset.earlyBackdrop = +this.glass.early;
          this.canvas.dataset.mixedBackdrop = +this.glass.mixed;
          this.canvas.dataset.materialShapes = this.glass.shaped;
        } else {
          delete this.canvas.dataset.glass;
          delete this.canvas.dataset.metal;
          delete this.canvas.dataset.metalVariants;
          delete this.canvas.dataset.backdrop;
          delete this.canvas.dataset.captured;
        }
      }
      if (this.layers?.current) this.layers.prepare(encoder);
      const pass = encoder.beginRenderPass({ colorAttachments: [{
        view: this.ctx.getCurrentTexture().createView(),
        loadOp: "clear",
        storeOp: "store",
        clearValue: [0, 0, 0, 1]
      }] });
      if (this.layers?.current) this.layers.encode(pass);
      else {
        pass.setPipeline(this.pipeline);
        pass.setBindGroup(0, this.bind);
      }
      pass.draw(3);
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    } catch {
      this.fallback();
    }
  }
  upload() {
    const { w, h, pixels, stride } = this.last;
    this.device.queue.writeTexture({ texture: this.texture }, pixels, { bytesPerRow: stride || 4 * w }, [w, h]);
    this.pendingSurface = true;
    if (!this.layers?.raf) this.draw();
  }
  async loadMetal(file, bytes2) {
    await this.ready;
    if (this.closed || !this.glassEnabled || !this.glass || !this.ctx || this.compiler) return;
    const controller2 = this.compiler = new AbortController();
    const status2 = this.canvas.dataset;
    status2.metalState = "loading";
    try {
      const source = await translateGlass(file, bytes2("metal-worker"), bytes2("metal-wasm"), controller2.signal);
      if (controller2.signal.aborted) return;
      await this.glass.installMetal(source);
      if (controller2.signal.aborted) return;
      status2.metalState = "ready";
      if (this.last && this.texture && this.glassEnabled) this.upload();
    } catch {
      if (!controller2.signal.aborted) status2.metalState = "fallback";
    }
  }
  setGlass(enabled2) {
    if (this.glassEnabled === enabled2) return;
    this.glassEnabled = enabled2;
    if (!enabled2) this.clearBackdrop();
    if (!this.ctx || !this.texture || !this.glass) return;
    if (this.layers?.current) this.layers.filter = this.layers.edgeSource;
    try {
      this.upload();
    } catch {
      this.fallback();
    }
  }
  beginBackdrop(view = false) {
    const capture = this.glass.capture;
    capture.begin(this.last, performance.now(), view);
    clearTimeout(this.pullTimeout);
    this.pullTimeout = setTimeout(() => {
      capture.pending = null;
    }, view ? 6e3 : 3e4);
  }
  pull(phase, x, y) {
    const capture = this.glass?.capture;
    if (!capture || !this.glassEnabled || !this.last) return;
    if (phase === 0) {
      capture.pending = null;
      if (x >= 0.67 && y <= 0.055 && !this.layers?.current && this.canvas.dataset.glass < 4) {
        this.beginBackdrop();
      }
    } else if (phase === 3 || phase === 2 && y < 0.12) capture.pending = null;
  }
  clearBackdrop() {
    clearTimeout(this.pullTimeout);
    this.glass?.capture.reset();
    if (!this.glassEnabled || this.closed) this.glass?.material?.reset();
    for (const key of ["materialRequests", "materialKinds", "prepared", "earlyBackdrop", "mixedBackdrop", "materialShapes"])
      delete this.canvas.dataset[key];
    delete this.canvas.dataset.backdrop;
    delete this.canvas.dataset.captured;
  }
  show(frame) {
    const { w, h } = frame;
    const previous = this.last;
    const changed = !previous || w !== previous.w || h !== previous.h || frame.format !== previous.format;
    if (changed || !this.layers?.rebase(frame.rebase, frame)) this.layers?.cancel();
    this.last = frame;
    if (!this.ctx) {
      this.fallback();
    } else {
      try {
        if (changed) {
          this.texture?.destroy();
          this.texture = this.device.createTexture({
            size: [w, h],
            format: frame.format || "rgba8unorm",
            usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT
          });
          this.bind = this.device.createBindGroup({
            layout: this.pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: this.texture.createView() }, { binding: 1, resource: this.sampler }]
          });
          this.resize();
          this.changed("WebGPU", w, h);
        }
        this.upload();
      } catch {
        this.fallback();
      }
    }
    return previous?.pixels;
  }
  fallback() {
    if (this.closed) return;
    if (!this.software) {
      this.software = true;
      this.release();
    }
    if (!this.last) return;
    const { w, h } = this.last;
    if (!this.paint || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.paint = this.canvas.getContext("2d", { alpha: false });
      this.changed("Canvas", w, h);
    }
    this.paint.putImageData(new ImageData(recover(this.last), w, h), 0, 0);
  }
  release() {
    this.clearBackdrop();
    delete this.canvas.dataset.glass;
    this.compiler?.abort();
    delete this.canvas.dataset.metal;
    delete this.canvas.dataset.metalVariants;
    delete this.canvas.dataset.metalState;
    this.glass?.close();
    this.glass = null;
    this.layers?.cancel();
    this.layers = null;
    this.blends?.close();
    this.observer?.disconnect();
    this.texture?.destroy();
    this.texture = null;
    this.device?.destroy();
    if (this.ctx || this.paint) {
      const fresh = this.canvas.cloneNode(false);
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
      this.ctx = this.paint = null;
    }
  }
  close() {
    this.closed = true;
    this.release();
    this.last = null;
  }
};
function recover({ pixels, format, w, h, stride = w * 4 }) {
  if (!format || format === "rgba8unorm") {
    if (stride === w * 4) return new Uint8ClampedArray(pixels, 0, w * h * 4);
    const packed = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) packed.set(new Uint8Array(pixels, y * stride, w * 4), y * w * 4);
    return packed;
  }
  const out = new Uint8ClampedArray(w * h * 4);
  const half = format === "rgba16float";
  const src = new DataView(pixels);
  for (let y = 0, d = 0; y < h; y++) {
    for (let x = 0, i = y * stride; x < w; x++, i += half ? 8 : 4) {
      if (half) {
        for (let j = 0; j < 3; j++) {
          const bits = src.getUint16(i + 2 * j, true), e = bits >> 10 & 31, m = bits & 1023;
          out[d++] = bits >> 15 || e === 31 && m ? 0 : e >= 15 ? 255 : Math.round(255 * (e ? 1024 + m : m) * 2 ** ((e || 1) - 25));
        }
      } else {
        out[d++] = src.getUint8(i + 2);
        out[d++] = src.getUint8(i + 1);
        out[d++] = src.getUint8(i);
      }
      out[d++] = 255;
    }
  }
  return out;
}

// startup-retry.mjs
function bootMonitor() {
  let probe = false, boot = false, early = false, disabled = false, text = "", anchor, count2 = 0;
  return ({ type, value }) => {
    if (disabled) return false;
    if (type === "sample" && value.label === "metal") probe = value.detail?.readbacks?.length === 18;
    if (type === "boot") boot = true;
    if (type === "tty" && boot) {
      text = (text + value).slice(-4096);
      if (text.includes("Early boot complete")) early = true;
      if (text.includes("panel link on") || text.includes("BOOTEXIT=")) disabled = true;
    }
    if (["frame", "power", "panel", "refused", "saved", "error"].includes(type)) disabled = true;
    if (type === "gpu" && /rejected|failed|lost/i.test(value)) disabled = true;
    if (type !== "stats" || !probe || !boot || !early || disabled) return false;
    const { time, read, compiled, relay, failed, posted, sent, updates } = value;
    if (![time, read, compiled, relay].every((v) => Number.isSafeInteger(v) && v >= 0) || failed !== 0 || posted !== 0 || sent !== 0 || updates !== 0) {
      disabled = true;
      return false;
    }
    if (!anchor || time <= anchor.time || relay !== anchor.relay || read < anchor.read || read - anchor.read > 24 || compiled < anchor.compiled || compiled - anchor.compiled > 320) {
      anchor = { time, read, compiled, relay };
      count2 = 1;
      return false;
    }
    return ++count2 >= 3 && time >= 45 && time - anchor.time >= 29;
  };
}
async function recoverBoot(start, notify, signal) {
  const stalled = Error("No display service after two cold starts. Select Start to try again.");
  for (let attempt = 1; attempt <= 2; attempt++) {
    signal.throwIfAborted();
    const monitor = bootMonitor();
    try {
      return await start((message, input) => {
        notify(message, input);
        if (monitor(message)) throw stalled;
      }, attempt);
    } catch (error) {
      if (error !== stalled || attempt === 2) throw error;
      signal.throwIfAborted();
      notify({ type: "retry", value: 2 });
    }
  }
}

// client.mjs
function platformIssue(system, env = globalThis, backend = "unkernel") {
  if (!env.isSecureContext) return "Open this site over HTTPS or on localhost.";
  if (!env.crossOriginIsolated || typeof env.SharedArrayBuffer !== "function")
    return "Shared memory is unavailable. The site host must enable COOP and COEP headers.";
  if (!env.navigator?.gpu) return "WebGPU is unavailable. Use a recent desktop Chromium browser with hardware acceleration.";
  if (backend === "unkernel" && (!env.WebAssembly?.Suspending || !env.WebAssembly.promising))
    return "This browser lacks WebAssembly JSPI. Use a recent 64-bit desktop Chromium browser.";
  if (system && typeof env.Atomics?.waitAsync !== "function")
    return "CPU workers require Atomics.waitAsync. Update your browser to run the system.";
  return "";
}
async function runGuest(files2, opts, notify, signal) {
  if (opts.system && opts.backend === "unkernel" && !opts.alternate && !opts.bootAttempt && !opts.resumeSaved)
    return recoverBoot((send2, bootAttempt) => runGuest(files2, { ...opts, bootAttempt }, send2, signal), notify, signal);
  const issue = platformIssue(opts.system, globalThis, opts.backend);
  if (issue) throw Error(issue);
  const binaries = {};
  const assets = [opts.backend, "ikernel", "kit", "record", "compiler", "probe", ...opts.system ? ["kwbox", "astc"] : ["foundation"]];
  await Promise.all(assets.map(async (key) => {
    const customSystem = opts.system && true;
    const path = opts.system && key === "unkernel" && true ? "unkernel-system" : key !== "ikernel" ? key : opts.alternate ? "ikernel-alt" : customSystem ? "ikernel-system" : key;
    const res = await fetch("./" + path, { signal });
    if (!res.ok) throw Error("Missing local asset " + key);
    binaries[key === opts.backend ? "kernel" : key] = new Uint8Array(await res.arrayBuffer());
  }));
  signal.throwIfAborted();
  const worker = new Worker(opts.system && false ? "./diagnostic.js" : "./worker.js", { type: "module" });
  const { createOffscreen, ...workerOpts } = opts;
  const off = createOffscreen ? createOffscreen(worker) : null;
  const samples2 = [];
  let startTime;
  const input = (data) => worker.postMessage({ ...data, type: "input" });
  let abort, timer;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (!opts.system) timer = setTimeout(() => reject(Error("Benchmark timeout")), 12e4);
      worker.onerror = (e) => reject(Error(e.message));
      worker.onmessage = ({ data }) => {
        try {
          if (data.type === "error") throw Error(data.value);
          if (data.type === "start") startTime = data.time;
          if (data.type === "shell") samples2.push({ label: "shell", ms: data.time - startTime });
          if (data.type === "sample") samples2.push(data.value);
          notify(data, input);
          if (data.type === "done") resolve({ backend: opts.backend, samples: samples2 });
        } catch (e) {
          reject(e);
        }
      };
      const transfer = Object.values(binaries).map((b) => b.buffer);
      if (off?.offscreen) transfer.push(off.offscreen);
      worker.postMessage({ ...workerOpts, binaries, files: files2, ...off?.offscreen ? { offscreen: off.offscreen } : {} }, transfer);
      off?.observe?.();
    });
  } finally {
    signal.removeEventListener("abort", abort);
    clearTimeout(timer);
    off?.cleanup?.();
    worker.terminate();
  }
}
function median(values) {
  const a = values.slice().sort((x, y) => x - y), n = a.length;
  if (!n || !a.every((x) => Number.isFinite(x) && x >= 0)) throw Error("Bad measurement");
  return (a[n - 1 >> 1] + a[n >> 1]) / 2;
}
function summary(run) {
  const all = (label) => run.samples.filter((s) => s.label === label).map((s) => s.ms);
  const df = all("df"), vm = all("vm_stat");
  return { shell: all("shell")[0], first: df[0], df: median(df.slice(1)), vm: median(vm.slice(1)), foundation: all("foundation")[0], metal: all("metal")[0] };
}

// ipa.mjs
var maxIPA = 128 * 1024 * 1024;
function ipaIssue(file) {
  if (!(file instanceof Blob) || typeof file.name !== "string" || !file.name.toLowerCase().endsWith(".ipa"))
    return "Choose one .ipa file.";
  if (file.size < 22) return "This IPA file is empty or incomplete.";
  if (file.size > maxIPA) return "Choose a smaller IPA. The limit is 128 MiB.";
  return "";
}

// ipa-controls.mjs
function ipaControls($2, send2) {
  const area = $2("installer"), pick2 = $2("installIPA"), input = $2("ipaFile"), progress = $2("ipaProgress");
  const buttons = $2("installedApps"), status2 = $2("ipaStatus"), snapshot = $2("snapshot");
  const tip = "Choose or drop a trusted, unencrypted ARM64 IPA here. Up to 128 MiB, for this session only.";
  const apps = /* @__PURE__ */ new Map();
  let ready = false, busy = false;
  function show(text, kind = "") {
    status2.textContent = text;
    status2.dataset.kind = kind;
  }
  function sync() {
    pick2.disabled = !ready || busy;
    for (const button of apps.values()) button.disabled = pick2.disabled;
    if (ready) snapshot.disabled = busy;
    progress.hidden = !busy;
  }
  function begin(request) {
    if (!ready || busy) return;
    busy = true;
    progress.removeAttribute("value");
    sync();
    show(request.open ? "Requesting launch\u2026" : "Preparing installer\u2026");
    send2(request);
  }
  function submit(files2) {
    if (!ready || busy) return;
    const file = files2.length === 1 ? files2[0] : null;
    const issue = ipaIssue(file);
    if (issue) show(issue, "error");
    else begin({ file });
  }
  pick2.onclick = () => input.click();
  input.onchange = () => {
    submit(input.files);
    input.value = "";
  };
  area.ondragover = (e) => {
    e.preventDefault();
    if (!pick2.disabled) area.dataset.hover = "";
  };
  area.ondragleave = () => delete area.dataset.hover;
  area.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    delete area.dataset.hover;
    submit(e.dataTransfer.files);
  };
  function reset() {
    ready = busy = false;
    input.value = "";
    buttons.replaceChildren();
    apps.clear();
    delete area.dataset.hover;
    show("Start iOS to install trusted, unencrypted ARM64 apps for this session.");
    sync();
  }
  reset();
  return {
    reset,
    get busy() {
      return busy;
    },
    enable(active) {
      ready = active;
      sync();
      if (active && !busy) show(tip);
      else if (!active) show("Resume iOS to install or open an app.");
    },
    update({ state, name, bundle, detail, percent, done, seconds }) {
      if (!busy) return;
      const label = name || "App";
      const text = {
        transfer: "Copying IPA into this session \xB7 " + percent + "%",
        validating: "Checking the IPA\u2026",
        extracting: "Extracting " + label + "\u2026",
        queued: "Waiting for the iOS installer\u2026",
        waiting: "Waiting for an earlier installation\u2026",
        checking: "Checking " + label + "\u2026",
        moving: "Installing " + label + "\u2026",
        registering: "Registering " + label + " with iOS\u2026",
        restoring: "Restoring the previous app\u2026",
        recovery: "Recovering the previous installation\u2026",
        installed: label + " installed for this session.",
        opening: "Opening " + label + "\u2026",
        requested: "Asked iOS to open " + label + ".",
        restored: "Update failed. The previous app was restored.",
        unconfirmed: "No receipt yet. Check iOS before trying again."
      };
      if (state === "transfer") progress.value = percent;
      else progress.removeAttribute("value");
      if (state === "installed") {
        if (!apps.has(bundle)) {
          const button = buttons.appendChild(document.createElement("button"));
          button.type = "button";
          button.title = bundle;
          button.onclick = () => begin({ open: bundle });
          apps.set(bundle, button);
        }
        apps.get(bundle).textContent = "Open " + label;
      }
      const ok = state === "installed" || state === "requested";
      const message = text[state] || detail || "The iOS installer rejected this app.";
      const elapsed = seconds >= 15 && !done ? " " + Math.floor(seconds / 60) + "m " + seconds % 60 + "s elapsed. Keep this tab open." : "";
      show(message + elapsed, ok ? "success" : done ? "error" : "");
      if (done) {
        busy = false;
        sync();
      }
    }
  };
}

// lz4.mjs
var HASH_LOG = 14;
var HASH_SIZE = 1 << HASH_LOG;
var HASH_SHIFT = 32 - HASH_LOG;

// opfs-checkpoint.mjs
var DIR_NAME = "tabphone-v5-checkpoint";
var LEGACY_DIR_NAME = "tabphone-v4-checkpoint";
var META_NAME = "meta.json";
var FORMAT_VERSION = 2;
var READ_BATCH_BYTES = 4 * 1024 * 1024;
var METAL_CACHE_MAX_BYTES = 48 * 1024 * 1024;
var DISK_CACHE_MAX_BYTES = 32 * 1024 * 1024;
function stampMatches(a, b) {
  if (!a || !b) return false;
  return Number(a.rootSize) === Number(b.rootSize) && Number(a.rootMtime) === Number(b.rootMtime) && Number(a.dataSize) === Number(b.dataSize) && Number(a.dataMtime) === Number(b.dataMtime);
}
async function getRootDir(opfsRoot) {
  if (opfsRoot) return opfsRoot;
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  return navigator.storage.getDirectory();
}
async function readMeta(dir) {
  try {
    const metaHandle = await dir.getFileHandle(META_NAME, { create: false });
    const file = await metaHandle.getFile();
    return JSON.parse(await file.text());
  } catch {
    return null;
  }
}
async function inspectOpfsCheckpoint(stamp = null, opfsRoot = null) {
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return null;
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: false });
    const meta = await readMeta(dir);
    if (meta?.version !== FORMAT_VERSION || !meta.kernelHeader || !meta.stamp) return null;
    return {
      valid: true,
      matchesStamp: stamp ? stampMatches(meta.stamp, stamp) : true,
      savedAt: meta.savedAt,
      cpus: meta.cpus,
      memoryMiB: meta.memoryMiB,
      online: !!meta.online,
      totalBytes: meta.totalBytes || 0,
      uncompressedBytes: meta.uncompressedBytes || 0,
      baseBytes: meta.baseBytes || 0,
      deltaBytes: meta.deltaBytes || 0,
      incremental: !!meta.incremental,
      memChunksCount: meta.memChunksCount || 0,
      deltaChunksCount: meta.deltaChunksCount || 0,
      diskPagesCount: meta.diskPagesCount || 0,
      fingerprint: meta.kernelHeader.fingerprint || "",
      stamp: meta.stamp
    };
  } catch {
    return null;
  }
}
async function clearOpfsCheckpoint(opfsRoot = null) {
  let cleared = false;
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return false;
    try {
      await root.removeEntry(DIR_NAME, { recursive: true });
      cleared = true;
    } catch {
    }
    try {
      await root.removeEntry(LEGACY_DIR_NAME, { recursive: true });
      cleared = true;
    } catch {
    }
    return cleared;
  } catch {
    return cleared;
  }
}
var STREAM_READ_BYTES = 16 * 1024 * 1024;

// opfs-overlay.mjs
var DIR_NAME2 = "tabphone-v9-data-overlay";
var META_NAME2 = "meta.json";
var FORMAT_VERSION2 = 1;
async function getRootDir2(opfsRoot) {
  if (opfsRoot) return opfsRoot;
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  return navigator.storage.getDirectory();
}
async function readMeta2(dir) {
  try {
    const h = await dir.getFileHandle(META_NAME2, { create: false });
    const file = await h.getFile();
    return JSON.parse(await file.text());
  } catch {
    return null;
  }
}
async function inspectOpfsOverlay(stamp = null, opfsRoot = null) {
  try {
    const root = await getRootDir2(opfsRoot);
    if (!root) return null;
    const dir = await root.getDirectoryHandle(DIR_NAME2, { create: false });
    const meta = await readMeta2(dir);
    if (meta?.version !== FORMAT_VERSION2 || !meta.stamp) return null;
    return {
      valid: true,
      matchesStamp: stamp ? stampMatches(meta.stamp, stamp) : true,
      pageCount: meta.pageCount || 0,
      rawBytes: meta.rawBytes || 0,
      storedBytes: meta.storedBytes || 0,
      logBytes: meta.logBytes || 0,
      updatedAt: meta.updatedAt || 0,
      stamp: meta.stamp
    };
  } catch {
    return null;
  }
}
async function clearOpfsOverlay(opfsRoot = null) {
  try {
    const root = await getRootDir2(opfsRoot);
    if (!root) return false;
    await root.removeEntry(DIR_NAME2, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

// hid-keyboard.mjs
var HID_PAGE_KEYBOARD = 7;
var HID_LEFT_SHIFT = 225;
var CODE_TO_HID = Object.freeze({
  KeyA: 4,
  KeyB: 5,
  KeyC: 6,
  KeyD: 7,
  KeyE: 8,
  KeyF: 9,
  KeyG: 10,
  KeyH: 11,
  KeyI: 12,
  KeyJ: 13,
  KeyK: 14,
  KeyL: 15,
  KeyM: 16,
  KeyN: 17,
  KeyO: 18,
  KeyP: 19,
  KeyQ: 20,
  KeyR: 21,
  KeyS: 22,
  KeyT: 23,
  KeyU: 24,
  KeyV: 25,
  KeyW: 26,
  KeyX: 27,
  KeyY: 28,
  KeyZ: 29,
  Digit1: 30,
  Digit2: 31,
  Digit3: 32,
  Digit4: 33,
  Digit5: 34,
  Digit6: 35,
  Digit7: 36,
  Digit8: 37,
  Digit9: 38,
  Digit0: 39,
  Enter: 40,
  NumpadEnter: 40,
  Escape: 41,
  Backspace: 42,
  Tab: 43,
  Space: 44,
  Minus: 45,
  Equal: 46,
  BracketLeft: 47,
  BracketRight: 48,
  Backslash: 49,
  Semicolon: 51,
  Quote: 52,
  Backquote: 53,
  Comma: 54,
  Period: 55,
  Slash: 56,
  CapsLock: 57,
  F1: 58,
  F2: 59,
  F3: 60,
  F4: 61,
  F5: 62,
  F6: 63,
  F7: 64,
  F8: 65,
  F9: 66,
  F10: 67,
  F11: 68,
  F12: 69,
  Home: 74,
  PageUp: 75,
  Delete: 76,
  End: 77,
  PageDown: 78,
  ArrowRight: 79,
  ArrowLeft: 80,
  ArrowDown: 81,
  ArrowUp: 82,
  ControlLeft: 224,
  ShiftLeft: 225,
  AltLeft: 226,
  MetaLeft: 227,
  ControlRight: 228,
  ShiftRight: 229,
  AltRight: 230,
  MetaRight: 231
});
var ASCII_MAP = /* @__PURE__ */ new Map([
  ["\n", [40, false]],
  ["\r", [40, false]],
  ["	", [43, false]],
  [" ", [44, false]],
  ["-", [45, false]],
  ["_", [45, true]],
  ["=", [46, false]],
  ["+", [46, true]],
  ["[", [47, false]],
  ["{", [47, true]],
  ["]", [48, false]],
  ["}", [48, true]],
  ["\\", [49, false]],
  ["|", [49, true]],
  [";", [51, false]],
  [":", [51, true]],
  ["'", [52, false]],
  ['"', [52, true]],
  ["`", [53, false]],
  ["~", [53, true]],
  [",", [54, false]],
  ["<", [54, true]],
  [".", [55, false]],
  [">", [55, true]],
  ["/", [56, false]],
  ["?", [56, true]],
  ["!", [30, true]],
  ["@", [31, true]],
  ["#", [32, true]],
  ["$", [33, true]],
  ["%", [34, true]],
  ["^", [35, true]],
  ["&", [36, true]],
  ["*", [37, true]],
  ["(", [38, true]],
  [")", [39, true]]
]);
function codeToHid(code) {
  return CODE_TO_HID[code] ?? 0;
}
function charToHid(ch) {
  if (!ch || ch.length !== 1) return null;
  const c = ch.charCodeAt(0);
  if (c >= 97 && c <= 122) return { key: 4 + (c - 97), shift: false };
  if (c >= 65 && c <= 90) return { key: 4 + (c - 65), shift: true };
  if (c >= 49 && c <= 57) return { key: 30 + (c - 49), shift: false };
  if (c === 48) return { key: 39, shift: false };
  const mapped = ASCII_MAP.get(ch);
  return mapped ? { key: mapped[0], shift: mapped[1] } : null;
}
function textToHidBatch(text, maxChars = 512) {
  const batch = [];
  const s = String(text ?? "").slice(0, maxChars);
  for (let i = 0; i < s.length; i++) {
    const info = charToHid(s[i]);
    if (!info) continue;
    if (info.shift) batch.push({ page: HID_PAGE_KEYBOARD, key: HID_LEFT_SHIFT, down: true, delay: 8e-3 });
    batch.push({ page: HID_PAGE_KEYBOARD, key: info.key, down: true, delay: 0.012 });
    batch.push({ page: HID_PAGE_KEYBOARD, key: info.key, down: false, delay: 0.012 });
    if (info.shift) batch.push({ page: HID_PAGE_KEYBOARD, key: HID_LEFT_SHIFT, down: false, delay: 8e-3 });
  }
  return batch;
}
var clamp2 = (n, lo = 0.04, hi = 0.96) => Math.min(hi, Math.max(lo, n));
function pinchGestureBatch({
  cx = 0.5,
  cy = 0.5,
  zoomIn = 1,
  rotateRad = 0,
  steps = 8
} = {}) {
  const x0 = clamp2(cx, 0.18, 0.82);
  const y0 = clamp2(cy, 0.18, 0.82);
  const rStart = zoomIn >= 0 ? 0.08 : 0.22;
  const rEnd = zoomIn >= 0 ? 0.22 : 0.08;
  const baseAngle = 0.45;
  const batch = [];
  const n = Math.max(3, Math.min(20, steps | 0));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const r = rotateRad ? 0.15 : rStart + (rEnd - rStart) * t;
    const a = baseAngle + rotateRad * t;
    const dx2 = Math.cos(a) * r;
    const dy2 = Math.sin(a) * r * (1170 / 2532);
    const phase = i === 0 ? 0 : 1;
    batch.push({ finger: 0, phase, x: clamp2(x0 - dx2), y: clamp2(y0 - dy2), delay: 0 });
    batch.push({ finger: 1, phase, x: clamp2(x0 + dx2), y: clamp2(y0 + dy2), delay: 0.016 });
  }
  const rFinal = rotateRad ? 0.15 : rEnd;
  const aFinal = baseAngle + rotateRad;
  const dx = Math.cos(aFinal) * rFinal;
  const dy = Math.sin(aFinal) * rFinal * (1170 / 2532);
  batch.push({ finger: 0, phase: 2, x: clamp2(x0 - dx), y: clamp2(y0 - dy), delay: 0 });
  batch.push({ finger: 1, phase: 2, x: clamp2(x0 + dx), y: clamp2(y0 + dy), delay: 0.016 });
  return batch;
}

// device-bridges.mjs
var ORIENT_PORTRAIT = 1;
var ORIENT_LANDSCAPE_LEFT = 3;
var ORIENT_LANDSCAPE_RIGHT = 4;
var clamp01 = (n) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
function mapScreenPoint(nx, ny, orient = ORIENT_PORTRAIT) {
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
function rotateWheelDelta(dx, dy, orient = ORIENT_PORTRAIT) {
  if (orient === ORIENT_LANDSCAPE_LEFT) return { dx: -dy, dy: dx };
  if (orient === ORIENT_LANDSCAPE_RIGHT) return { dx: dy, dy: -dx };
  return { dx, dy };
}
function validateLocation(lat, lon) {
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  return { lat: Math.round(la * 1e6) / 1e6, lon: Math.round(lo * 1e6) / 1e6 };
}
var MAX_IMPORT_BYTES = 32 * 1024 * 1024;
var PHOTO_EXTS = /* @__PURE__ */ new Set([".png", ".jpg", ".jpeg", ".heic", ".webp", ".gif"]);
var DOC_EXTS = /* @__PURE__ */ new Set([".pdf", ".txt", ".md", ".json", ".csv", ".zip", ".html", ".svg"]);
function sanitizeGuestFilename(name) {
  const base = String(name || "file").replace(/^.*[/\\]/, "").replace(/[^A-Za-z0-9._-]/g, "_");
  const trimmed = base.replace(/^\.+/, "") || "import.bin";
  return trimmed.slice(0, 120);
}
function classifyDroppedFile(file) {
  if (!file || typeof file.name !== "string") return { kind: "unsupported", reason: "Invalid file" };
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".ipa")) return { kind: "ipa", safeName: sanitizeGuestFilename(file.name) };
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot) : "";
  if (file.size <= 0) return { kind: "unsupported", reason: "Empty file" };
  if (file.size > MAX_IMPORT_BYTES) return { kind: "unsupported", reason: "File exceeds 32 MiB limit" };
  if (PHOTO_EXTS.has(ext)) return { kind: "photo", safeName: sanitizeGuestFilename(file.name) };
  if (DOC_EXTS.has(ext)) return { kind: "document", safeName: sanitizeGuestFilename(file.name) };
  return { kind: "unsupported", reason: `Unsupported file type (${ext || "unknown"})` };
}
function hasNonAscii(text) {
  if (typeof text !== "string") return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 126 && c !== 10 && c !== 13 && c !== 9) return true;
  }
  return false;
}
function createMultiTouchBridge({
  getFrameRect,
  getOrientation,
  send: send2,
  stamp,
  coalesceMs = 8,
  now = () => performance.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id)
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
    const fn = send2();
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
    const fn = send2();
    if (!fn) return false;
    const rect = getFrameRect();
    if (!rect || !rect.width || !rect.height) return false;
    const orient = getOrientation();
    const list = event.changedTouches || [];
    let sentAny = false;
    const ts = phase === 1 && coalesceMs > 0 ? now() : 0;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const finger = phase === 0 ? allocSlot(t.identifier) : phase >= 2 ? releaseSlot(t.identifier) : slots.indexOf(t.identifier);
      if (finger < 0) continue;
      const nx = (t.clientX - rect.left) / rect.width;
      const ny = (t.clientY - rect.top) / rect.height;
      const pt = mapScreenPoint(nx, ny, orient);
      const ev = {
        phase,
        finger,
        ...stamp ? { at: stamp(event) } : {},
        x: pt.x,
        y: pt.y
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
      const fn = send2();
      for (let i = 0; i < slots.length; i++) {
        if (slots[i] !== null) {
          fn?.({ phase: 3, finger: i, x: 0.5, y: 0.5 });
          slots[i] = null;
        }
      }
    }
  };
}
var GAMEPAD_MAP = [
  { btn: 0, page: HID_PAGE_KEYBOARD, key: 40 },
  // A -> Enter
  { btn: 1, page: HID_PAGE_KEYBOARD, key: 41 },
  // B -> Escape
  { btn: 2, page: HID_PAGE_KEYBOARD, key: 44 },
  // X -> Space
  { btn: 3, page: HID_PAGE_KEYBOARD, key: 28 },
  // Y -> Y
  { btn: 4, page: HID_PAGE_KEYBOARD, key: 20 },
  // L1 -> Q
  { btn: 5, page: HID_PAGE_KEYBOARD, key: 8 },
  // R1 -> E
  { btn: 6, page: HID_PAGE_KEYBOARD, key: 225 },
  // L2 -> Left Shift
  { btn: 7, page: HID_PAGE_KEYBOARD, key: 229 },
  // R2 -> Right Shift
  { btn: 8, page: HID_PAGE_KEYBOARD, key: 43 },
  // Select -> Tab
  { btn: 9, page: HID_PAGE_KEYBOARD, key: 40 },
  // Start -> Enter
  { btn: 10, page: HID_PAGE_KEYBOARD, key: 9 },
  // L3 -> F
  { btn: 11, page: HID_PAGE_KEYBOARD, key: 10 },
  // R3 -> G
  { btn: 12, page: HID_PAGE_KEYBOARD, key: 82 },
  // D-Pad Up -> Up Arrow
  { btn: 13, page: HID_PAGE_KEYBOARD, key: 81 },
  // D-Pad Down -> Down Arrow
  { btn: 14, page: HID_PAGE_KEYBOARD, key: 80 },
  // D-Pad Left -> Left Arrow
  { btn: 15, page: HID_PAGE_KEYBOARD, key: 79 },
  // D-Pad Right -> Right Arrow
  { btn: 16, page: 12, key: 64 }
  // Guide/Home -> iOS Home
];
function createGamepadBridge({
  send: send2,
  onStatus = null,
  env = globalThis
}) {
  const held = /* @__PURE__ */ new Map();
  let rafId = 0;
  let active = false;
  let lastLabel = "";
  const setKey = (token, page, key, down) => {
    const was = held.has(token);
    if (down === was) return;
    const fn = send2();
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
    const fn = send2();
    for (const { page, key } of held.values()) {
      fn?.({ page, key, down: false });
    }
    held.clear();
  }
  function pollOnce() {
    const pads = typeof env.navigator?.getGamepads === "function" ? [...env.navigator.getGamepads()].filter(Boolean) : [];
    const label = pads.length ? `${pads.length} connected (${pads[0].id.slice(0, 36)})` : "No gamepad";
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
      const pressed = !!(btns[m.btn]?.pressed || btns[m.btn]?.value > 0.5);
      setKey("b" + m.btn, m.page, m.key, pressed);
    }
    const ax = pad.axes?.[0] || 0;
    const ay = pad.axes?.[1] || 0;
    const rx = pad.axes?.[2] || 0;
    const ry = pad.axes?.[3] || 0;
    const dead = 0.35;
    setKey("ax-", HID_PAGE_KEYBOARD, 80, ax < -dead);
    setKey("ax+", HID_PAGE_KEYBOARD, 79, ax > dead);
    setKey("ay-", HID_PAGE_KEYBOARD, 82, ay < -dead);
    setKey("ay+", HID_PAGE_KEYBOARD, 81, ay > dead);
    setKey("rx-", HID_PAGE_KEYBOARD, 13, rx < -dead);
    setKey("rx+", HID_PAGE_KEYBOARD, 15, rx > dead);
    setKey("ry-", HID_PAGE_KEYBOARD, 12, ry < -dead);
    setKey("ry+", HID_PAGE_KEYBOARD, 14, ry > dead);
  }
  function tick() {
    if (!active) {
      rafId = 0;
      return;
    }
    pollOnce();
    if (active && typeof env.requestAnimationFrame === "function") {
      rafId = env.requestAnimationFrame(tick);
    }
  }
  function startLoop() {
    if (active) return;
    active = true;
    pollOnce();
    if (active && !rafId && typeof env.requestAnimationFrame === "function") {
      rafId = env.requestAnimationFrame(tick);
    }
  }
  const onConnect = () => startLoop();
  const onDisconnect = () => pollOnce();
  if (typeof env.addEventListener === "function") {
    env.addEventListener("gamepadconnected", onConnect);
    env.addEventListener("gamepaddisconnected", onDisconnect);
  }
  return {
    pollOnce,
    releaseAll,
    dispose() {
      active = false;
      if (rafId && typeof env.cancelAnimationFrame === "function") env.cancelAnimationFrame(rafId);
      rafId = 0;
      releaseAll();
      if (typeof env.removeEventListener === "function") {
        env.removeEventListener("gamepadconnected", onConnect);
        env.removeEventListener("gamepaddisconnected", onDisconnect);
      }
    }
  };
}
function createMediaBridge({ send: send2, onMicStatus = null, onCamStatus = null, env = globalThis }) {
  let micStream = null;
  let micCtx = null;
  let micTimer = 0;
  let camStream = null;
  let camVideo = null;
  let camCanvas = null;
  let camTimer = 0;
  const supported = !!env.navigator?.mediaDevices?.getUserMedia;
  async function toggleMic() {
    if (micStream) {
      stopMic();
      return false;
    }
    if (!supported) {
      onMicStatus?.("Unavailable in this browser");
      return false;
    }
    try {
      micStream = await env.navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const Ctx = env.AudioContext || env.webkitAudioContext;
      if (Ctx) {
        micCtx = new Ctx({ sampleRate: 16e3 });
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
            pcm[i] = s * 32767 | 0;
          }
          const rms = Math.sqrt(sum / buf.length);
          const db = rms > 1e-5 ? Math.round(20 * Math.log10(rms)) : -60;
          onMicStatus?.(`Active \xB7 ${db} dB`);
          send2()?.({ media: "mic", pcm: new Uint8Array(pcm.buffer) });
        }, 200);
      } else {
        onMicStatus?.("Active");
      }
      return true;
    } catch (err) {
      stopMic();
      onMicStatus?.(err?.name === "NotAllowedError" ? "Permission denied" : "No microphone");
      return false;
    }
  }
  function stopMic() {
    if (micTimer) {
      clearInterval(micTimer);
      micTimer = 0;
    }
    if (micCtx) {
      void micCtx.close().catch(() => {
      });
      micCtx = null;
    }
    if (micStream) {
      for (const t of micStream.getTracks()) t.stop();
      micStream = null;
    }
    onMicStatus?.("Off");
  }
  async function toggleCamera() {
    if (camStream) {
      stopCamera();
      return false;
    }
    if (!supported) {
      onCamStatus?.("Unavailable in this browser");
      return false;
    }
    try {
      camStream = await env.navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } });
      const track = camStream.getVideoTracks()[0];
      const settings = track?.getSettings?.() || {};
      const w = settings.width || 640;
      const h = settings.height || 480;
      if (typeof document !== "undefined") {
        camVideo = document.createElement("video");
        camVideo.muted = true;
        camVideo.playsInline = true;
        camVideo.srcObject = camStream;
        await camVideo.play().catch(() => {
        });
        camCanvas = document.createElement("canvas");
        camCanvas.width = Math.min(w, 640);
        camCanvas.height = Math.min(h, 480);
        const ctx = camCanvas.getContext("2d");
        camTimer = setInterval(() => {
          if (!camStream || !camVideo || camVideo.readyState < 2 || !ctx) return;
          ctx.drawImage(camVideo, 0, 0, camCanvas.width, camCanvas.height);
          camCanvas.toBlob((blob) => {
            if (!blob || !camStream) return;
            blob.arrayBuffer().then((ab) => {
              send2()?.({ media: "camera", jpeg: new Uint8Array(ab), width: camCanvas.width, height: camCanvas.height });
            }).catch(() => {
            });
          }, "image/jpeg", 0.72);
        }, 500);
      }
      onCamStatus?.(`Active \xB7 ${w}\xD7${h}`);
      return true;
    } catch (err) {
      stopCamera();
      onCamStatus?.(err?.name === "NotAllowedError" ? "Permission denied" : "No camera");
      return false;
    }
  }
  function stopCamera() {
    if (camTimer) {
      clearInterval(camTimer);
      camTimer = 0;
    }
    if (camVideo) {
      camVideo.srcObject = null;
      camVideo = null;
    }
    camCanvas = null;
    if (camStream) {
      for (const t of camStream.getTracks()) t.stop();
      camStream = null;
    }
    onCamStatus?.("Off");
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
    }
  };
}

// vendor/js/core/sound.ts
var INIT_CAPTURE = 1 << 30;
var SOUND_FORMAT_U8 = 1;
function pcmToFloat32(data, format, out) {
  const n = format.format === SOUND_FORMAT_U8 ? data.length : data.length >> 1;
  const f = out && out.length === n ? out : new Float32Array(n);
  if (format.format === SOUND_FORMAT_U8) {
    for (let i = 0; i < n; i++) f[i] = (data[i] - 128) / 128;
  } else {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < n; i++) f[i] = dv.getInt16(i * 2, true) / 32768;
  }
  return f;
}

// vendor/js/web/audio.ts
var TARGET_S = 0.06;
var MAX_S = 0.3;
var HOLD_S = 10;
var QUIET_S = 0.5;
var START_MS = 1e3;
var GESTURES = ["keydown", "mousedown", "pointerup", "touchend", "click"];
var AUDIO_WORKLET = `
const TARGET = ${TARGET_S}, MAX = ${MAX_S};
class KwPcm extends AudioWorkletProcessor {
	constructor() {
		super();
		this.q = []; this.off = 0; this.sec = 0; this.avg = TARGET;
		this.playing = false; this.ending = false;
		this.underruns = 0; this.dropped = 0; this.report = 0;
		this.port.onmessage = (e) => {
			const m = e.data;
			if (m.t === "pcm") {
				const frames = m.d.length / m.ch;
				this.q.push({ d: m.d, ch: m.ch, rate: m.rate, frames, keep: m.keep });
				this.sec += frames / m.rate;
				this.ending = false;
				if (!m.keep && this.sec > MAX) {
					const cut = this.q[0].keep;
					if (cut) this.playing = false;
					while (this.q.length > 1 && (cut ? this.q[0].keep : this.sec > TARGET)) {
						const c = this.q.shift();
						this.sec -= (c.frames - this.off) / c.rate;
						this.off = 0;
						this.dropped++;
					}
				}
			} else if (m.t === "start") this.ending = false;
			else if (m.t === "end") this.ending = true;
		};
	}
	process(inputs, outputs) {
		const out = outputs[0], L = out[0], R = out[1] || out[0], n = L.length;
		let i = 0;
		if (!this.playing && this.q.length && (this.sec >= TARGET || this.ending)) this.playing = true;
		if (this.playing) {
			if (this.q.length && this.q[0].keep) this.avg = TARGET;
			else this.avg += (this.sec - this.avg) * (n / sampleRate);
			const steer = 1 + Math.max(-0.01, Math.min(0.01, (this.avg - TARGET) * 0.1));
			for (; i < n; i++) {
				const c = this.q[0];
				if (!c) {
					this.playing = false;
					if (!this.ending) this.underruns++;
					break;
				}
				const f = Math.floor(this.off), t = this.off - f;
				const nx = f + 1 < c.frames ? c : this.q[1], g = f + 1 < c.frames ? f + 1 : 0;
				const l0 = c.d[f * c.ch], r0 = c.d[f * c.ch + c.ch - 1];
				const l1 = nx ? nx.d[g * nx.ch] : l0, r1 = nx ? nx.d[g * nx.ch + nx.ch - 1] : r0;
				L[i] = l0 + (l1 - l0) * t;
				R[i] = r0 + (r1 - r0) * t;
				const step = c.rate / sampleRate * steer;
				this.off += step;
				this.sec -= step / c.rate;
				while (this.q.length && this.off >= this.q[0].frames) {
					this.off -= this.q[0].frames;
					this.q.shift();
				}
			}
			if (!this.q.length) this.sec = 0;
		}
		for (; i < n; i++) L[i] = R[i] = 0;
		if ((this.report += n) >= sampleRate / 10) {
			this.report = 0;
			this.port.postMessage({ sec: this.sec, underruns: this.underruns, dropped: this.dropped });
		}
		return true;
	}
}
registerProcessor("kw-pcm", KwPcm);
`;
var secondsOf = (p) => p.d.length / p.ch / p.rate;
function isSilent(d) {
  for (let i = 0; i < d.length; i++) if (d[i] !== 0) return false;
  return true;
}
var audioContextClass = () => globalThis.AudioContext ?? globalThis.webkitAudioContext;
var nav = () => globalThis.navigator;
function mayStart() {
  const n = nav();
  if (n?.userActivation?.hasBeenActive) return true;
  try {
    return n?.getAutoplayPolicy?.("audiocontext") === "allowed";
  } catch {
    return false;
  }
}
function createAudioOut(opts = {}) {
  const log2 = opts.log ?? (() => {
  });
  const holdS = opts.holdSeconds !== void 0 && opts.holdSeconds >= 0 ? opts.holdSeconds : HOLD_S;
  let state = "idle", told = "idle";
  let saidWaiting = false;
  let muted = opts.muted ?? false;
  let failed = false, closed = false;
  let ctx = null;
  let gain = null;
  let node = null;
  let mode = null;
  let wanted = false, heard = false, streaming = false;
  let quietS = 0, sinceSound = Infinity;
  let playing = false, toldPlaying = false;
  let ran = false;
  let starting = null;
  let held = [];
  let heldS = 0;
  let kept = false, keptUntil = 0;
  let queuedS = 0, underruns = 0, dropped = 0, workletDropped = 0;
  let nextTime = 0;
  const heldSources = /* @__PURE__ */ new Set();
  let armed = false;
  const running = () => ctx?.state === "running";
  const live = () => streaming && quietS < QUIET_S;
  const ready = () => running() && (mode === "buffers" || node !== null);
  const currentState = () => {
    if (closed) return "closed";
    if (failed) return "unavailable";
    if (running()) return heard ? "running" : "idle";
    if (starting !== null) return state;
    return held.length || streaming && heard ? "waiting" : "idle";
  };
  const notePlaying = () => {
    const next = streaming && sinceSound < QUIET_S;
    if (next === playing) return;
    playing = next;
    queueMicrotask(() => {
      if (toldPlaying === playing) return;
      toldPlaying = playing;
      try {
        opts.onPlaying?.(playing);
      } catch (e) {
        log2(`[audio] onPlaying failed: ${e}`);
      }
    });
  };
  const onGesture = () => resume();
  const arm = (on) => {
    if (on === armed || typeof document === "undefined") return;
    armed = on;
    for (const ev of GESTURES) {
      if (on) document.addEventListener(ev, onGesture, { capture: true, passive: true });
      else document.removeEventListener(ev, onGesture, { capture: true });
    }
  };
  const update = () => {
    arm(!closed && !failed && !running() && (wanted || ctx !== null));
    const next = currentState();
    if (next === state) return;
    state = next;
    if (state === "running") {
      saidWaiting = false;
      log2(`[audio] playing (${ctx.sampleRate} Hz, ${mode})`);
    }
    if (state === "waiting" && !saidWaiting) {
      saidWaiting = true;
      log2("[audio] sound starts at the next tap, click or key press");
    }
    queueMicrotask(() => {
      if (told === state) return;
      told = state;
      try {
        opts.onChange?.(state);
      } catch (e) {
        log2(`[audio] onChange failed: ${e}`);
      }
    });
  };
  const stopStarting = () => {
    if (starting !== null) clearTimeout(starting);
    starting = null;
  };
  const dropHeld = () => {
    held = [];
    heldS = 0;
  };
  const fail = (why) => {
    failed = true;
    stopStarting();
    dropHeld();
    log2(`[audio] ${why}: no sound`);
    update();
  };
  const hold = (p) => {
    if (p.silent && (!held.length || quietS > QUIET_S)) return;
    const before = ran ? 0 : holdS;
    const limit = running() || starting !== null ? Math.max(before, MAX_S) : before;
    held.push(p);
    heldS += secondsOf(p);
    while (held.length && (heldS > limit || held[0].silent)) {
      heldS -= secondsOf(held.shift());
      dropped++;
    }
    if (!held.length) heldS = 0;
  };
  const play = (p, keep) => {
    const { d, ch, rate } = p;
    const seconds = secondsOf(p);
    ran = true;
    if (mode === "worklet") {
      node.port.postMessage({ t: "pcm", d, ch, rate, keep }, [d.buffer]);
      queuedS += seconds;
      if (!keep && queuedS > MAX_S) queuedS = kept ? seconds : TARGET_S;
      kept = keep;
      return Math.round(queuedS * rate);
    }
    const c = ctx;
    const now = c.currentTime;
    if (!keep && kept && nextTime - now > MAX_S) {
      for (const s of heldSources) s.stop();
      nextTime = now;
    }
    kept = keep;
    if (nextTime < now + 5e-3) {
      if (nextTime && !keep) underruns++;
      nextTime = now + TARGET_S;
    }
    if (!keep && nextTime - now > MAX_S) {
      dropped++;
      return Math.round((nextTime - now) * rate);
    }
    const frames = d.length / ch;
    const buf = c.createBuffer(ch, frames, rate);
    for (let k = 0; k < ch; k++) {
      const plane = new Float32Array(frames);
      for (let i = 0; i < frames; i++) plane[i] = d[i * ch + k];
      buf.copyToChannel(plane, k);
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(gain);
    src.start(nextTime);
    if (keep) {
      heldSources.add(src);
      src.onended = () => {
        heldSources.delete(src);
      };
    }
    nextTime += seconds;
    queuedS = nextTime - now;
    return Math.round(queuedS * rate);
  };
  const flush = () => {
    if (!held.length || !ready()) return;
    const keep = !live();
    if (!keep && (heldS > MAX_S || mode === "buffers")) {
      while (held.length > 1 && heldS > TARGET_S) {
        heldS -= secondsOf(held.shift());
        dropped++;
      }
      if (mode === "buffers") nextTime = Math.max(nextTime, ctx.currentTime + Math.max(0.01, TARGET_S - heldS));
    }
    const list = held;
    if (keep) keptUntil = performance.now() + heldS * 1e3;
    dropHeld();
    for (const p of list) play(p, keep);
    if (keep) node?.port.postMessage({ t: "end" });
  };
  const onContextState = () => {
    if (closed) return;
    if (running()) {
      stopStarting();
      ran = true;
    }
    flush();
    update();
  };
  const create = () => {
    const AC = audioContextClass();
    if (!AC) return fail("no Web Audio in this browser");
    let c;
    try {
      c = new AC({ latencyHint: "interactive" });
    } catch (e) {
      return fail(`cannot create an AudioContext (${e})`);
    }
    ctx = c;
    c.addEventListener("statechange", onContextState);
    gain = c.createGain();
    gain.gain.value = muted ? 0 : 1;
    gain.connect(c.destination);
    mode = c.audioWorklet && globalThis.isSecureContext ? "worklet" : "buffers";
    log2(`[audio] AudioContext ${c.sampleRate} Hz, ${mode === "worklet" ? "AudioWorklet" : "scheduled buffers (no AudioWorklet here)"}, base latency ${((c.baseLatency ?? 0) * 1e3).toFixed(0)} ms`);
    if (mode !== "worklet") return;
    const url = new URL("./audio-worklet.js", import.meta.url).href;
    c.audioWorklet.addModule(url).then(() => {
      if (closed) return;
      const n = new AudioWorkletNode(c, "kw-pcm", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      n.port.onmessage = (e) => {
        queuedS = e.data.sec;
        underruns = e.data.underruns;
        workletDropped = e.data.dropped;
      };
      n.connect(gain);
      node = n;
    }).catch((e) => {
      if (closed) return;
      log2(`[audio] AudioWorklet failed (${e}); using scheduled buffers`);
      mode = "buffers";
    }).finally(() => {
      onContextState();
    });
  };
  const start = () => {
    if (!ctx) create();
    const c = ctx;
    if (!c || c.state === "running" || c.state === "closed") return;
    starting ??= setTimeout(() => {
      starting = null;
      update();
    }, START_MS);
    void c.resume().catch(() => {
    });
    try {
      const src = c.createBufferSource();
      src.buffer = c.createBuffer(1, 1, c.sampleRate);
      src.connect(c.destination);
      src.start();
    } catch {
    }
  };
  const resume = () => {
    if (closed || failed) return;
    wanted = true;
    if (!nav()?.userActivation || mayStart()) start();
    update();
  };
  const want = () => {
    wanted = true;
    if (ctx) return;
    if (!audioContextClass()) fail("no Web Audio in this browser");
    else if (mayStart()) start();
  };
  return {
    // Most devices run at 48 kHz; the context does not exist yet to ask.
    rate: 48e3,
    onState(s, ev) {
      streaming = s.playing;
      if (ev === "open") sinceSound = Infinity;
      notePlaying();
      if (closed || failed) return;
      if (ev === "prepare" || ev === "start") want();
      if (ev === "start" && ctx && nextTime < ctx.currentTime) nextTime = 0;
      if (ev === "start") node?.port.postMessage({ t: "start" });
      if (ev === "drain" || ev === "stop") node?.port.postMessage({ t: "end" });
      if (ev === "close" && (underruns || dropped || workletDropped)) {
        log2(`[audio] stream closed: ${underruns} underruns, ${dropped + workletDropped} chunks dropped so far`);
      }
      update();
    },
    onChunk(chunk) {
      if (closed || failed || !chunk.frames) return 0;
      const d = pcmToFloat32(chunk.data, chunk.format);
      const p = { d, ch: chunk.format.channels, rate: chunk.format.rate, silent: isSilent(d) };
      quietS = p.silent ? quietS + secondsOf(p) : 0;
      sinceSound = p.silent ? sinceSound + secondsOf(p) : 0;
      heard ||= !p.silent;
      notePlaying();
      want();
      let queued = 0;
      if (ready()) {
        flush();
        if (!(kept && p.silent && performance.now() < keptUntil)) queued = play(p, false);
      } else if (!failed) hold(p);
      update();
      return queued;
    },
    get state() {
      return state;
    },
    get playing() {
      return playing;
    },
    get muted() {
      return muted;
    },
    set muted(on) {
      muted = on;
      if (gain) gain.gain.value = on ? 0 : 1;
    },
    resume,
    stats: () => ({
      mode,
      state: ctx?.state ?? null,
      sampleRate: ctx?.sampleRate ?? 0,
      dropped: dropped + workletDropped,
      underruns,
      queuedS,
      heldS
    }),
    async close() {
      if (closed) return;
      closed = true;
      stopStarting();
      dropHeld();
      heldSources.clear();
      node?.disconnect();
      ctx?.removeEventListener("statechange", onContextState);
      update();
      if (ctx && ctx.state !== "closed") await ctx.close().catch(() => {
      });
    }
  };
}

// ui.mjs
var $ = (id) => document.getElementById(id);
var lastStatusText = "";
var displayVisible = false;
var status = (s) => {
  if (s !== lastStatusText) {
    lastStatusText = s;
    $("status").textContent = s;
  }
};
var controls = [...document.querySelectorAll("#controls button")];
var deviceButtons = [...document.querySelectorAll('#deviceControls button:not(#resetOverlay), #deviceControls input[type="range"], #deviceControls input[type="number"], #deviceControls input[type="text"], #deviceControls select, #clipAuto')];
var visitor = document.body.hasAttribute("data-visitor");
var defaultGuest = $("guest").value;
var networkHint = $("networkStatus").textContent;
var names = ["Image", "rootfs.img", "data.img"];
var files;
var controller;
var send;
var display;
var pointer;
var control;
var audioOut = null;
var autoSaveTriggered = false;
var userStopped = false;
var screenOrient = ORIENT_PORTRAIT;
var pendingOverlayFlush = null;
var cacheControl = null;
var heldHidKeys = /* @__PURE__ */ new Set();
var AUTO_SAVE_KEY = "tabphone-v8-auto-save";
var PERSIST_DATA_KEY = "tabphone-v9-persist-data";
var INSTANT_BOOT_KEY = "tabphone-v10-instant-boot";
var overlayFeatureOn = true;
if ($("autoSaveSnap")) {
  try {
    $("autoSaveSnap").checked = localStorage.getItem(AUTO_SAVE_KEY) === "1";
  } catch {
  }
  $("autoSaveSnap").onchange = () => {
    try {
      localStorage.setItem(AUTO_SAVE_KEY, $("autoSaveSnap").checked ? "1" : "0");
    } catch {
    }
  };
}
if ($("instantBoot")) {
  try {
    $("instantBoot").checked = localStorage.getItem(INSTANT_BOOT_KEY) === "1";
  } catch {
  }
  $("instantBoot").onchange = () => {
    try {
      localStorage.setItem(INSTANT_BOOT_KEY, $("instantBoot").checked ? "1" : "0");
    } catch {
    }
  };
}
if ($("persistData")) {
  const stored = (() => {
    try {
      return localStorage.getItem(PERSIST_DATA_KEY);
    } catch {
      return null;
    }
  })();
  $("persistData").checked = overlayFeatureOn && (stored === null ? true : stored === "1");
  if (!overlayFeatureOn) {
    $("persistData").disabled = true;
    if ($("resetOverlay")) $("resetOverlay").disabled = true;
    if ($("overlayStatus")) $("overlayStatus").textContent = "Disabled in this build";
  }
  $("persistData").onchange = () => {
    try {
      localStorage.setItem(PERSIST_DATA_KEY, $("persistData").checked ? "1" : "0");
    } catch {
    }
  };
}
function setPhoneOrientation(orient) {
  screenOrient = orient;
  const phone = $("phone");
  if (phone) {
    phone.classList.toggle("landscape-l", orient === ORIENT_LANDSCAPE_LEFT);
    phone.classList.toggle("landscape-r", orient === ORIENT_LANDSCAPE_RIGHT);
  }
  for (const b of document.querySelectorAll("#deviceControls button[data-orient]")) {
    b.setAttribute("aria-pressed", String(+b.dataset.orient === orient));
  }
}
var gamepadBridge = createGamepadBridge({
  send: () => send,
  onStatus: ({ label }) => {
    if ($("gamepadStatus")) $("gamepadStatus").textContent = label;
  }
});
var mediaBridge = createMediaBridge({
  send: () => send,
  onMicStatus: (s) => {
    if ($("micToggle")) {
      const on = mediaBridge.isMicActive();
      $("micToggle").setAttribute("aria-pressed", String(on));
      $("micToggle").textContent = on ? "Mic: On" : "Mic: Off";
    }
    if ($("mediaStatus")) $("mediaStatus").textContent = "Mic: " + s;
  },
  onCamStatus: (s) => {
    if ($("camToggle")) {
      const on = mediaBridge.isCameraActive();
      $("camToggle").setAttribute("aria-pressed", String(on));
      $("camToggle").textContent = on ? "Camera: On" : "Camera: Off";
    }
    if ($("mediaStatus")) $("mediaStatus").textContent = "Camera: " + s;
  }
});
function releaseHeldKeys() {
  if (!heldHidKeys.size) return;
  for (const hid of heldHidKeys) send?.({ page: HID_PAGE_KEYBOARD, key: hid, down: false });
  heldHidKeys.clear();
}
var audioEnabled = true;
if (audioEnabled && $("mute")) {
  $("mute").hidden = false;
  $("mute").onclick = () => {
    if (!audioOut) return;
    audioOut.muted = !audioOut.muted;
    $("mute").textContent = audioOut.muted ? "Muted" : "Sound";
    if (!audioOut.muted) audioOut.resume();
  };
}
var installer = ipaControls($, (request) => send?.({ ipa: request }));
function enabled(active) {
  controls.forEach((b) => b.disabled = !active);
  deviceButtons.forEach((b) => b.disabled = !active);
  if (!active) releaseHeldKeys();
  send = active ? orderedInput : null;
  installer.enable(active);
}
$("snapshot").onclick = () => {
  if (!control || pointer != null || multiTouch.activeCount() || installer.busy) return;
  const resume = canvas.dataset.checkpoint === "saved";
  enabled(false);
  canvas.dataset.checkpoint = resume ? "restoring" : "saving";
  status(resume ? "Restoring session\u2026" : "Saving session\u2026");
  control({ checkpoint: resume ? "resume" : "save" });
};
var canvas = $("screen");
var canvasTransferred = false;
var diagnostics = new Diagnostics();
var tail = "";
var redraw;
function resetLog() {
  delete canvas.dataset.checkpoint;
  $("snapshot").textContent = "Save & pause";
  diagnostics = new Diagnostics();
  tail = $("log").textContent = "";
  $("saveLog").disabled = true;
  for (const key of ["liveGlass", "gpuError", "frames", "power", "error", "vm"]) delete canvas.dataset[key];
}
var log = (s) => {
  diagnostics.append(s);
  tail = (tail + s).slice(-2e4);
  $("saveLog").disabled = false;
  redraw ??= requestAnimationFrame(() => {
    redraw = null;
    const box = $("log");
    box.textContent = tail;
    if (box.parentElement.open) box.scrollTop = box.scrollHeight;
  });
};
$("saveLog").onclick = () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([diagnostics.report()], { type: "text/plain" }));
  link.download = "tabphone-log.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3e4);
};
function fileStatus() {
  if (controller) return;
  const system = $("mode").value === "boot";
  const need = system ? names.slice(1) : names;
  const ok = files?.slice(system ? 1 : 0).every(Boolean);
  const missing = visitor && files ? need.filter((name) => !files[names.indexOf(name)]) : need;
  $("pickarea").querySelector("strong").textContent = system ? "Choose or drop the two Carryseed disks" : "Choose or drop the three Carryseed files";
  $("names").textContent = ok ? "Required files selected" : missing.length === 1 ? "Still needed \xB7 " + missing[0] : need.join(" \xB7 ");
  const issue = platformIssue(system);
  $("start").disabled = !ok || !!issue;
  status(issue || (ok ? "Ready" : visitor ? missing.length === 1 ? "Select " + missing[0] : "Waiting for both disks" : "Select " + need.join(", ")));
  refreshSavedSession(system, ok && !issue);
  refreshOverlayStatus();
}
async function refreshOverlayStatus() {
  if (!$("overlayStatus") || !overlayFeatureOn) return;
  const stamp = files?.[1] && files?.[2] ? {
    rootSize: files[1].size,
    rootMtime: files[1].lastModified || 0,
    dataSize: files[2].size,
    dataMtime: files[2].lastModified || 0
  } : null;
  const info = await inspectOpfsOverlay(stamp);
  if (!info || !info.pageCount) {
    $("overlayStatus").textContent = "No saved data yet";
    if ($("resetOverlay")) $("resetOverlay").disabled = true;
    return;
  }
  const mib = ((info.storedBytes || 0) / 1048576).toFixed(1);
  $("overlayStatus").textContent = stamp && !info.matchesStamp ? "Saved data belongs to different disks" : `Saved data: ${mib} MiB (${info.pageCount} pages)`;
  if ($("resetOverlay")) $("resetOverlay").disabled = !!controller;
}
if ($("resetOverlay")) $("resetOverlay").onclick = async () => {
  if (controller) return;
  $("resetOverlay").disabled = true;
  await clearOpfsOverlay();
  await refreshOverlayStatus();
  status("Saved persistent app data cleared");
};
async function refreshSavedSession(system, ready) {
  const box = $("savedSession");
  if (!box) return;
  if (controller || !system || false || false) {
    box.hidden = true;
    return;
  }
  const stamp = files?.[1] && files?.[2] ? {
    rootSize: files[1].size,
    rootMtime: files[1].lastModified || 0,
    dataSize: files[2].size,
    dataMtime: files[2].lastModified || 0
  } : null;
  const info = await inspectOpfsCheckpoint(stamp);
  if (controller || $("mode").value !== "boot") {
    box.hidden = true;
    return;
  }
  if (!info) {
    box.hidden = true;
    $("resumeSaved").disabled = true;
    $("clearSaved").disabled = true;
    $("savedInfo").textContent = "";
    return;
  }
  box.hidden = false;
  $("clearSaved").disabled = false;
  const canResume = !!(ready && stamp && info.matchesStamp);
  $("resumeSaved").disabled = !canResume;
  const mib = Math.max(1, Math.round((info.totalBytes || 0) / 1048576));
  const detail = info.incremental ? " \xB7 incremental" : "";
  $("savedInfo").textContent = stamp && !info.matchesStamp ? "Saved session belongs to different disk images" : `Saved session ready (${mib} MiB LZ4${detail} in local browser storage)`;
  if (canResume && !userStopped && $("instantBoot")?.checked && !controller) {
    void startSession({ resumeSaved: true });
  }
}
if ($("clearSaved")) $("clearSaved").onclick = async () => {
  if (controller) return;
  $("clearSaved").disabled = $("resumeSaved").disabled = true;
  await clearOpfsCheckpoint();
  fileStatus();
  status("Saved browser session cleared");
};
if ($("resumeSaved")) $("resumeSaved").onclick = () => startSession({ resumeSaved: true });
function pick(list) {
  if (controller) return;
  userStopped = false;
  const partial = visitor && files && !files.slice(1).every(Boolean);
  const chosen = [...list];
  files = names.map((name, i) => {
    if (visitor && !i) return;
    const disk = chosen.find((f) => f.name === name);
    if (disk) return !visitor || disk.size > 0 ? disk : void 0;
    if (partial) return files[i];
  });
  fileStatus();
}
$("files").onchange = (e) => pick(e.target.files);
$("pickarea").onclick = () => $("files").click();
document.ondragover = (e) => e.preventDefault();
document.ondrop = (e) => {
  e.preventDefault();
  const dropped = [...e.dataTransfer?.files || []];
  if (!dropped.length) return;
  if (!controller) {
    pick(dropped);
    return;
  }
  if (!send) return;
  const f = dropped[0];
  const cls = classifyDroppedFile(f);
  if (cls.kind === "ipa") {
    send({ ipa: { file: f } });
  } else if (cls.kind === "photo" || cls.kind === "document") {
    if ($("bridgeStatus")) $("bridgeStatus").textContent = "Importing " + cls.safeName + "\u2026";
    send({ importFile: { file: f, safeName: cls.safeName, kind: cls.kind } });
  } else if ($("bridgeStatus")) {
    $("bridgeStatus").textContent = cls.reason;
  }
};
$("stop").onclick = async () => {
  if (!controller) return;
  userStopped = true;
  if (control && overlayFeatureOn && $("persistData")?.checked) {
    $("stop").disabled = true;
    status("Flushing saved data\u2026");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingOverlayFlush = null;
        resolve();
      }, 4e3);
      pendingOverlayFlush = () => {
        clearTimeout(timer);
        pendingOverlayFlush = null;
        resolve();
      };
      try {
        control({ flushOverlay: true });
      } catch {
        clearTimeout(timer);
        pendingOverlayFlush = null;
        resolve();
      }
    });
  }
  controller?.abort();
};
$("swipe").onclick = (e) => send?.(true ? { swipe: true, at: eventTime(e) } : { swipe: true });
for (const b of controls) if (b.dataset.key) b.onclick = () => send?.({ key: +b.dataset.key });
for (const b of deviceButtons) {
  if (b.dataset.orient) b.onclick = () => {
    const orient = +b.dataset.orient;
    setPhoneOrientation(orient);
    send?.({ sensor: { id: 5, x: orient, y: 0, z: 0 } });
  };
}
if ($("gpsPreset")) $("gpsPreset").onchange = (e) => {
  if (!e.target.value) return;
  const [lat, lon] = e.target.value.split(",");
  if ($("gpsLat")) $("gpsLat").value = lat;
  if ($("gpsLon")) $("gpsLon").value = lon;
  const name = e.target.selectedOptions?.[0]?.textContent || "";
  const v = validateLocation(lat, lon);
  if (v && send) {
    if ($("gpsStatus")) $("gpsStatus").textContent = "Setting " + name + "\u2026";
    send({ location: { ...v, name } });
  }
};
if ($("gpsApply")) $("gpsApply").onclick = () => {
  const v = validateLocation($("gpsLat")?.value, $("gpsLon")?.value);
  if (!v) {
    if ($("gpsStatus")) $("gpsStatus").textContent = "Enter valid lat (-90..90) and lon (-180..180)";
    return;
  }
  if ($("gpsStatus")) $("gpsStatus").textContent = "Setting location\u2026";
  send?.({ location: { ...v, name: $("gpsPreset")?.selectedOptions?.[0]?.textContent || "" } });
};
if ($("clipSend")) $("clipSend").onclick = () => {
  const text = $("clipInput")?.value;
  if (!text || !send) return;
  if (!hasNonAscii(text)) {
    const batch = textToHidBatch(text);
    if (batch.length) send({ batch });
  }
  send({ clipboard: text });
  if ($("bridgeStatus")) $("bridgeStatus").textContent = "Sending text to guest\u2026";
};
if ($("clipRead")) $("clipRead").onclick = () => {
  if (!send) return;
  if ($("bridgeStatus")) $("bridgeStatus").textContent = "Reading guest clipboard\u2026";
  send({ readClipboard: true });
};
var clipAutoTimer = 0;
var lastSyncedHostClip = "";
function stopClipAuto() {
  if (clipAutoTimer) {
    clearInterval(clipAutoTimer);
    clipAutoTimer = 0;
  }
}
function pollHostClipboard() {
  if (!$("clipAuto")?.checked || !send || document.hidden) return;
  if (navigator.clipboard?.readText) {
    navigator.clipboard.readText().then((txt) => {
      if (txt && txt !== lastSyncedHostClip && txt.length <= 65536) {
        lastSyncedHostClip = txt;
        if ($("clipInput")) $("clipInput").value = txt;
        send?.({ clipboard: txt });
      }
    }).catch(() => {
    });
  }
}
if ($("clipAuto")) $("clipAuto").onchange = () => {
  stopClipAuto();
  if ($("clipAuto").checked && send) {
    pollHostClipboard();
    clipAutoTimer = setInterval(pollHostClipboard, 4e3);
  }
};
window.addEventListener("focus", () => {
  if ($("clipAuto")?.checked && send) pollHostClipboard();
});
if ($("perfHud")) $("perfHud").ontoggle = () => {
  if (send) send({ hud: $("perfHud").open });
};
if ($("importBtn") && $("importFile")) {
  $("importBtn").onclick = () => $("importFile").click();
  $("importFile").onchange = (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || !send) return;
    const cls = classifyDroppedFile(f);
    if (cls.kind === "photo" || cls.kind === "document") {
      if ($("bridgeStatus")) $("bridgeStatus").textContent = "Importing " + cls.safeName + "\u2026";
      send({ importFile: { file: f, safeName: cls.safeName, kind: cls.kind } });
    } else if ($("bridgeStatus")) {
      $("bridgeStatus").textContent = cls.reason;
    }
  };
}
if ($("micToggle")) $("micToggle").onclick = () => void mediaBridge.toggleMic();
if ($("camToggle")) $("camToggle").onclick = () => void mediaBridge.toggleCamera();
if ($("zoomIn")) $("zoomIn").onclick = () => send?.({ batch: pinchGestureBatch({ cx: 0.5, cy: 0.5, zoomIn: 1 }) });
if ($("zoomOut")) $("zoomOut").onclick = () => send?.({ batch: pinchGestureBatch({ cx: 0.5, cy: 0.5, zoomIn: -1 }) });
if ($("compassHeading")) $("compassHeading").oninput = (e) => {
  const deg = +e.target.value;
  if ($("compassValue")) $("compassValue").textContent = deg + "\xB0";
  send?.({ sensor: { id: 6, x: deg, y: 5, z: 0 } });
};
function coalesceInput(post) {
  const ms = true ? Number(8) : 8;
  const interval = Number.isFinite(ms) && ms >= 0 ? ms : 8;
  const reversal = Number(true) === 1;
  const phaseSteer = Number(false) === 1;
  const hz = typeof LAB_REFRESH_HZ !== "undefined" ? Number(LAB_REFRESH_HZ) : true ? Number(60) : 60;
  const period = 1e3 / (Number.isFinite(hz) && hz > 0 ? hz : 60);
  const contacts = /* @__PURE__ */ new Map(), pending = /* @__PURE__ */ new Map();
  let timer, due, seq = 0, lastBeatMs = -Infinity;
  const emit = (ev) => post({ ...ev, inputSeq: ++seq });
  function clear() {
    if (timer !== void 0) clearTimeout(timer);
    timer = void 0;
    pending.clear();
  }
  function flush() {
    if (pending.size) {
      const now = performance.now();
      for (const [contact, ev] of pending) {
        contact.sent = now;
        emit(ev);
      }
    }
    clear();
  }
  function push(ev) {
    const { phase, finger = -1, x, y } = ev;
    if (phase === 1 && !window.labTimeline && (interval || phaseSteer)) {
      const contact = contacts.get(finger);
      if (contact) {
        const dx = x - contact.x, dy = y - contact.y;
        const turn = reversal && (dx * contact.dx < 0 || dy * contact.dy < 0);
        contact.x = x;
        contact.y = y;
        if (dx) contact.dx = dx;
        if (dy) contact.dy = dy;
        const now = performance.now(), next = contact.sent + interval;
        if (!turn) pending.delete(contact);
        let target = Math.max(now, next);
        if (phaseSteer && !turn && now - lastBeatMs >= 0 && now - lastBeatMs <= period * 60) {
          const place = (target - lastBeatMs) % period;
          if (place >= period * 0.1 && place < period * 0.6) target = target - place + period * 0.6;
        }
        if (!turn && target > now) {
          pending.set(contact, ev);
          if (timer === void 0 || target < due) {
            if (timer !== void 0) clearTimeout(timer);
            due = target;
            timer = setTimeout(flush, target - now);
          }
          return;
        }
        flush();
        contact.sent = now;
        emit(ev);
        return;
      }
    }
    if (pending.size) flush();
    if (phase === 0) contacts.set(finger, { x, y, dx: 0, dy: 0, sent: -Infinity });
    else if (phase >= 2) contacts.delete(finger);
    emit(ev);
  }
  push.flush = flush;
  push.noteBeat = (tsMs = performance.now()) => {
    if (Number.isFinite(tsMs)) lastBeatMs = tsMs;
  };
  push.reset = () => {
    clear();
    contacts.clear();
    lastBeatMs = -Infinity;
  };
  return push;
}
var orderedInput = coalesceInput((ev) => control?.(ev));
function flushPage() {
  orderedInput.flush();
  cacheControl?.({ flushOpfs: true });
}
window.addEventListener("pagehide", flushPage);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushPage();
});
var multiTouch = createMultiTouchBridge({
  getFrameRect: () => $("phone")?.getBoundingClientRect() || canvas.getBoundingClientRect(),
  getOrientation: () => screenOrient,
  send: () => send,
  stamp: true ? eventTime : null,
  coalesceMs: 0
  // Physical contacts share the same coalescer and sequence.
});
function bindPointer(el) {
  let lastWheelPinch = 0;
  ["pointerdown", "pointermove", "pointerup", "pointercancel"].forEach((name, phase) => {
    el.addEventListener(name, (e) => {
      if (!send || e.pointerType === "touch") return;
      if (!phase) {
        el.focus?.({ preventScroll: true });
        if (pointer == null) {
          pointer = e.pointerId;
          el.setPointerCapture(pointer);
        }
      }
      if (e.pointerId !== pointer) return;
      const r = ($("phone") || el).getBoundingClientRect();
      const pt = mapScreenPoint((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, screenOrient);
      send({ phase, ...true ? { at: eventTime(e) } : {}, x: pt.x, y: pt.y });
      if (phase >= 2) pointer = null;
    });
  });
  el.addEventListener("touchstart", (e) => {
    if (!send) return;
    e.preventDefault();
    el.focus?.({ preventScroll: true });
    multiTouch.onTouchStart(e);
  }, { passive: false });
  el.addEventListener("touchmove", (e) => {
    if (!send) return;
    e.preventDefault();
    multiTouch.onTouchMove(e);
  }, { passive: false });
  el.addEventListener("touchend", (e) => {
    if (!send) return;
    e.preventDefault();
    multiTouch.onTouchEnd(e);
  }, { passive: false });
  el.addEventListener("touchcancel", (e) => {
    if (!send) return;
    e.preventDefault();
    multiTouch.onTouchCancel(e);
  }, { passive: false });
  el.addEventListener("wheel", (e) => {
    if (!send) return;
    e.preventDefault();
    const r = ($("phone") || el).getBoundingClientRect();
    const pt = mapScreenPoint((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, screenOrient);
    if (e.ctrlKey || e.altKey) {
      const now = performance.now();
      if (now - lastWheelPinch < 280) return;
      lastWheelPinch = now;
      const zoomIn = e.deltaY < 0 ? 1 : -1;
      const rotateRad = e.shiftKey ? e.deltaY < 0 ? 0.35 : -0.35 : 0;
      send({ batch: pinchGestureBatch({ cx: pt.x, cy: pt.y, zoomIn, rotateRad }) });
    } else {
      const scale = e.deltaMode === 1 ? 16 : 1;
      const rot = rotateWheelDelta(-(e.deltaX * scale) / 30, -(e.deltaY * scale) / 30, screenOrient);
      send({ wheel: rot });
    }
  }, { passive: false });
  el.addEventListener("keydown", (e) => {
    if (!send) return;
    if (e.key === "Escape") {
      releaseHeldKeys();
      el.blur();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.code === "KeyV") return;
    const hid = codeToHid(e.code);
    if (!hid) return;
    e.preventDefault();
    if (e.repeat && heldHidKeys.has(hid)) return;
    heldHidKeys.add(hid);
    send({ page: HID_PAGE_KEYBOARD, key: hid, down: true });
  });
  el.addEventListener("keyup", (e) => {
    if (!send) return;
    const hid = codeToHid(e.code);
    if (!hid || !heldHidKeys.has(hid)) return;
    e.preventDefault();
    heldHidKeys.delete(hid);
    send({ page: HID_PAGE_KEYBOARD, key: hid, down: false });
  });
  el.addEventListener("paste", (e) => {
    if (!send) return;
    const text = e.clipboardData?.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    if (hasNonAscii(text)) {
      send({ clipboard: text });
      if ($("bridgeStatus")) $("bridgeStatus").textContent = "Synced Unicode clipboard to guest";
    }
    const batch = textToHidBatch(text);
    if (batch.length) send({ batch });
  });
  el.addEventListener("blur", releaseHeldKeys);
}
bindPointer(canvas);
function showTable(results) {
  if (visitor) return;
  const labels = { shell: "Linux shell", first: "First iOS df", df: "Warm df", vm: "Warm vm_stat", foundation: "Foundation + timers", metal: "Guest Metal test" };
  $("rows").replaceChildren();
  $("metrics").replaceChildren();
  for (const [key, label] of Object.entries(labels)) {
    const metric = document.createElement("div");
    metric.className = "metric";
    const u = results.unkernel?.[key], v = results.vetro?.[key];
    const relative = u && v ? (u < v ? "unkernel " : "Vetro ") + (Math.max(u, v) / Math.min(u, v)).toFixed(2) + "\xD7" : "";
    metric.innerHTML = '<div class="row"><b>' + label + '</b><small class="end">' + relative + "</small></div>";
    $("metrics").append(metric);
    const row = $("rows").insertRow();
    row.insertCell().textContent = label;
    for (const name of ["unkernel", "vetro"]) {
      const value = results[name]?.[key];
      const track = document.createElement("div");
      track.className = "track";
      const bar = track.appendChild(document.createElement("div"));
      bar.style.width = (u && v ? 100 * value / Math.max(u, v) : 0) + "%";
      metric.append(track);
      row.insertCell().textContent = value === void 0 ? "\u2014" : value.toFixed(1) + " ms";
    }
  }
}
$("mode").onchange = () => {
  const compare = $("mode").value === "compare";
  $("publicAccess").hidden = compare;
  $("installer").hidden = compare;
  if ($("deviceControls")) $("deviceControls").hidden = compare;
  if ($("perfHud")) $("perfHud").hidden = compare;
  document.body.classList.toggle("compare", compare);
  $("bench").hidden = !compare;
  if (!controller) {
    $("empty").textContent = "Display off";
    fileStatus();
  }
  if (compare && !$("rows").children.length) showTable({});
  $("hint").textContent = compare ? "Both guests run the same iOS tools and Metal test. Keep this tab in the foreground." : false ? "One guest second takes eight real seconds. Allow several minutes for startup. When the wallpaper appears, click Swipe up once and wait." : true ? "Allow several minutes for startup. When the date and flashlight appear, click Swipe up once. The wallpaper may take longer to load." : "The display may sleep during startup. Press Power and swipe up on the Lock Screen.";
};
$("mode").onchange();
$("guest").onchange = () => {
  showTable({});
  resetLog();
  $("probe").textContent = $("time").textContent = "";
  $("mode").onchange();
};
$("start").onclick = () => startSession({ resumeSaved: false });
async function startSession({ resumeSaved = false } = {}) {
  if (controller) return;
  const system = $("mode").value === "boot";
  const publicData = system && $("publicData").checked;
  $("publicData").disabled = true;
  let replies = 0;
  if (publicData) $("networkStatus").textContent = true ? "Internet enabled. Waiting for guest traffic." : "Public data enabled for moschee.io in this session. Sign-in is unavailable.";
  const results = {}, start = performance.now();
  const clock = setInterval(() => $("time").textContent = ((performance.now() - start) / 1e3).toFixed(1) + " s", 200);
  $("mode").onchange();
  controller = new AbortController();
  installer.reset();
  if ($("savedSession")) $("savedSession").hidden = true;
  $("start").disabled = $("mode").disabled = $("guest").disabled = $("pickarea").disabled = true;
  $("stop").disabled = false;
  resetLog();
  $("probe").textContent = "";
  const alternate = $("guest").value !== defaultGuest;
  log("Guest kernel \xB7 " + $("guest").selectedOptions[0].textContent + (resumeSaved ? " (resuming saved browser session)" : "") + "\n");
  $("empty").hidden = false;
  $("empty").textContent = resumeSaved ? "Restoring saved session\u2026" : system ? "Starting unkernel\u2026" : "Running without display";
  canvas.style.visibility = "hidden";
  let reference, afterBoot = false, frames = 0;
  showTable(results);
  try {
    const enforceFullVm = window.LAB_ENFORCE_FULL_VM === "1" || window.LAB_ADAPTIVE_HOST === "0";
    const frameTrace = system && window.LAB_FRAME_TRACE === "1" ? createFrameTrace() : null;
    const traceFrame = frameTrace && frameWriter(frameTrace);
    if (frameTrace) window.__tabphoneFrameTrace = () => frameSnapshot(frameTrace);
    else delete window.__tabphoneFrameTrace;
    const useOffscreen = !!(system && true && true && !window.labTimeline && typeof canvas.transferControlToOffscreen === "function");
    if (system) {
      if (useOffscreen) {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter || adapter.info?.isFallbackAdapter) throw Error("The system display needs hardware WebGPU");
        canvas.dataset.backend = "webgpu";
      } else {
        display ??= new Display(canvas, (name) => {
          canvas.dataset.backend = name;
        }, false);
        await display.ready;
        if (!display.ctx) throw Error("The system display needs hardware WebGPU");
      }
    }
    const createOffscreen = useOffscreen ? (worker) => {
      if (canvasTransferred) {
        const fresh = document.createElement("canvas");
        fresh.id = "screen";
        fresh.tabIndex = 0;
        fresh.setAttribute("aria-label", "iOS screen (click to type, Escape to release keyboard)");
        fresh.className = canvas.className;
        fresh.style.visibility = canvas.style.visibility;
        for (const [k, v] of Object.entries(canvas.dataset)) fresh.dataset[k] = v;
        canvas.replaceWith(fresh);
        canvas = fresh;
        bindPointer(canvas);
      }
      const phoneW = false ? 780 : 1170, phoneH = false ? 1688 : 2532;
      const computeSize = () => {
        const r = canvas.getBoundingClientRect();
        if (!r.width || !r.height) return { width: phoneW, height: phoneH };
        const scale = devicePixelRatio * Math.min(r.width / phoneW, r.height / phoneH);
        return { width: Math.max(1, Math.round(phoneW * scale)), height: Math.max(1, Math.round(phoneH * scale)) };
      };
      const init = computeSize();
      canvas.width = init.width;
      canvas.height = init.height;
      const offscreen = canvas.transferControlToOffscreen();
      canvasTransferred = true;
      const ro = new ResizeObserver(() => {
        const sz = computeSize();
        worker.postMessage({ type: "resize", width: sz.width, height: sz.height });
      });
      return { offscreen, observe: () => ro.observe(canvas), cleanup: () => ro.disconnect() };
    } : void 0;
    if (system && audioEnabled) {
      audioOut = createAudioOut({ log: (s) => log("\n" + s + "\n") });
      if ($("mute")) $("mute").textContent = "Sound";
    }
    for (const backend of system ? ["unkernel"] : ["unkernel", "vetro"]) {
      status(resumeSaved ? "Restoring saved session\u2026" : "Starting " + backend);
      if (resumeSaved) canvas.dataset.checkpoint = "restoring";
      const persistData = !!(overlayFeatureOn && $("persistData")?.checked);
      if ($("persistData")) $("persistData").disabled = true;
      if ($("resetOverlay")) $("resetOverlay").disabled = true;
      const run = await runGuest(files, {
        backend,
        system,
        alternate,
        publicData,
        rounds: system ? 1 : 6,
        createOffscreen,
        resumeSaved,
        persistData,
        benchTimeline: !!window.labTimeline,
        enforceFullVm,
        frameTrace,
        directPresentFast: window.LAB_DIRECT_PRESENT_FAST,
        instantReenter: window.LAB_INSTANT_REENTER,
        metalTiming: window.LAB_METAL_TIMING,
        batchFences: window.LAB_METAL_BATCH_FENCES,
        fastShadow: window.LAB_METAL_FAST_SHADOW,
        tfBeforeInstall: window.LAB_TF_BEFORE_INSTALL,
        opfsJitProfile: window.LAB_OPFS_JIT_PROFILE,
        overdrawCull: window.LAB_METAL_OVERDRAW_CULL,
        seedMigrate: window.LAB_JIT_SEED_MIGRATE
      }, (d, input) => {
        const { type, value } = d;
        if (type === "start" && system) cacheControl = input;
        if (type === "vm") {
          canvas.dataset.vm = JSON.stringify(value);
          return;
        }
        if (type === "overlay-flushed") {
          if (pendingOverlayFlush) pendingOverlayFlush();
          return;
        }
        if (type === "overlay") {
          if ($("overlayStatus")) $("overlayStatus").textContent = `Saved data: ${((value.storedBytes || 0) / 1048576).toFixed(1)} MiB (${value.pages} pages)`;
          return;
        }
        if (type === "bridge") {
          if (value.kind === "gps" && $("gpsStatus")) $("gpsStatus").textContent = (value.ok ? "GPS: " : "") + value.detail;
          else if (value.kind === "clipboard-read") {
            if (value.ok && value.text && $("clipInput")) $("clipInput").value = value.text;
            if (value.ok && value.text) void navigator.clipboard?.writeText?.(value.text).catch(() => {
            });
            if ($("bridgeStatus")) $("bridgeStatus").textContent = value.detail;
          } else if ($("bridgeStatus")) $("bridgeStatus").textContent = value.detail;
          return;
        }
        if (type === "hud") {
          if ($("hudFps")) $("hudFps").textContent = `${value.fps} fps (${value.frames} frames)`;
          if ($("hudGpu")) $("hudGpu").textContent = `${value.avgFrameMs} ms / ${value.avgUploadMs} ms`;
          if ($("hudJit")) $("hudJit").textContent = `${value.jitCompiled} (${value.jitLive} live)`;
          if ($("hudJitCache")) $("hudJitCache").textContent = `${value.jitCompileMs} ms \xB7 ${value.jitPrewarmed} cached`;
          if ($("hudDirect")) $("hudDirect").textContent = `${value.directZeroCopyPct}% (${value.directReadMiB} MiB)`;
          if ($("hudOverlay")) $("hudOverlay").textContent = `${value.overlayMiB} MiB \xB7 ${value.overlayDeduped} dedup`;
          if ($("hudCaches")) $("hudCaches").textContent = `${value.shaderHits}/${value.shaderReq} \xB7 ${value.pipeHits}/${value.pipeReq}`;
          if ($("hudHealth")) $("hudHealth").textContent = value.deviceLost ? `Lost (${value.deviceLost})` : `${value.maxStorageBufs} sbuf \xB7 ${value.gpuFeatures} feat`;
          if ($("hudZram")) $("hudZram").textContent = `${value.zramActive ? "zram 1.5G" : "no zram"} \xB7 ${value.bootBlobPreloaded || 0} blks`;
          return;
        }
        if (type === "audio-state") {
          audioOut?.onState(d.state, d.event);
          return;
        }
        if (type === "audio-chunk") {
          audioOut?.onChunk({ frames: d.frames, format: d.format, data: d.data });
          return;
        }
        if (type === "network") {
          if (true) {
            const { state, tcp, udp, received, failed } = value;
            $("networkStatus").textContent = `Relay ${state} \xB7 ${tcp} TCP \xB7 ${udp} UDP \xB7 ${Math.ceil(received / 1024)} KiB received \xB7 ${failed} failed`;
            return;
          }
          const ok = value >= 200 && value < 300;
          if (ok) replies++;
          const result = value ? "HTTP " + value : "Request failed. Check connectivity and cross-origin access.";
          $("networkStatus").textContent = "moschee.io \xB7 " + replies + " successful " + (replies === 1 ? "request" : "requests") + " \xB7 " + result;
          log("\n[Network] moschee.io public API \xB7 " + result + "\n");
          return;
        }
        if (type === "ipa") {
          installer.update(value);
          return;
        }
        if (type === "retry") {
          cacheControl = null;
          reference = void 0;
          afterBoot = false;
          $("probe").textContent = "";
          delete canvas.dataset.liveGlass;
          status("Retrying startup");
          $("empty").textContent = "Starting a fresh session\u2026";
          $("hint").textContent = "The display service stalled. Retrying once with the same local disks.";
          log("\n[Startup] Retrying once before the guest display connected.\n");
        }
        if (type === "sample") {
          log("\n" + backend + " \xB7 " + value.label + " \xB7 " + value.ms.toFixed(1) + " ms\n");
          if (value.label === "foundation") {
            const { startupMs, dispatchWaitMs, timerMs } = value.detail;
            log("First dispatch " + startupMs.toFixed(1) + " ms \xB7 delayed callback +" + dispatchWaitMs.toFixed(1) + " ms \xB7 timer report +" + timerMs.toFixed(1) + " ms\n");
          }
          if (value.label === "metal") {
            const pixels = value.detail.readbacks.join();
            if (reference && pixels !== reference) throw Error("Pixel mismatch between backends");
            $("probe").textContent = reference ? "18 matching glass readbacks on both engines" : "18 QuartzCore glass checks passed on " + backend;
            reference = pixels;
          }
        }
        if (type === "tty") log(value);
        if (type === "stats") log("\n[VM] " + value.time + "s \xB7 " + value.cores + " CPUs \xB7 JIT " + value.compiled + " compiled, " + value.live + " live, " + value.failed + " failed \xB7 " + value.read + " MiB read \xB7 " + value.dirty + " MiB overlay\n[Panel] " + value.sent + "/" + value.posted + " input packets sent \xB7 " + value.relay + " Metal packets \xB7 " + value.updates + " presents\n");
        if (type === "boot") {
          status("Starting iOS");
          afterBoot = true;
          $("empty").textContent = "Starting iOS\u2026";
        }
        if (type === "panel" || type === "refused") {
          if ($("hint").textContent.startsWith("The display service stalled."))
            $("hint").textContent = "Connected after a fresh start. Swipe up once when the date and flashlight appear.";
          const resumed = canvas.dataset.checkpoint === "restoring";
          control = input;
          enabled(true);
          if ($("perfHud")?.open) control({ hud: true });
          $("snapshot").textContent = "Save & pause";
          canvas.dataset.checkpoint = "running";
          status(resumed ? "Session resumed" : "Panel connected");
          if (type === "refused") {
            log("\n[Snapshot] " + value + "\n");
            status("Save failed \xB7 " + value.slice(0, 100));
          }
        }
        if (type === "saved") {
          canvas.dataset.checkpoint = "saved";
          const persisted = typeof value === "object" && !!value.persisted;
          canvas.dataset.opfsPersisted = persisted ? "1" : "0";
          $("snapshot").textContent = "Resume";
          $("snapshot").disabled = false;
          status(persisted ? `Paused \xB7 saved in browser (${Math.max(1, Math.round((value.opfsBytes || 0) / 1048576))} MiB)` : "Paused \xB7 saved in this tab only");
        }
        if (type === "gpu") {
          log("[GPU] " + value + "\n");
          if (/Rejected Metal buffer|Rejected GPU call|pipeline rejected|Metal link failed/i.test(value)) {
            canvas.dataset.gpuError = value;
          }
          if (afterBoot && value.startsWith("QuartzCore glass executed:")) {
            $("probe").textContent = value;
            canvas.dataset.liveGlass = value;
            if (!autoSaveTriggered && !resumeSaved && $("autoSaveSnap")?.checked && value.includes("glass_foreground_sdf")) {
              autoSaveTriggered = true;
              setTimeout(() => {
                if (control && canvas.dataset.checkpoint === "running" && pointer == null && !installer.busy) {
                  $("snapshot").click();
                }
              }, 6e3);
            }
          }
        }
        if (type === "power") {
          canvas.dataset.power = value ? "on" : "off";
          if (canvas.dataset.checkpoint === "running")
            status(value ? "Display awake" : "Display asleep \xB7 press Power");
        }
        if (type === "frame") {
          orderedInput.noteBeat(performance.now());
          traceFrame?.("frame.receive", d.surface, d.swap, +!!d.directGpu);
          if (!displayVisible) {
            displayVisible = true;
            $("empty").hidden = true;
            canvas.style.visibility = "visible";
          }
          if (!d.directGpu) display.show(d);
          canvas.dataset.frames = ++frames;
          if (canvas.dataset.checkpoint === "running" && canvas.dataset.power !== "off")
            status("Live display \xB7 " + d.w + " \xD7 " + d.h);
        }
      }, controller.signal);
      results[backend] = summary(run);
      showTable(results);
    }
    status("Comparison complete");
    $("hint").textContent = "Both guests completed the same workloads. Times include command startup and console delivery.";
  } catch (e) {
    status(controller.signal.aborted ? "Stopped" : "Run failed");
    if (!controller.signal.aborted) {
      canvas.dataset.error = e.message;
      log("\n" + e.message + "\n");
      $("hint").textContent = e.message.split("\n")[0].slice(0, 200) + " \xB7 Save the local log for details.";
      console.error(e.message);
    }
  } finally {
    clearInterval(clock);
    stopClipAuto();
    if (audioOut) {
      void audioOut.close();
      audioOut = null;
    }
    mediaBridge.stopMic();
    mediaBridge.stopCamera();
    multiTouch.reset();
    orderedInput.reset();
    gamepadBridge.releaseAll();
    setPhoneOrientation(ORIENT_PORTRAIT);
    installer.reset();
    autoSaveTriggered = false;
    releaseHeldKeys();
    controls.forEach((b) => b.disabled = true);
    deviceButtons.forEach((b) => b.disabled = true);
    if ($("persistData") && overlayFeatureOn) $("persistData").disabled = false;
    send = control = cacheControl = controller = pointer = null;
    $("stop").disabled = true;
    $("publicData").disabled = false;
    $("networkStatus").textContent = networkHint;
    $("start").disabled = $("mode").disabled = $("guest").disabled = $("pickarea").disabled = false;
    if (system) {
      displayVisible = false;
      canvas.style.visibility = "hidden";
      $("empty").textContent = "Display off";
      $("empty").hidden = false;
    }
    refreshSavedSession(system, !!files?.slice(system ? 1 : 0).every(Boolean) && !platformIssue(system));
    refreshOverlayStatus();
  }
}
