// Low-latency phone mic, both ends. Loaded with audioWorklet.addModule() only where AudioWorklet exists.
// Packet = 4-byte header (Uint16 seq, Uint16 sampleRate/10) + mono Int16 samples (10 ms).

// phone: mic -> 10 ms Int16 packets -> main thread (sends them over an unordered, no-retransmit DataChannel)
class MicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = Math.round(sampleRate / 100); this.seq = 0; this.fill = 0; this.pkt = null;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      if (!this.pkt) { this.pkt = new Int16Array(2 + this.n); this.fill = 0; }
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.pkt[2 + this.fill++] = s < 0 ? s * 32768 : s * 32767;
      if (this.fill === this.n) {
        const h = new Uint16Array(this.pkt.buffer, 0, 2);
        h[0] = this.seq; h[1] = Math.round(sampleRate / 10); this.seq = (this.seq + 1) & 0xffff;
        this.port.postMessage(this.pkt.buffer, [this.pkt.buffer]); this.pkt = null;
      }
    }
    return true;
  }
}

// TV: jitter buffer + player. Keeps ~20-50 ms queued (grows after a dropout, shrinks back when steady),
// never more than 60 ms (drops the oldest), plays silence with a short fade on underrun,
// and nudges the playback rate by up to 0.5% so phone/TV clock drift never builds up delay.
const CAP = 16384, MASK = CAP - 1;
class MicPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(CAP); this.w = 0; this.r = 0; this.rate = sampleRate;
    this.playing = false; this.g = 0; this.last = 0; this.avg = 0;
    this.minT = 0.02; this.target = 0.025; this.maxT = 0.06; this.calm = 0;
    this.under = 0; this.dropped = 0; this.blocks = 0; this.lastSeq = -1;
    this.port.onmessage = (e) => this.push(e.data);
  }
  push(ab) {
    const h = new Uint16Array(ab, 0, 2), d = new Int16Array(ab, 4);
    // unordered channel: a packet that arrives after a newer one is too late to play (a big jump back = phone restarted)
    if (this.lastSeq >= 0 && ((this.lastSeq - h[0]) & 0xffff) < 50) return;
    this.lastSeq = h[0]; this.rate = h[1] * 10 || sampleRate;
    for (let i = 0; i < d.length; i++) this.buf[(this.w + i) & MASK] = d[i] / 32768;
    this.w += d.length;
    const max = this.maxT * this.rate;
    if (this.w - this.r > max) { this.r = this.w - this.target * this.rate; this.dropped++; } // too far behind: skip ahead
  }
  process(inputs, outputs) {
    const out = outputs[0][0], rate = this.rate, tgt = this.target * rate;
    let avail = this.w - this.r;
    if (!this.playing && avail >= tgt) { this.playing = true; this.avg = avail; }
    this.avg += (avail - this.avg) * 0.02;
    const k = Math.max(-1, Math.min(1, (this.avg - tgt) / tgt));
    const step = rate / sampleRate * (1 + 0.005 * k);
    for (let i = 0; i < out.length; i++) {
      if (this.playing && this.w - this.r >= 2) {
        const j = Math.floor(this.r), f = this.r - j;
        this.last = this.buf[j & MASK] * (1 - f) + this.buf[(j + 1) & MASK] * f;
        this.r += step;
        if (this.g < 1) this.g = Math.min(1, this.g + 1 / 64);
      } else {
        if (this.playing) { // ran dry: fade out, wait for a bigger cushion before playing again
          this.playing = false; this.under++; this.calm = 0;
          this.target = Math.min(0.05, this.target + 0.005);
        }
        this.g = Math.max(0, this.g - 1 / 64);
      }
      out[i] = this.last * this.g;
    }
    if (!this.playing && this.g === 0) this.last = 0;
    // steady for a second: creep back toward the smallest cushion
    if (++this.calm > sampleRate / out.length && this.target > this.minT) { this.calm = 0; this.target = Math.max(this.minT, this.target - 0.001); }
    if (++this.blocks % 64 === 0) this.port.postMessage({ ms: (this.w - this.r) / rate * 1000, target: this.target * 1000, under: this.under, dropped: this.dropped });
    return true;
  }
}

registerProcessor('mic-capture', MicCapture);
registerProcessor('mic-player', MicPlayer);
