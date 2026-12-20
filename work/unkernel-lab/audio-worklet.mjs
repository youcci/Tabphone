// SPDX-License-Identifier: MIT
// Standalone 'self'-hosted AudioWorkletProcessor for Tabphone v5 portable
// Web Audio output (matches unkernel vendor/js/web/audio.ts KwPcm protocol
// without requiring blob: URLs under strict CSP).

const TARGET = 0.06;
const MAX = 0.3;

class KwPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = [];
    this.off = 0;
    this.sec = 0;
    this.avg = TARGET;
    this.playing = false;
    this.ending = false;
    this.underruns = 0;
    this.dropped = 0;
    this.report = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.t === 'pcm') {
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
      } else if (m.t === 'start') {
        this.ending = false;
      } else if (m.t === 'end') {
        this.ending = true;
      }
    };
  }
  process(_inputs, outputs) {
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
        const nx = f + 1 < c.frames ? c : this.q[1];
        const g = f + 1 < c.frames ? f + 1 : 0;
        const l0 = c.d[f * c.ch], r0 = c.d[f * c.ch + c.ch - 1];
        const l1 = nx ? nx.d[g * nx.ch] : l0, r1 = nx ? nx.d[g * nx.ch + nx.ch - 1] : r0;
        L[i] = l0 + (l1 - l0) * t;
        R[i] = r0 + (r1 - r0) * t;
        const step = (c.rate / sampleRate) * steer;
        this.off += step;
        this.sec = Math.max(0, this.sec - step / c.rate);
        while (this.q.length && this.off >= this.q[0].frames) {
          this.off -= this.q[0].frames;
          this.q.shift();
        }
      }
    }
    for (; i < n; i++) L[i] = R[i] = 0;
    if ((this.report += n) >= sampleRate / 10) {
      this.report = 0;
      this.port.postMessage({ sec: this.sec, underruns: this.underruns, dropped: this.dropped });
    }
    return true;
  }
}

registerProcessor('kw-pcm', KwPcm);
