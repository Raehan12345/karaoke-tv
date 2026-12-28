// Phone mic end to end on a real Android TV system image: TV = the app in the emulator (page driven over the WebView
// devtools socket), phone = desktop Chrome with a fake mic (440 Hz tone + clicks) opening remote.html, linked by the
// real PeerJS server. Checks packets/s, the native AudioTrack path (KaraokeAudio.stats), loudness, latency,
// every effect, "Measure delay", and recovery (phone reload, mic off/on, TV Home -> resume). Logs the numbers.
// usage (from mic.sh): node tests/emulator/mic.js <devtools port> <outdir>
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright-core');
const [port, out] = process.argv.slice(2);
const BASE = 'http://localhost:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => { const s = a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); console.log(s); fs.appendFileSync(out + '/report.txt', s + '\n'); };
const results = [], numbers = {};
const check = (ok, msg) => { results.push((ok ? 'PASS ' : 'FAIL ') + msg); log((ok ? '  ✓ ' : '  ✗ ') + msg); return ok; };
const adb = (a) => { try { return cp.execSync('adb ' + a, { maxBuffer: 1 << 26 }).toString(); } catch (e) { return 'ERR ' + e.message; } };
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
const avg = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

// fake mic: 440 Hz at a typical close-mic singing level (peak 0.1 = -20 dBFS, RMS -23 dBFS) + a 0.3 click every second
// (clicks stay under the 4x-the-usual-peak bar, so "Measure delay" must not take them for the TV's click)
const WAV = path.join(os.tmpdir(), 'mic-e2e.wav');
(function () {
  const sr = 48000, n = sr * 4, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { let x = 0.1 * Math.sin(2 * Math.PI * 440 * i / sr); if (i % sr < 48) x += 0.2 * Math.sin(2 * Math.PI * 3000 * i / sr); b.writeInt16LE(Math.round(x * 32767), 44 + i * 2); }
  fs.writeFileSync(WAV, b);
})();

// ---- TV over CDP
let ws, cid = 0; const pend = new Map(), tvErrs = [];
const send = (method, params = {}) => new Promise((r) => {
  const i = ++cid; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params }));
  setTimeout(() => { if (pend.has(i)) { pend.delete(i); r({ error: 'timeout ' + method }); } }, 20000);
});
const tv = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (!r.result) return { __err: r.error };
  if (r.result.exceptionDetails) return { __err: (r.result.exceptionDetails.exception || {}).description || r.result.exceptionDetails.text };
  return r.result.result.value;
};
const tvUntil = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await tv(expr); if (v && !v.__err) return v; await sleep(200); } return null; };
const stats = (id) => tv(`(function(){try{return JSON.parse(KaraokeAudio.stats(${JSON.stringify(id)}))}catch(e){return {__err:String(e)}}})()`);

// TV hook: count packets as they arrive (before the effects), inter-arrival gaps, arrival time per sequence number,
// input level, and an optional __inject(ab) that rewrites incoming audio (Measure-delay test)
const HOOK = `(function(){ if (window.__pk) return 'already';
  var orig = window.pcmIn; window.__pk = { n: 0, gaps: [], last: 0, arr: {}, rmsIn: 0, peakIn: 0 };
  window.pcmIn = function (c, ab) {
    var P = __pk, now = performance.now();
    if (ab && ab.byteLength > 4) {
      var h = new Uint16Array(ab, 0, 2), d = new Int16Array(ab, 4), s = 0, p = 0, i;
      P.n++; if (P.last) { P.gaps.push(now - P.last); if (P.gaps.length > 3000) P.gaps.shift(); } P.last = now;
      P.arr[h[0]] = Date.now(); delete P.arr[(h[0] - 3000) & 0xffff];
      for (i = 0; i < d.length; i++) { s += d[i] * d[i]; if (Math.abs(d[i]) > p) p = Math.abs(d[i]); }
      P.rmsIn = Math.sqrt(s / d.length) / 32768; P.peakIn = p / 32768; P.id = c.peer;
      if (window.__inject) __inject(ab, c.peer);
      if (window.__stallUntil > now) { P.held = P.held || []; P.held.push([c, ab]); return; }
      if (P.held && P.held.length) { var q = P.held; P.held = []; q.forEach(function (x) { orig(x[0], x[1]); }); }
    }
    return orig(c, ab);
  };
  return 'hooked'; })()`;

// ---- phone: desktop Chrome, fake mic; records when each mic packet leaves (by sequence number)
const PHONE_INIT = () => {
  window.__sent = {};
  const s = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (x) {
    if (x instanceof ArrayBuffer && this.label === 'mic') { const q = new Uint16Array(x, 0, 1)[0]; __sent[q] = Date.now(); delete __sent[(q - 3000) & 0xffff]; }
    return s.apply(this, arguments);
  };
};

async function rate(ms) { // packets per second arriving at the TV, and the arrival gaps
  const a = await tv('__pk.n'); await sleep(ms); const b = await tv('__pk.n');
  const g = await tv('__pk.gaps.slice(-' + Math.round(ms / 10) + ')');
  return { pps: (b - a) * 1000 / ms, gapMax: Math.max(...g), gapP95: g.slice().sort((x, y) => x - y)[Math.floor(g.length * 0.95)] };
}
async function sampleStats(id, n, every = 100) {
  const s = [];
  for (let i = 0; i < n; i++) { const x = await stats(id); if (x && !x.__err) s.push(x); await sleep(every); }
  return s;
}
function afTracks(tag) { // AudioFlinger's own view of the app's tracks
  const pid = adb('shell pidof com.karaoke.tv').trim(), d = adb('shell dumpsys media.audio_flinger');
  fs.writeFileSync(`${out}/audioflinger-${tag}.txt`, d);
  const lines = d.split('\n'), keep = [];
  let hdr = [];
  for (const l of lines) {
    if (/^Output thread|^  (Sample rate|HAL frame count|Normal frame count|Last write occurred|Total writes|Thread throttle|Processing format|Standby|Fast track availability|Normal mixer|Output device)|^\s+(Type|Name)\s+Id|FastMixer|^\s+\d+ Tracks/.test(l)) hdr.push(l);
    if (pid && new RegExp('\\s' + pid + '\\s').test(l)) { keep.push(...hdr.splice(0)); keep.push('>> ' + l); }
    if (/^Output thread/.test(l)) hdr = [l];
  }
  log(`AudioFlinger (${tag}, app pid ${pid}):\n` + (keep.join('\n') || '(no track for the app)'));
  return { pid, lines: keep.filter((l) => l.startsWith('>> ')) };
}

(async () => {
  // ---- connect to the TV page
  let target;
  for (let i = 0; i < 30 && !target; i++) {
    try { target = (await (await fetch(`http://localhost:${port}/json`)).json()).find((t) => t.type === 'page' && t.url.startsWith(BASE)); } catch (e) { /* not yet */ }
    if (!target) await sleep(2000);
  }
  if (!target) throw new Error('TV page not found on the devtools socket');
  ws = new WebSocket(target.webSocketDebuggerUrl.replace(/ws:\/\/[^/]+/, 'ws://localhost:' + port));
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
    const p = d.params || {};
    if (d.method === 'Runtime.exceptionThrown') { const t = (p.exceptionDetails.exception || {}).description || p.exceptionDetails.text; tvErrs.push(t); log('TV exception', t); }
    if (d.method === 'Runtime.consoleAPICalled' && /error|warn/.test(p.type)) log('TV console.' + p.type, p.args.map((a) => a.value !== undefined ? a.value : a.description).join(' ').slice(0, 300));
  };
  await send('Runtime.enable');
  log('TV', await tv('navigator.userAgent'), '| KaraokeAudio:', await tv('typeof window.KaraokeAudio'));
  const peerId = await tvUntil("/Code:/.test(document.querySelector('#code').textContent) && stored('peerId')", 60000);
  log('TV peer id', peerId);
  if (!peerId) throw new Error('TV never registered with the PeerJS server');
  log('TV hook', await tv(HOOK));

  // ---- phone
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + WAV, '--autoplay-policy=no-user-gesture-required',
    '--disable-features=WebRtcHideLocalIpsWithMdns'] }); // TV in the emulator can't resolve .local names (a real home LAN can)
  const ctx = await browser.newContext({ permissions: ['microphone'] });
  await ctx.addInitScript(PHONE_INIT);
  const ph = await ctx.newPage(), phErrs = [];
  ph.on('pageerror', (e) => { phErrs.push(e.message); log('phone exception', e.message); });
  ph.on('console', (m) => { if (/error|warn/.test(m.type())) log('phone console.' + m.type(), m.text().slice(0, 300)); });
  await ph.goto(`${BASE}/remote.html#${peerId}`);
  await ph.fill('#name', 'Emu');
  await ph.waitForFunction(() => /Connected/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
  log('phone connected');
  const t0 = Date.now();
  await ph.click('#mic');

  // ---- 1. packets + native path
  const id = await tvUntil("(function(){for(var k in mics) if (mics[k].pcm && __pk.n > 20) return k})()", 20000);
  check(!!id, 'TV receives the phone mic over the DataChannel' + (id ? ` (first audio after ${Date.now() - t0} ms)` : ''));
  if (!id) throw new Error('no mic on the TV');
  check(await tv(`mics[${JSON.stringify(id)}].native === true && !mics[${JSON.stringify(id)}].node`), 'native KaraokeAudio path is active (no Web Audio player)');
  await sleep(3000);
  const r1 = await rate(5000);
  numbers.packetsPerSec = +r1.pps.toFixed(1); numbers.arrivalGapP95Ms = +r1.gapP95.toFixed(1); numbers.arrivalGapMaxMs = +r1.gapMax.toFixed(1);
  check(r1.pps > 90 && r1.pps < 110, `~100 packets/s arrive (${r1.pps.toFixed(1)}/s, gap p95 ${r1.gapP95.toFixed(1)} ms, max ${r1.gapMax.toFixed(1)} ms)`);
  const path0 = await ph.evaluate(() => document.querySelector('#miclink').textContent);
  log('phone shows:', path0);

  // ---- 3. latency (default effect Studio): AudioTrack timestamp vs frames written
  let s = await sampleStats(id, 50);
  log('stats sample', s[s.length - 1]);
  const u0 = s[0].underruns, lat = s.map((x) => x.latencyMs).filter((x) => x != null);
  await sleep(10000);
  const s10 = await stats(id);
  numbers.track = { phoneRate: s10.rate, outputRate: s10.out, burstFrames: s10.burst, bufferFrames: s10.bufferFrames, cushionMs: s10.cushionMs, queuedMs: s10.queuedMs, perfMode: s10.perfMode };
  numbers.tvLatencyMs = { median: med(lat), min: Math.min(...lat), max: Math.max(...lat) };
  numbers.underrunsPer10s = s10.underruns - u0; numbers.drops10s = s10.drops - s[0].drops;
  log('track', numbers.track, '| write->heard latency ms', numbers.tvLatencyMs, '| in the last 10 s: underruns', numbers.underrunsPer10s, 'packets dropped', numbers.drops10s);
  check(numbers.underrunsPer10s <= 5 && numbers.drops10s <= 20, `steady: ${numbers.underrunsPer10s} underruns and ${numbers.drops10s} dropped packets in 10 s (of 1000)`);
  check(s10.head > s[0].head && s10.state === 3, `AudioTrack is playing and its head advances (${s10.head - s[0].head} frames in ~15 s at ${s10.rate} Hz)`);
  check(lat.length > 0 && med(lat) < 100, `TV pipeline (packet written -> output timestamp) median ${med(lat)} ms`);
  check(Math.max(...lat.slice(-20)) < 150, `latency never piles up (max of last 20 samples ${Math.max(...lat.slice(-20))} ms)`);
  // phone -> TV one way: packet send time on the phone vs arrival on the TV (emulator clock offset measured over CDP)
  let best = { rt: 1e9, off: 0 };
  for (let i = 0; i < 15; i++) { const a = Date.now(), t = await tv('Date.now()'), b = Date.now(); if (b - a < best.rt) best = { rt: b - a, off: t - (a + b) / 2 }; }
  const sent = await ph.evaluate(() => __sent), arr = await tv('__pk.arr'), ow = [];
  for (const q in arr) if (sent[q]) ow.push(arr[q] - best.off - sent[q]);
  numbers.oneWayMs = { median: med(ow), p95: ow.sort((x, y) => x - y)[Math.floor(ow.length * 0.95)], n: ow.length, clockUncertaintyMs: best.rt / 2 };
  log('phone send -> TV arrival (one way)', numbers.oneWayMs);
  const rtt = await ph.evaluate(() => new Promise((r) => pathOf(conn.peerConnection, r)));
  numbers.dataChannelRttMs = rtt && rtt.rtt; numbers.relay = rtt && rtt.relay;
  log('phone link: RTT', rtt);
  numbers.phoneShows = await ph.evaluate(() => document.querySelector('#miclink').textContent);
  log('phone shows:', numbers.phoneShows);
  afTracks('playing');

  // ---- 3b. Wi-Fi hiccups: every 0.5 s the TV gets nothing for 80 ms, then all of it at once. Delay must not build up.
  const h0 = await stats(id);
  await tv('window.__stallT = setInterval(function () { window.__stallUntil = performance.now() + 80; }, 500)');
  const latS = (await sampleStats(id, 80)).map((x) => x.latencyMs).filter((x) => x != null);
  await tv('clearInterval(__stallT); window.__stallUntil = 0');
  const h1 = await stats(id);
  await sleep(6000);
  const latR = (await sampleStats(id, 30)).map((x) => x.latencyMs).filter((x) => x != null), h2 = await stats(id);
  numbers.hiccups = { latencyDuringMedian: med(latS), latencyDuringMax: Math.max(...latS), underruns: h1.underruns - h0.underruns, drops: h1.drops - h0.drops, cushionMsAfter: h1.cushionMs, latencyAfterMedian: med(latR), cushionMs6sLater: h2.cushionMs };
  log('80 ms hiccups every 0.5 s for ~10 s', numbers.hiccups);
  check(Math.max(...latS) < 200 && h2.cushionMs < h1.cushionMs, `hiccups: delay stays bounded (max ${Math.max(...latS)} ms) and the cushion shrinks back once steady (${h1.cushionMs} -> ${h2.cushionMs} ms in 6 s)`);

  // ---- 3c. phone at another sample rate than the TV output: resampled in the app, plays at the output rate
  const rs = await tv(`(function(){ var s = '', i; for (i = 0; i < 480; i++) { var v = Math.round(8000 * Math.sin(i / 7)); s += String.fromCharCode(v & 255, (v >> 8) & 255); }
    var b = btoa(s); for (i = 0; i < 3; i++) KaraokeAudio.write('rs', 48000, 1, b); var r = JSON.parse(KaraokeAudio.stats('rs')); KaraokeAudio.stop('rs'); return r; })()`);
  log('30 ms from a 48 kHz phone:', rs);
  const want = Math.round(1440 * rs.out / 48000);
  check(rs.rate === 48000 && rs.out === numbers.track.outputRate && Math.abs(rs.written - want) <= 2, `a 48 kHz phone plays at the ${rs.out} Hz output rate (${rs.written} frames for 30 ms, expected ${want})`);

  // ---- 2. loudness: None at 100% / 30% / 400%
  const fx = (f) => ph.evaluate((f) => document.querySelector('[data-fx="' + f + '"]').click(), f);
  const vol = (v) => ph.evaluate((v) => { const e = document.querySelector('#micvol'); e.value = v; e.oninput(); }, v);
  const level = async () => { await sleep(800); const x = await sampleStats(id, 10, 50); return { rms: avg(x.map((y) => y.rms)), peak: Math.max(...x.map((y) => y.peak)), inRms: await tv('__pk.rmsIn') }; };
  await fx('none'); const L100 = await level();
  await vol(30); const L30 = await level();
  await vol(400); const L400 = await level();
  await vol(100);
  numbers.loudness = { inputRms: +L100.inRms.toFixed(3), out30: +L30.rms.toFixed(3), out100: +L100.rms.toFixed(3), out400: +L400.rms.toFixed(3), peak100: +L100.peak.toFixed(3), peak400: +L400.peak.toFixed(3) };
  log('loudness (RMS, 0..1)', numbers.loudness);
  check(L100.rms > 3 * L100.inRms && L100.rms > 0.2, `100%: strong (in ${L100.inRms.toFixed(3)} -> out ${L100.rms.toFixed(3)} RMS, ${(20 * Math.log10(L100.rms / L100.inRms)).toFixed(1)} dB)`);
  check(L100.peak <= 1 && L400.peak <= 1, `never past full scale (peak 100% ${L100.peak.toFixed(3)}, 400% ${L400.peak.toFixed(3)})`);
  check(L30.rms < L100.rms && L100.rms < L400.rms, 'volume slider scales: 30% < 100% < 400%');

  // ---- 1b. every effect keeps feeding the native track with real audio
  for (const f of ['studio', 'echo', 'reverb', 'stadium', 'none']) {
    await fx(f); await sleep(1000);
    const a = await stats(id); await sleep(1000); const b = await stats(id);
    const pps = (await rate(1000)).pps;
    check(b.written - a.written > 0.8 * b.rate && b.rms > 0.05 && await tv(`mics[${JSON.stringify(id)}].native`) === true,
      `${f}: native track keeps getting audio (${((b.written - a.written) / b.rate * 1000).toFixed(0)} ms per s, RMS ${b.rms.toFixed(3)}, ${pps.toFixed(0)} packets/s, underruns +${b.underruns - a.underruns})`);
  }

  // ---- 4. Measure delay: the TV's click plays natively; the fake mic can't hear it -> "Couldn't hear"
  await ph.evaluate(() => { document.querySelector('#measured').textContent = ''; });
  const afBefore = afTracks('before-click').lines;
  await ph.click('#measure');
  await sleep(1500);
  const gone = afTracks('click').lines.filter((l) => /AT::remove|removeTrack_l/.test(l)).filter((l) => !afBefore.includes(l));
  const played = gone.map((l) => parseInt((l.match(/\s([0-9A-F]{8})\s+\d+r\s/) || [])[1], 16)).filter((x) => x >= 0);
  log('click track (AudioFlinger, frames played):', played);
  check(played.some((x) => x > 0), `TV click is played on the native track (${Math.max(0, ...played)} frames)`);
  await ph.waitForFunction(() => document.querySelector('#measured').textContent && !/Listening/.test(document.querySelector('#measured').textContent), null, { timeout: 8000 }).catch(() => {});
  const m1 = await ph.evaluate(() => document.querySelector('#measured').textContent);
  log('phone shows:', m1);
  check(/Couldn.t hear/.test(m1), 'phone says it couldn\'t hear the TV\'s click');
  // test mode: silence the incoming mic and put a spike in it 150 ms after the TV clicked
  await tv(`window.__inject = function (ab, pid) { var a = mics[pid], d = new Int16Array(ab, 4); d.fill(0); if (a && a.meas && !a.meas.spiked && performance.now() - a.meas.t0 >= 150) { d[d.length >> 1] = 20000; a.meas.spiked = true; } }`);
  await sleep(1500);
  await ph.evaluate(() => { document.querySelector('#measured').textContent = ''; });
  await ph.click('#measure');
  await ph.waitForFunction(() => /Round trip|Couldn/.test(document.querySelector('#measured').textContent), null, { timeout: 8000 }).catch(() => {});
  const m2 = await ph.evaluate(() => document.querySelector('#measured').textContent);
  await tv('window.__inject = null');
  log('phone shows:', m2);
  const rt = +((m2.match(/Round trip (\d+) ms/) || [])[1]);
  numbers.measureInjected150 = rt;
  check(rt >= 140 && rt <= 200, `injected 150 ms echo is measured as ${rt} ms`);

  // ---- 5. recovery
  const flowing = async (pid, ms = 10000) => { // the TV's native track for this phone is taking audio again
    const t = Date.now();
    while (Date.now() - t < ms) { const a = await stats(pid); await sleep(300); const b = await stats(pid); if (a && b && !a.__err && !b.__err && b.written - a.written > 0.2 * b.rate && b.rms > 0.05) return Date.now() - t; }
    return -1;
  };
  // mic off -> track released; on again -> back
  await ph.click('#mic'); await sleep(1500);
  const off = await stats(id), nMics = await tv('Object.keys(mics).length');
  check(off === null && nMics === 0, `mic off: TV drops the mic and releases its AudioTrack (stats ${JSON.stringify(off)}, mics ${nMics})`);
  const ta = Date.now(); await ph.click('#mic');
  const back1 = await flowing(id, 10000);
  check(back1 >= 0, `mic on again: audio back after ${Date.now() - ta} ms`);
  // phone reloads the page (new PeerJS id), taps the mic again
  await ph.reload(); await ph.waitForFunction(() => /Connected/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
  const tb = Date.now(); await ph.click('#mic');
  const id2 = await tvUntil(`(function(){for(var k in mics) if (k !== ${JSON.stringify(id)} && mics[k].pcm && mics[k].native) return k})()`, 15000);
  const back2 = id2 ? await flowing(id2, 10000) : -1;
  check(back2 >= 0, `phone reload: mic back after ${Date.now() - tb} ms (from tapping the mic)`);
  check(await stats(id) === null, 'old phone link\'s track released after the reload');
  // TV Home -> back to the app
  adb('shell input keyevent KEYCODE_HOME'); await sleep(3000);
  const hs = await stats(id2), af = afTracks('home');
  check(hs === null, `TV Home: the mic's AudioTrack is released (stats ${JSON.stringify(hs)}; AudioFlinger lists ${af.lines.length} track(s) for the app)`);
  const tc = Date.now(); adb('shell am start -n com.karaoke.tv/.MainActivity');
  const back3 = await flowing(id2, 15000);
  check(back3 >= 0, `TV back in the app: mic back after ${Date.now() - tc} ms`);
  const sEnd = await sampleStats(id2, 30);
  const latEnd = sEnd.map((x) => x.latencyMs).filter((x) => x != null);
  log('after recovery: latency ms median', med(latEnd), 'max', Math.max(...latEnd));
  check(latEnd.length && med(latEnd) < 100, `latency after all that still low (median ${med(latEnd)} ms)`);
  afTracks('end');

  // ---- 6. compatibility path (a phone browser without AudioWorklet falls back to a WebRTC call): does the TV play it,
  // effects included, and how much delay does that path add? (the user's first report matched this path)
  await ph.click('#mic'); await sleep(1000);
  const ctx2 = await browser.newContext({ permissions: ['microphone'] });
  await ctx2.addInitScript(() => { delete window.AudioWorkletNode; });
  const p2 = await ctx2.newPage(); p2.on('pageerror', (e) => { phErrs.push(e.message); log('phone2 exception', e.message); });
  await p2.goto(`${BASE}/remote.html#${peerId}`); await p2.fill('#name', 'Old');
  await p2.waitForFunction(() => /Connected/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
  await p2.click('#mic');
  const cid2 = await tvUntil('(function(){for(var k in mics) if (mics[k].call && mics[k].fx) return k})()', 20000);
  check(!!cid2, 'compat path: the TV answers the call and builds the effects chain');
  if (cid2) {
    const K = JSON.stringify(cid2);
    await sleep(3000);
    const comp = async () => tv(`(function(){ var a = mics[${K}]; if (!a.__an) { a.__an = actx.createAnalyser(); a.__an.fftSize = 2048; a.fx.out.connect(a.__an); }
      var d = new Float32Array(2048), s = 0, i; a.__an.getFloatTimeDomainData(d); for (i = 0; i < d.length; i++) s += d[i] * d[i];
      return { rms: Math.sqrt(s / d.length), ctx: actx.state, baseLatencyMs: Math.round((actx.baseLatency || 0) * 1000), outputLatencyMs: Math.round((actx.outputLatency || 0) * 1000),
        elPaused: a.paused, elTime: a.currentTime, muted: a.muted }; })()`);
    const jb = () => tv(`new Promise(function (r) { mics[${K}].call.peerConnection.getStats().then(function (st) { var o = null; st.forEach(function (x) { if (x.type === 'inbound-rtp' && x.kind === 'audio') o = x; });
      r(o && { jitterBufferMs: o.jitterBufferEmittedCount ? Math.round(o.jitterBufferDelay / o.jitterBufferEmittedCount * 1000) : null, concealed: o.concealedSamples, received: o.totalSamplesReceived }); }); })`);
    const seen = {};
    for (const f of ['studio', 'none', 'echo', 'reverb', 'stadium', 'studio']) {
      await p2.evaluate((f) => document.querySelector('[data-fx="' + f + '"]').click(), f); await sleep(1500);
      const x = await comp(); seen[f] = Math.max(seen[f] || 0, x.rms);
      log(`compat path, ${f}:`, x);
    }
    const jbs = await jb(), af = afTracks('compat');
    // Chromium's own output track for Web Audio: AudioFlinger's latency column (ms)
    const chromeLat = af.lines.filter((l) => /\syes\s/.test(l)).map((l) => +((l.match(/([\d.]+) [kt]\s*$/) || [])[1])).filter((x) => x > 0);
    numbers.compat = { rms: seen, webrtcJitterBufferMs: jbs && jbs.jitterBufferMs, webAudioBaseLatencyMs: (await comp()).baseLatencyMs, chromiumTrackLatencyMs: chromeLat };
    log('compat path numbers', numbers.compat);
    check(Object.keys(seen).every((f) => seen[f] > 0.02), 'compat path: every effect is heard through Web Audio (' + Object.keys(seen).map((f) => f + ' ' + seen[f].toFixed(2)).join(', ') + ')');
  }
  await ctx2.close();

  // ---- errors
  const lc = adb('logcat -d');
  const pid = adb('shell pidof com.karaoke.tv').trim();
  const exc = lc.split('\n').filter((l) => /FATAL EXCEPTION|E AndroidRuntime/.test(l) || (pid && l.includes(' ' + pid + ' ') && /Exception|System\.err/.test(l)));
  check(exc.length === 0, 'logcat: no app exceptions' + (exc.length ? '\n' + exc.slice(0, 20).join('\n') : ''));
  check(tvErrs.length === 0 && phErrs.length === 0, `no script errors (TV ${tvErrs.length}, phone ${phErrs.length})`);

  log('\nNUMBERS ' + JSON.stringify(numbers, null, 1));
  log('\nSUMMARY\n' + results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { log('FATAL', String(e && e.stack || e)); log('\nNUMBERS ' + JSON.stringify(numbers)); log('\nSUMMARY\n' + results.join('\n')); process.exit(1); });
