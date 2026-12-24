// Low-latency phone mic, end to end. Run from the repo root: node tests/mic-test.js
// Real phone + TV pages in one browser. The PeerJS link is faked with BroadcastChannels (control messages and the
// binary mic DataChannel); the phone's mic is Chromium's fake device playing a generated 440 Hz WAV.
// Checks audio arrives, the TV's jitter buffer stays small, dropouts are silent, phones mix, volume/effects apply,
// the Android-app native path, and the fallback to the WebRTC call.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');

const ROOT = path.join(__dirname, '..');
const WAV = path.join(os.tmpdir(), 'karaoke-mic-test-440.wav');
(function tone() { // 4 s of 440 Hz, 48 kHz mono 16-bit (Chromium loops it)
  const sr = 48000, n = sr * 4, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * 440 * i / sr)), 44 + i * 2);
  fs.writeFileSync(WAV, b);
})();

const FAKE_PEER = `
(function () {
function Em() {} Em.prototype.on = function (e, f) { (this.h = this.h || {}); (this.h[e] = this.h[e] || []).push(f); return this; };
Em.prototype.emit = function (e, a) { ((this.h || {})[e] || []).slice().forEach(function (f) { f(a); }); };
var ctl = new BroadcastChannel('ctl');
// test knobs: __cut (TV drops incoming mic packets), __hold (phone holds packets back, released by __flush)
function DC(name, side) {
  var d = this; d.readyState = 'open'; d.bufferedAmount = 0; d.side = side; d.bc = new BroadcastChannel(name);
  d.bc.onmessage = function (e) { if (e.data.side !== side && d.onmessage && !window.__cut) d.onmessage({ data: e.data.ab }); };
  window.__dc = d;
}
DC.prototype.send = function (ab) { if (window.__hold) return (window.__held = window.__held || []).push(ab); this.bc.postMessage({ side: this.side, ab: ab }); };
DC.prototype.close = function () { this.readyState = 'closed'; this.bc.close(); };
window.__flush = function () { var h = window.__held || []; window.__held = []; window.__hold = false; h.forEach(function (ab) { window.__dc.send(ab); }); return h.length; };
function Conn(phone, side) {
  this.peer = phone; this.side = side; this.open = false;
  this.peerConnection = { createDataChannel: function (l, o) { return new DC('dc-' + phone + '-' + o.id, side); } };
}
Conn.prototype = new Em();
Conn.prototype.send = function (m) { if (window.__sent) __sent.push(m); ctl.postMessage({ phone: this.peer, side: this.side, m: JSON.parse(JSON.stringify(m)) }); };
Conn.prototype.close = function () {};
function Peer(id) {
  var p = this; p.id = id || 'phone-' + Math.random().toString(36).slice(2, 8); var conns = {};
  ctl.addEventListener('message', function (e) {
    var d = e.data;
    if (id && d.side === 'phone') { // TV
      var c = conns[d.phone];
      if (!c) { c = conns[d.phone] = new Conn(d.phone, 'tv'); c.open = true; p.emit('connection', c); c.emit('open'); }
      if (d.m) c.emit('data', d.m);
    }
    if (!id && d.side === 'tv' && p.conn && d.phone === p.id) p.conn.emit('data', d.m);
  });
  setTimeout(function () { p.emit('open', p.id); }, 5);
}
Peer.prototype = new Em(); Peer.prototype.destroy = function () {}; Peer.prototype.reconnect = function () {};
Peer.prototype.connect = function () {
  var c = this.conn = new Conn(this.id, 'phone'); ctl.postMessage({ phone: this.id, side: 'phone' });
  setTimeout(function () { c.open = true; c.emit('open'); }, 30); return c;
};
Peer.prototype.call = function (id, st) { var c = new Em(); c.stream = st; c.close = function () { c.closed = true; }; window.__call = c; return c; };
window.Peer = Peer;
})();`;

function serve() {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      const f = path.join(ROOT, decodeURIComponent(req.url.split(/[?#]/)[0]));
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); return rsp.end(); }
      rsp.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }); rsp.end(fs.readFileSync(f));
    }).listen(0, () => res(srv));
  });
}
async function page(ctx, base, url, init) {
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.errs = errs;
  await p.route('**/*', (r) => {
    const u = r.request().url();
    if (u.startsWith(base) && !u.endsWith('/catalog.json')) return r.continue();
    if (u.includes('peerjs')) return r.fulfill({ body: FAKE_PEER, contentType: 'text/javascript' });
    return r.fulfill({ status: 404, body: '' });
  });
  if (init) await p.addInitScript(init);
  await p.goto(base + url);
  return p;
}
const ev = (p, f, a) => p.evaluate(f, a);
const until = (p, f, a, timeout = 8000) => p.waitForFunction(f, a, { timeout, polling: 50 });
// on the TV: tap the mic's output (after volume + effects) and measure its level
const TAP = () => {
  window.__an = window.__an || {};
  for (const id in mics) if (mics[id].fx && !__an[id]) { const an = actx.createAnalyser(); an.fftSize = 2048; mics[id].fx.out.connect(an); __an[id] = an; }
  window.rms = (id) => { const d = new Float32Array(2048); __an[id].getFloatTimeDomainData(d); let s = 0; for (const x of d) s += x * x; return Math.sqrt(s / d.length); };
  window.peak = (id) => { const d = new Float32Array(2048); __an[id].getFloatTimeDomainData(d); return Math.max(...d.map(Math.abs)); };
  return Object.keys(__an).length;
};
async function phone(ctx, base, name, init) {
  const r = await page(ctx, base, '/remote.html#karaoke-tv-test', init);
  await r.fill('#name', name); await until(r, () => document.querySelector('#status').textContent.includes('Connected'));
  await r.click('#mic');
  return r;
}

(async () => {
  const srv = await serve(); const base = 'http://localhost:' + srv.address().port;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-audio-capture=' + WAV, '--autoplay-policy=no-user-gesture-required'] });
  let checks = 0; const ok = (c, msg) => { assert.ok(c, msg); checks++; console.log('  ✓ ' + msg); };

  console.log('Low-latency mic: phone -> TV');
  let ctx = await browser.newContext();
  const tv = await page(ctx, base, '/index.html');
  const r1 = await phone(ctx, base, 'Ann');
  await until(tv, () => Object.keys(mics).length === 1 && Object.values(mics)[0].node && Object.values(mics)[0].stat);
  const id1 = await ev(tv, () => Object.keys(mics)[0]);
  ok(await ev(tv, () => document.querySelector('#mics').textContent === '1 phone mic live'), 'mic badge shows on the TV');
  await until(r1, () => /Low-latency mic · about \d+ ms/.test(document.querySelector('#miclink').textContent));
  ok(!(await ev(r1, () => window.__call)), 'phone uses the low-latency path, not the WebRTC call');
  console.log('    phone shows: ' + await r1.textContent('#miclink'));
  ok(await ev(tv, (id) => mics[id].pcm && micPrefs[id].fx === 'studio' && mics[id].fx.wet.gain.value === 1 && mics[id].fx.dry.gain.value === 0, id1), 'new phone starts with the Studio effect (compressor path)');
  await ev(r1, () => document.querySelector('[data-fx="none"]').click());
  await until(tv, (id) => mics[id].fx.dry.gain.value === 1 && mics[id].fx.wet.gain.value === 0 && mics[id].fx.rev.gain.value === 0, id1);
  ok(true, 'None = dry path only');
  await ev(tv, TAP); await tv.waitForTimeout(300);
  const lvl = await ev(tv, (id) => rms(id), id1);
  ok(lvl > 0.1, 'the phone\'s tone plays on the TV (level ' + lvl.toFixed(3) + ', slider 80%)');
  // jitter buffer: sample its fill for 3 s
  const fills = [];
  for (let i = 0; i < 30; i++) { fills.push(await ev(tv, (id) => mics[id].stat.ms, id1)); await tv.waitForTimeout(100); }
  const avg = fills.reduce((a, b) => a + b, 0) / fills.length, max = Math.max(...fills);
  console.log(`    TV jitter buffer: avg ${avg.toFixed(1)} ms, max ${max.toFixed(1)} ms, underruns ${await ev(tv, (id) => mics[id].stat.under, id1)}`);
  ok(max < 60, 'TV buffer stays under 60 ms');

  // volume from the phone slider
  await ev(r1, () => { const s = document.querySelector('#micvol'); s.value = 30; s.oninput(); });
  await until(tv, (id) => Math.abs(mics[id].fx.out.gain.value - 0.3) < 0.01, id1); await tv.waitForTimeout(200);
  const lvl30 = await ev(tv, (id) => rms(id), id1);
  ok(Math.abs(lvl30 / lvl - 0.3 / 0.8) < 0.08, 'volume slider scales the TV output (' + (lvl30 / lvl).toFixed(2) + 'x)');
  await ev(r1, () => document.querySelector('[data-fx="echo"]').click());
  ok(await until(tv, (id) => Math.abs(mics[id].fx.echo.gain.value - 0.45) < 0.01, id1).then(() => true), 'echo effect applies to the low-latency mic');

  // dropout: packets stop -> silence (faded, no garbage), then recovers
  await ev(r1, () => document.querySelector('[data-fx="none"]').click());
  await until(tv, (id) => mics[id].fx.echo.gain.value === 0, id1);
  const under0 = await ev(tv, (id) => mics[id].stat.under, id1);
  await ev(tv, () => { window.__cut = true; }); await tv.waitForTimeout(400);
  ok(await ev(tv, (id) => peak(id) === 0, id1), 'when packets stop, the TV plays pure silence');
  ok(await ev(tv, ([id, u]) => mics[id].stat.under > u, [id1, under0]), 'the underrun is counted');
  await ev(tv, () => { window.__cut = false; }); await tv.waitForTimeout(400);
  ok(await ev(tv, (id) => rms(id) > 0.03, id1), 'sound comes back when packets resume');
  // burst: Wi-Fi stalls 300 ms then delivers everything at once -> oldest dropped, delay stays capped
  await ev(r1, () => { window.__hold = true; }); await r1.waitForTimeout(300);
  const held = await ev(r1, () => __flush()); await tv.waitForTimeout(400);
  const after = await ev(tv, (id) => mics[id].stat, id1);
  ok(held >= 20 && after.dropped > 0 && after.ms < 60, `a ${held * 10} ms burst is trimmed (buffer ${after.ms.toFixed(1)} ms after)`);
  await tv.waitForTimeout(1000);
  ok(await ev(tv, (id) => mics[id].stat.ms < 60 && rms(id) > 0.03, id1), 'and playback carries on');

  // second phone: both mix
  const r2 = await phone(ctx, base, 'Ben');
  await until(tv, () => Object.keys(mics).length === 2 && Object.values(mics).every((m) => m.node && m.fx));
  await ev(tv, TAP); await tv.waitForTimeout(400);
  ok(await ev(tv, () => document.querySelector('#mics').textContent === '2 phone mics live' && Object.keys(mics).every((id) => rms(id) > 0.03)), 'two phones play at once');
  await ev(r2, () => document.querySelector('#mic').click());
  await until(tv, () => Object.keys(mics).length === 1);
  ok(await ev(tv, () => document.querySelector('#mics').textContent === '1 phone mic live'), 'stopping one phone removes only its mic');
  await tv.waitForTimeout(300);
  ok(await ev(tv, () => Object.keys(mics).length === 1), 'the stopped phone stops sending');
  await ev(r2, () => document.querySelector('#mic').click());
  await until(tv, () => Object.keys(mics).length === 2 && Object.values(mics).every((m) => m.node));
  ok(await ev(r2, () => !window.__call), 'starting it again goes straight back on the low-latency path');
  ok(tv.errs.length + r1.errs.length + r2.errs.length === 0, 'no script errors (' + tv.errs.concat(r1.errs, r2.errs).join(' | ') + ')');
  await ctx.close();

  console.log('Android app: no effect -> native low-latency output');
  ctx = await browser.newContext();
  const tvA = await page(ctx, base, '/index.html', () => {
    window.__nat = { writes: 0, stops: 0, rate: 0, vol: 0, bytes: 0 };
    window.KaraokeAudio = { write: (id, rate, vol, b64) => { __nat.writes++; __nat.rate = rate; __nat.vol = vol; __nat.bytes = atob(b64).length; }, stop: () => { __nat.stops++; } };
  });
  const rA = await phone(ctx, base, 'Cat', () => { localStorage.micfx = 'none'; });
  await until(tvA, () => __nat.writes > 20);
  ok(await ev(tvA, () => __nat.rate >= 8000 && __nat.bytes === __nat.rate / 100 * 2 && Math.abs(__nat.vol - 0.8) < 0.01), 'PCM goes to the app (10 ms Int16 packets at the phone volume)');
  await ev(rA, () => document.querySelector('[data-fx="reverb"]').click());
  await until(tvA, () => __nat.stops > 0); const w = await ev(tvA, () => __nat.writes); await tvA.waitForTimeout(300);
  ok(await ev(tvA, (w0) => __nat.writes === w0 && Object.values(mics)[0].stat.ms > 5, w), 'with an effect it switches to the Web Audio player');
  ok(tvA.errs.length + rA.errs.length === 0, 'no script errors');
  await ctx.close();

  console.log('Fallbacks to the WebRTC call');
  ctx = await browser.newContext();
  const tvB = await page(ctx, base, '/index.html');
  const rB = await phone(ctx, base, 'Dee', () => { delete window.AudioWorkletNode; });
  await until(rB, () => window.__call && __call.stream);
  ok(await ev(rB, () => __call.stream.getAudioTracks().length === 1), 'phone without AudioWorklet uses the WebRTC call');
  ok(tvB.errs.length + rB.errs.length === 0, 'no script errors');
  await ctx.close();
  ctx = await browser.newContext();
  const tvC = await page(ctx, base, '/index.html', () => { delete window.AudioWorkletNode; });
  const rC = await phone(ctx, base, 'Eve');
  await until(rC, () => window.__call && __call.stream, undefined, 8000);
  ok(await ev(tvC, () => Object.keys(mics).length === 0), 'old TV browser without AudioWorklet: phone falls back to the call after a few seconds');
  ok(tvC.errs.length + rC.errs.length === 0, 'no script errors');
  await ctx.close();

  await browser.close(); srv.close();
  console.log(`\nALL ${checks} CHECKS PASSED`);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
