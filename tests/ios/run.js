// iPhone mic, end to end, on a macOS runner (.github/workflows/ios-mic-test.yml):
// TV = the live site in Playwright Chromium; phone = remote.html in real Mobile Safari on an iOS Simulator,
// driven by safaridriver (W3C WebDriver). The simulator's mic is the Mac's default input (BlackHole playing a
// 440 Hz tone, see audio.sh). Real PeerJS link over the internet signalling server, like at home.
// Env: UDID (simulator), BASE (site), TONE (wav played into the virtual mic). Writes out/ios-report.json.
const { chromium } = require('playwright');
const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const BASE = process.env.BASE || 'https://raehan12345.github.io/karaoke-tv/';
const UDID = process.env.UDID, TONE = process.env.TONE;
const OUT = path.join(__dirname, '../../out'); fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { checks: [], samples: [] };
const check = (ok, msg, val) => { report.checks.push({ ok: !!ok, msg, val }); console.log((ok ? '  ✓ ' : '  ✗ ') + msg + (val !== undefined ? ' — ' + JSON.stringify(val) : '')); };
const save = () => fs.writeFileSync(path.join(OUT, 'ios-report.json'), JSON.stringify(report, null, 1));

// ---- WebDriver over plain HTTP ----
const WD = 'http://127.0.0.1:4444'; let sid = '';
async function wd(method, p, body) {
  let r;
  for (let i = 0; ; i++) { // safaridriver sometimes drops an idle keep-alive connection: retry on a fresh one
    try { r = await fetch(WD + p, { method, headers: { 'content-type': 'application/json', connection: 'close' }, body: body ? JSON.stringify(body) : undefined }); break; } catch (e) { if (i >= 3) throw e; await sleep(1000); }
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j.value && j.value.error)) throw new Error(method + ' ' + p + ': ' + JSON.stringify(j.value || j).slice(0, 500));
  return j.value;
}
const S = (p) => '/session/' + sid + p;
// PHONE=webkit: Playwright WebKit with its mock mic instead of the simulator (fallback: WebKit code paths, not iOS)
const WK = process.env.PHONE === 'webkit'; let wk = null;
const el = async (css) => Object.values(await wd('POST', S('/element'), { using: 'css selector', value: css }))[0];
const js = (fn) => WK ? wk.evaluate(fn) : wd('POST', S('/execute/sync'), { script: 'return (' + fn + ').apply(null, arguments)', args: [] });
// WebDriver click; if the page saw no click (iOS: mouse events may not land), a W3C touch tap at the element instead
const tap = async (css) => {
  if (WK) return wk.click(css);
  const id = await el(css), before = await js(() => (window.__p || {}).clicks || 0);
  await wd('POST', S('/element/' + id + '/click'), {});
  await sleep(300);
  if (await js(() => (window.__p || {}).clicks || 0) > before) return;
  console.log('no click event from element/click on ' + css + ': trying a touch tap');
  const origin = { 'element-6066-11e4-a52e-4f735466cecf': id };
  await wd('POST', S('/actions'), { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [
    { type: 'pointerMove', duration: 0, origin, x: 0, y: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }] }] });
  await sleep(300);
  if (await js(() => (window.__p || {}).clicks || 0) > before) return console.log('touch tap landed on ' + css);
  // shortcut: the simulator often drops synthetic input; a script click is not a user gesture, so it relies on
  // WebKit letting a capturing page start Web Audio (startMicLink resumes the AudioContext once the mic is live)
  console.log('no touch either: script click on ' + css); report.scriptClicks = (report.scriptClicks || 0) + 1;
  await js(new Function('document.querySelector(' + JSON.stringify(css) + ').click()'));
};
const type = async (css, text) => WK ? wk.fill(css, text) : wd('POST', S('/element/' + await el(css) + '/value'), { text });
const shot = (name) => { try { if (WK) wk.screenshot({ path: `${OUT}/${name}.png` }); else execSync(`xcrun simctl io ${UDID} screenshot ${OUT}/${name}.png`, { stdio: 'ignore' }); } catch (e) { /* no screenshot */ } };

// ---- instrumentation ----
// TV: copy every mic packet before the DSP touches it (rate header, size, gaps, raw level, tone frequency)
const TV_HOOK = () => {
  window.__errs = window.__errs || []; window.addEventListener('error', (e) => __errs.push(String(e.message)));
  const st = window.__st = { n: 0, times: [], gaps: 0, last: -1, sam: [], rate: 0, len: 0 };
  const orig = window.pcmIn;
  window.pcmIn = function (c, ab) {
    if (ab && ab.byteLength > 4) {
      const h = new Uint16Array(ab, 0, 2); st.n++; st.times.push(performance.now()); if (st.times.length > 500) st.times.shift();
      st.rate = h[1] * 10; st.len = (ab.byteLength - 4) / 2;
      if (st.last >= 0 && ((h[0] - st.last) & 0xffff) !== 1) st.gaps++; st.last = h[0];
      st.sam.push(new Int16Array(ab.slice(4))); if (st.sam.length > 100) st.sam.shift();
    }
    return orig.apply(this, arguments);
  };
  // zero crossings with hysteresis -> Hz; rms/peak in full scale
  window.__tone = (x, rate) => {
    let m = 0, s = 0, pk = 0, zc = 0, pos = null; for (const v of x) m += v; m /= x.length || 1;
    for (const v0 of x) { const v = v0 - m; s += v * v; pk = Math.max(pk, Math.abs(v)); }
    const rms = Math.sqrt(s / (x.length || 1)), th = rms * 0.3;
    let first = -1, lastI = -1;
    for (let i = 0; i < x.length; i++) { const v = x[i] - m; if (pos !== true && v > th) { if (pos === false) { zc++; if (first < 0) first = i; lastI = i; } pos = true; } else if (pos !== false && v < -th) pos = false; }
    return { hz: zc > 1 ? +((zc - 1) * rate / (lastI - first)).toFixed(1) : 0, rms: +rms.toFixed(4), peak: +pk.toFixed(4) };
  };
  window.__stats = () => {
    const t = st.times, now = performance.now(), recent = t.filter((x) => now - x < 2000);
    const raw = []; st.sam.forEach((d) => d.forEach((v) => raw.push(v / 32768)));
    const ids = Object.keys(mics), a = mics[ids[0]];
    return { packets: st.n, perSec: recent.length / 2, rate: st.rate, samplesPerPacket: st.len, ms: st.rate ? st.len / st.rate * 1000 : 0, gaps: st.gaps,
      raw: __tone(raw, st.rate || 48000), badge: document.querySelector('#mics').textContent, badgeShown: document.querySelector('#mics').style.display !== 'none',
      mic: a ? { pcm: a.pcm, node: !!a.node, stat: a.stat, tvBuf: Math.round(tvBuf(a)) } : null, actx: actx ? { state: actx.state, rate: actx.sampleRate, base: actx.baseLatency, out: actx.outputLatency } : null, errs: __errs };
  };
};
// TV output (after jitter buffer + resampling to the TV's rate): analyser instead of the speakers (no feedback into the virtual mic)
const TV_TAP = () => {
  const a = mics[Object.keys(mics)[0]]; if (!a || !a.node) return false;
  if (!window.__an) { window.__an = actx.createAnalyser(); __an.fftSize = 32768; a.node.disconnect(); a.node.connect(__an); }
  const d = new Float32Array(__an.fftSize); __an.getFloatTimeDomainData(d);
  return __tone(d, actx.sampleRate);
};
// phone: errors, getUserMedia calls, every mic packet sent, audio state over time
const PHONE_HOOK = () => {
  if (window.__p) return 'already';
  const P = window.__p = { errs: [], gum: [], gumErr: [], sent: 0, sendT: [], states: [] };
  window.addEventListener('error', (e) => P.errs.push(String(e.message) + ' @' + e.lineno));
  P.clicks = 0; document.addEventListener('click', (e) => { P.clicks++; P.lastClick = (e.target.id || e.target.tagName) + (e.isTrusted ? '' : ' (untrusted)'); }, true);
  window.addEventListener('unhandledrejection', (e) => P.errs.push('rejection: ' + (e.reason && (e.reason.name + ' ' + e.reason.message))));
  const md = navigator.mediaDevices, g = md.getUserMedia.bind(md);
  md.getUserMedia = (c) => { P.gum.push(JSON.stringify(c)); return g(c).catch((e) => { P.gumErr.push(e.name + ': ' + e.message); throw e; }); };
  const os = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (d) { if (this.label === 'mic') { P.sent++; P.sendT.push(performance.now()); if (P.sendT.length > 300) P.sendT.shift(); } return os.apply(this, arguments); };
  setInterval(() => { P.states.push([Math.round(performance.now()), micCtx && micCtx.state, navigator.audioSession && navigator.audioSession.type, !!(pcm && pcm.got), P.sent]); if (P.states.length > 400) P.states.shift(); }, 250);
  return 'ok';
};
const PHONE_SNAP = () => {
  const P = window.__p || {}, t = P.sendT || [], iv = []; for (let i = 1; i < t.length; i++) iv.push(t[i] - t[i - 1]);
  const tr = micStream && micStream.getAudioTracks()[0], keep = micKeep && micKeep.getAudioTracks()[0];
  return { miclink: document.querySelector('#miclink').textContent, status: document.querySelector('#status').textContent, measured: (document.querySelector('#measured') || {}).textContent,
    mic: document.querySelector('#mic').textContent, clicks: P.clicks, lastClick: P.lastClick, ctx: micCtx ? { state: micCtx.state, rate: micCtx.sampleRate, base: micCtx.baseLatency, out: micCtx.outputLatency } : null,
    session: navigator.audioSession ? navigator.audioSession.type : 'n/a', pcm: pcm ? { ok: pcm.ok, got: !!pcm.got } : null, call: !!micCall,
    track: tr ? Object.assign({ state: tr.readyState, muted: tr.muted, label: tr.label }, tr.getSettings()) : keep ? { kept: keep.readyState } : null,
    sent: P.sent, sendIv: iv.length ? { avg: +(iv.reduce((a, b) => a + b, 0) / iv.length).toFixed(2), max: +Math.max.apply(null, iv).toFixed(1) } : null,
    gum: P.gum, gumErr: P.gumErr, errs: P.errs, states: (P.states || []).slice(-12) };
};

async function deployed() { // the live site must serve this checkout's phone + worklet code before we test it
  for (let i = 0; i < 40; i++) {
    const same = await Promise.all(['remote.html', 'mic-worklet.js', 'index.html'].map(async (f) =>
      (await (await fetch(BASE + f + '?v=' + Date.now(), { cache: 'no-store' })).text()) === fs.readFileSync(path.join(__dirname, '../..', f), 'utf8'))).catch(() => [false]);
    if (same.every(Boolean)) return true;
    console.log('live site not updated yet', same); await sleep(15000);
  }
  return false;
}

(async () => {
  check(await deployed(), 'live site serves this commit');
  let tone = null; const playTone = () => { if (TONE && fs.existsSync(TONE)) tone = spawn('afplay', [TONE], { stdio: 'ignore' }); };
  playTone();

  // ---- TV ----
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const tv = await browser.newPage(); const tvErrs = []; tv.on('pageerror', (e) => tvErrs.push(e.message));
  await tv.goto(BASE + '?v=' + Date.now());
  await tv.waitForFunction(() => /Code: \w+/.test(document.querySelector('#code').textContent), null, { timeout: 60000 });
  const code = (await tv.textContent('#code')).replace('Code: ', '').trim();
  await tv.evaluate(TV_HOOK);
  console.log('TV code', code);

  // ---- phone: Mobile Safari on the simulator ----
  const remoteUrl = BASE + 'remote.html?v=' + Date.now() + '#karaoke-tv-' + code;
  let drv = null;
  if (WK) {
    const wb = await require('playwright').webkit.launch();
    const wctx = await wb.newContext(); await wctx.grantPermissions(['microphone']).catch((e) => console.log('grantPermissions:', e.message));
    wk = await wctx.newPage(); wk.on('pageerror', (e) => console.log('phone pageerror', e.message)); wk.on('console', (m) => /error/i.test(m.type()) && console.log('phone console', m.text()));
    await wk.goto(remoteUrl);
  } else {
  // real host addresses (no mDNS names) so the simulator and the TV browser on the same Mac find each other directly
  const caps = { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceType': 'iPhone', 'webkit:WebRTC': { DisableICECandidateFiltering: true } };
  let ses;
  for (const extra of [{ 'safari:deviceUDID': UDID }, { 'safari:deviceUDID': UDID }, {}, { 'safari:deviceUDID': UDID }]) {
    if (!drv || drv.exitCode !== null) { drv = spawn('safaridriver', ['-p', '4444'], { stdio: 'inherit' }); await sleep(5000); } // it can exit after a failed attempt
    try { ses = await wd('POST', '/session', { capabilities: { alwaysMatch: Object.assign({}, caps, extra) } }); break; } catch (e) { console.log('session attempt failed:', String(e).slice(0, 300)); await sleep(5000); }
  }
  if (!ses) throw new Error('no Safari WebDriver session');
  sid = ses.sessionId; report.caps = ses.capabilities; console.log('Safari session', JSON.stringify(ses.capabilities));
  await wd('POST', S('/url'), { url: remoteUrl });
  }
  report.ua = await js(() => navigator.userAgent); console.log(report.ua);
  report.hook = await js(PHONE_HOOK);
  // 'record' is not an AudioSession type in WebKit: does Safari keep it? (the phone page used to ask for it)
  report.recordType = await js(() => { const a = navigator.audioSession; if (!a) return 'n/a'; a.type = 'record'; const t = a.type; a.type = 'auto'; return t; });
  console.log("navigator.audioSession.type after setting 'record':", report.recordType);
  report.supported = await js(() => navigator.mediaDevices.getSupportedConstraints());
  report.features = await js(() => ({ worklet: !!window.AudioWorkletNode, audioSession: !!navigator.audioSession, wakeLock: !!navigator.wakeLock, dc: !!window.RTCDataChannel }));
  console.log('supported constraints', JSON.stringify(report.supported), JSON.stringify(report.features));
  await type('#name', 'iPhone').catch(() => {});
  await js(() => { const n = document.querySelector('#name'); if (!n.value) { n.value = 'iPhone'; n.oninput(); } });
  await js(() => { document.activeElement.blur(); return document.querySelector('#name').value; }).then((v) => console.log('name field:', v)); // hide the keyboard (it covers the mic button)
  for (let i = 0; i < 120 && !/Connected/.test((await js(PHONE_SNAP)).status); i++) await sleep(500);
  check(/Connected/.test((await js(PHONE_SNAP)).status), 'phone connects to the TV over PeerJS', (await js(PHONE_SNAP)).status);
  shot('1-connected');

  // ---- start the mic ----
  await tap('#mic');
  console.log('after mic tap:', JSON.stringify(await js(() => ({ mic: document.querySelector('#mic').textContent, clicks: __p.clicks, last: __p.lastClick, status: document.querySelector('#status').textContent }))));
  const tStart = Date.now();
  let p, t;
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    p = await js(PHONE_SNAP); t = await tv.evaluate(() => __stats());
    report.samples.push({ s: (Date.now() - tStart) / 1000, phone: p, tv: t });
    console.log(`[${i + 1}s] phone: ${p.miclink} | ctx ${JSON.stringify(p.ctx)} session ${p.session} sent ${p.sent} | TV: ${t.perSec}/s rate ${t.rate} raw ${JSON.stringify(t.raw)} buf ${JSON.stringify(t.mic && t.mic.stat)} node ${t.mic && t.mic.node} actx ${t.actx && t.actx.state}`);
  }
  shot('2-mic-live'); await tv.screenshot({ path: OUT + '/tv-mic-live.png' });
  console.log('phone track settings', JSON.stringify(p.track)); console.log('getUserMedia', JSON.stringify(p.gum), JSON.stringify(p.gumErr));
  check(p.gum.length === 1 && !p.gumErr.length, 'one getUserMedia call, first constraints accepted', { gum: p.gum, err: p.gumErr });
  check(p.ctx && p.ctx.state === 'running', 'phone AudioContext (made in the tap) is running', p.ctx);
  check(p.pcm && p.pcm.ok && !p.call, 'phone uses the low-latency path, not the WebRTC call', { pcm: p.pcm, call: p.call });
  check(/Low-latency mic/.test(p.miclink) && !/Compatibility/.test(p.miclink), 'phone shows ✅ Low-latency mic', p.miclink);
  check(t.perSec >= 90 && t.perSec <= 110, 'TV receives ~100 packets/s', t.perSec);
  check(Math.abs(t.ms - 10) < 0.5, '10 ms packets', { samples: t.samplesPerPacket, rate: t.rate });
  check(p.ctx && t.rate === Math.round(p.ctx.rate / 10) * 10, 'rate header matches the phone AudioContext rate', { header: t.rate, phone: p.ctx && p.ctx.rate });
  check(t.badgeShown && /1 phone mic live/.test(t.badge), 'TV shows the mic badge', t.badge);
  check(!p.errs.length && !t.errs.length && !tvErrs.length, 'no JS errors on phone or TV', { phone: p.errs, tv: t.errs.concat(tvErrs) });
  check(p.track && p.track.echoCancellation === false, 'iOS reports echoCancellation off (no call-style processing)', p.track);
  const sess = report.samples.map((s) => s.phone.session).filter((v, i, a) => a.indexOf(v) === i);
  report.sessionTimeline = sess; console.log('audio session over time', sess);
  const tonePlaying = !!tone;
  const outTone = await tv.evaluate(TV_TAP); await sleep(1500); const outTone2 = await tv.evaluate(TV_TAP);
  report.tone = { raw: t.raw, tvOut: outTone2 };
  console.log('tone received (raw)', JSON.stringify(t.raw), 'TV output', JSON.stringify(outTone2));
  // the simulator's Safari captures WebKit's mock mic (beeps), not the Mac's input: no tone check there
  if (p.track && /Mock/.test(p.track.label)) console.log('phone mic is the simulator mock device (' + p.track.label + '): tone check skipped, level ' + JSON.stringify(t.raw));
  else if (tonePlaying && t.raw.rms > 0.001) {
    check(Math.abs(t.raw.hz - 440) < 5, 'tone frequency right in the received samples (header rate correct)', t.raw);
    check(Math.abs(outTone2.hz - 440) < 5, 'tone frequency right after the TV resamples to ' + (t.actx && t.actx.rate) + ' Hz', outTone2);
  } else if (TONE) check(false, 'virtual mic gives signal (else only the pipeline is tested)', { tonePlaying, raw: t.raw });
  check(t.mic && t.mic.stat && t.mic.stat.ms < 60, 'TV jitter buffer under 60 ms', t.mic && t.mic.stat);
  report.delayText = (p.miclink.match(/about (\d+) ms delay/) || [])[1];

  // ---- stop / start: same mic, no new getUserMedia ----
  await tap('#mic'); await sleep(1500);
  const n1 = (await tv.evaluate(() => __stats())).packets; await sleep(1000);
  const n2 = (await tv.evaluate(() => __stats())).packets;
  check(n2 === n1, 'stop: packets stop', { n1, n2 });
  await tap('#mic');
  for (let i = 0; i < 10; i++) { await sleep(1000); p = await js(PHONE_SNAP); if (p.pcm && p.pcm.ok) break; }
  await sleep(2000); p = await js(PHONE_SNAP); t = await tv.evaluate(() => __stats());
  check(p.gum.length === 1, 'restart reuses the open mic (no new getUserMedia)', p.gum.length);
  check(t.perSec >= 90 && /Low-latency mic/.test(p.miclink), 'restart: low-latency again, ~100 packets/s', { perSec: t.perSec, miclink: p.miclink });

  // ---- delay measuring (TV click -> Mac output -> virtual mic -> simulator -> TV), tone off, mic volume 0 ----
  if (tone) { tone.kill(); tone = null; }
  await js(() => { const s = document.querySelector('#micvol'); s.value = 0; s.oninput(); });
  await sleep(1000); await tap('#measure').catch((e) => console.log('measure tap:', String(e).slice(0, 200))); await sleep(5000);
  p = await js(PHONE_SNAP); report.measured = p.measured; console.log('measure:', p.measured);

  // ---- app switch: iOS suspends audio; coming back must recover ----
  playTone();
  await js(() => { const s = document.querySelector('#micvol'); s.value = 100; s.oninput(); });
  if (!WK) try {
    const rate = async () => { const a = (await tv.evaluate(() => __stats())).packets; await sleep(1000); return (await tv.evaluate(() => __stats())).packets - a; };
    report.switchRates = { before: await rate() };
    execSync(`xcrun simctl launch ${UDID} com.apple.Preferences`); await sleep(3000);
    report.switchRates.away = await rate();
    execSync(`xcrun simctl launch ${UDID} com.apple.mobilesafari`); await sleep(3000);
    report.switchRates.back = await rate(); await sleep(3000); report.switchRates.back6s = await rate();
    console.log('TV packets/s around an app switch:', JSON.stringify(report.switchRates));
    p = await js(PHONE_SNAP); report.afterSwitch = p;
    console.log('after app switch:', JSON.stringify({ miclink: p.miclink, mic: p.mic, ctx: p.ctx, track: p.track && p.track.state, kept: p.track && p.track.kept }));
    if (!/live/.test(p.mic)) { await tap('#mic'); await sleep(4000); p = await js(PHONE_SNAP); }
    else if (!(p.ctx && p.ctx.state === 'running')) { await tap('#name'); await sleep(3000); p = await js(PHONE_SNAP); }
    const a = (await tv.evaluate(() => __stats())).packets; await sleep(1000); const b = (await tv.evaluate(() => __stats())).packets;
    // informational: the WebDriver session (and its page) ends when Safari goes to the background
    console.log(b - a >= 80 && /Low-latency/.test(p.miclink) ? 'mic works again after switching apps and back' : 'app switch: no recovery seen (automation page)', { perSec: b - a, miclink: p.miclink, gum: p.gum.length, ctx: p.ctx });
  } catch (e) { console.log('app switch: automation session ended (' + String(e).slice(0, 120) + ')'); }
  shot('3-end');

  report.final = { phone: await js(PHONE_SNAP).catch(() => null), tv: await tv.evaluate(() => __stats()) };
  save();
  const failed = report.checks.filter((c) => !c.ok);
  console.log(`\n${report.checks.length - failed.length}/${report.checks.length} checks passed`);
  if (drv) { await wd('DELETE', S('')).catch(() => {}); drv.kill(); } if (tone) tone.kill(); await browser.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); report.fatal = String(e.stack || e); save(); process.exit(2); });
