// Drives the TV page over Chrome DevTools Protocol and reports what YouTube does with each video.
// usage: node cdp.js <port> <outdir>   env: VIDS="id id ..", SHOT="adb exec-out screencap -p" (optional real-screen shots)
const fs = require('fs'), cp = require('child_process');
const [port, out] = process.argv.slice(2);
const VIDS = (process.env.VIDS || 'M7lc1UVf-VE fJ9rUzIMcZQ').split(/\s+/).filter(Boolean);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); console.log(s); fs.appendFileSync(out + '/report.txt', s + '\n'); };

let ws, id = 0;
const urls = new Map(), pend = new Map(), ctx = new Map(), playerReqs = new Map();
const send = (method, params = {}, sessionId) => new Promise(r => {
  const i = ++id; pend.set(i, r); ws.send(JSON.stringify(sessionId ? { id: i, method, params, sessionId } : { id: i, method, params }));
  setTimeout(() => { if (pend.has(i)) { pend.delete(i); r({ error: 'timeout ' + method }); } }, 20000);
});
const ev = async (expression, contextId, sessionId) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, contextId }, sessionId);
  return r.result ? (r.result.exceptionDetails ? 'EXC ' + JSON.stringify(r.result.exceptionDetails.exception || r.result.exceptionDetails.text) : r.result.result.value) : r.error;
};
const yt = /youtube(-nocookie)?\.com|googlevideo/;

function onEvent(d) {
  const p = d.params || {}, s = d.sessionId;
  switch (d.method) {
    case 'Runtime.executionContextCreated': ctx.set((s || '') + ':' + p.context.id, { id: p.context.id, origin: p.context.origin, s }); break;
    case 'Runtime.executionContextsCleared': for (const k of [...ctx.keys()]) if (k.startsWith((s || '') + ':')) ctx.delete(k); break;
    case 'Runtime.executionContextDestroyed': ctx.delete((s || '') + ':' + p.executionContextId); break;
    case 'Runtime.consoleAPICalled': log('console.' + p.type, p.args.map(a => a.value !== undefined ? a.value : a.description).join(' ').slice(0, 400)); break;
    case 'Runtime.exceptionThrown': log('exception', (p.exceptionDetails.exception || {}).description || p.exceptionDetails.text); break;
    case 'Log.entryAdded': log('log.' + p.entry.level, p.entry.text.slice(0, 300), p.entry.url || ''); break;
    case 'Network.requestWillBeSent':
      urls.set(p.requestId, p.request.url);
      if (/\/embed\/|youtubei\/v1\/player|iframe_api|www-widgetapi/.test(p.request.url)) log('REQ', p.request.method, p.request.url.slice(0, 160), 'Referer=' + (p.request.headers.Referer || p.request.headers.referer || '-'));
      break;
    case 'Network.requestWillBeSentExtraInfo': {
      const h = p.headers || {}, xr = h['X-Requested-With'] || h['x-requested-with'];
      if (/\/embed\/|youtubei\/v1\/player/.test(urls.get(p.requestId) || '')) log('REQ-HDR', 'X-Requested-With=' + (xr || '-'), 'Referer=' + (h.Referer || h.referer || '-'), 'UA=' + (h['User-Agent'] || h['user-agent'] || '-').slice(0, 140));
      break;
    }
    case 'Network.responseReceived':
      if (/youtubei\/v1\/player/.test(p.response.url)) playerReqs.set(p.requestId, s);
      if (/\/embed\/|youtubei\/v1\/player/.test(p.response.url) || (yt.test(p.response.url) && p.response.status >= 400)) log('RESP', p.response.status, p.response.url.slice(0, 160));
      break;
    case 'Network.loadingFinished':
      if (playerReqs.has(p.requestId)) send('Network.getResponseBody', { requestId: p.requestId }, playerReqs.get(p.requestId)).then(r => {
        try { const b = r.result.base64Encoded ? Buffer.from(r.result.body, 'base64').toString() : r.result.body, j = JSON.parse(b);
          log('PLAYER-API playabilityStatus', JSON.stringify(j.playabilityStatus).slice(0, 1500), 'formats=' + ((j.streamingData || {}).adaptiveFormats || []).length);
        } catch (e) { log('PLAYER-API body unreadable', String(e).slice(0, 100)); }
      });
      break;
    case 'Network.loadingFailed': if (p.errorText && !/ERR_ABORTED/.test(p.errorText)) log('NETFAIL', p.errorText, (urls.get(p.requestId) || '').slice(0, 100), p.blockedReason || '', p.corsErrorStatus ? JSON.stringify(p.corsErrorStatus) : ''); break;
    case 'Target.attachedToTarget': // desktop Chrome puts the YouTube iframe in its own process
      log('attached', p.targetInfo.type, p.targetInfo.url.slice(0, 100));
      for (const m of ['Runtime.enable', 'Network.enable', 'Log.enable']) send(m, {}, p.sessionId);
      send('Runtime.runIfWaitingForDebugger', {}, p.sessionId);
      break;
  }
}

let shotN = 0;
async function shot(name) {
  const f = `${out}/${String(++shotN).padStart(2, '0')}-${name}`;
  if (process.env.SHOT) try { fs.writeFileSync(f + '.png', cp.execSync(process.env.SHOT, { maxBuffer: 1 << 26 })); return; } catch (e) { log('screencap failed', String(e).slice(0, 100)); }
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.result) fs.writeFileSync(f + '.png', Buffer.from(r.result.data, 'base64'));
}

async function ytFrames(what) { // look inside the YouTube iframe: its error screen says why in words
  for (const c of ctx.values()) if (yt.test(c.origin || '')) log('IFRAME', c.origin, await ev(what, c.id, c.s));
}

async function ready() {
  for (let i = 0; i < 45; i++) { if (await ev('!!(window.player && player.loadVideoById)') === true) break; await sleep(2000); }
  log('player ready:', await ev('!!(window.player && player.loadVideoById)'));
  await ev("if(window.player&&player.addEventListener&&window.__h!==player){window.__h=player;window.__errs=[];window.__st=[];player.addEventListener('onError',function(e){__errs.push(e.data)});player.addEventListener('onStateChange',function(e){__st.push(e.data)});}");
}

async function play(v, tag) {
  log(`\n=== ${tag} video ${v} ===`);
  // real app path: add() -> 5 s "Next up" splash -> start() -> loadVideoById
  await ev(`window.__errs=[];window.__st=[];fails=0;held=false;queue.length=0;now=null;add({id:${JSON.stringify(v)},title:'test ${v}',singer:'x'});'ok'`);
  let res = 'TIMEOUT', errAt = -1;
  for (let t = 0; t < 50; t += 3) {
    await sleep(3000);
    const st = await ev("JSON.stringify({state:player.getPlayerState&&player.getPlayerState(),time:player.getCurrentTime&&Math.round(player.getCurrentTime()*10)/10,errs:__errs,states:__st,toast:(document.querySelector('#toast')||{}).textContent})");
    log(`t=${t + 3}s`, st);
    let o = {}; try { o = JSON.parse(st); } catch (e) {}
    if (o.state === 1 && o.time > 5) { res = 'PLAYING t=' + o.time; break; }
    if (o.errs && o.errs.length) { res = 'ERROR ' + o.errs.join(','); if (errAt < 0) errAt = t; else if (t - errAt >= 3) break; }
  }
  await ytFrames("JSON.stringify({url:location.href.slice(0,120),err:(document.querySelector('.ytp-error')||{}).innerText||'',cookies:document.cookie.split(';').map(function(c){return c.split('=')[0].trim()}).join(',')})");
  await shot(`${tag}-${v}`);
  log(`RESULT ${tag} ${v}: ${res}`);
  return res;
}

async function variantUA(name, ua, results) {
  log(`\n### variant ${name}`, ua);
  await send('Network.setUserAgentOverride', { userAgent: ua });
  await send('Page.reload', { ignoreCache: true }); await sleep(8000); await ready();
  for (const v of VIDS.slice(0, 3)) results.push(`${name} ${v}: ${await play(v, name)}`);
}

(async () => {
  const list = await (await fetch(`http://localhost:${port}/json`)).json();
  log('targets', list.map(t => [t.type, t.url]));
  const t = list.find(t => t.type === 'page' && /github\.io/.test(t.url)) || list.find(t => t.type === 'page');
  ws = new WebSocket(t.webSocketDebuggerUrl.replace(/ws:\/\/[^/]+/, 'ws://localhost:' + port));
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } else if (d.method) onEvent(d); };
  for (const m of ['Runtime.enable', 'Network.enable', 'Log.enable', 'Page.enable']) await send(m);
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  // reload so the network log covers the YouTube player loading from scratch
  await send('Page.reload', { ignoreCache: true }); await sleep(8000);
  log('version', await send('Browser.getVersion'));
  const ua = await ev('navigator.userAgent');
  log('userAgent', ua, '| page cookies:', await ev('document.cookie.length'), '| referrer meta:', await ev("(document.querySelector('meta[name=referrer]')||{}).content"));
  await ready();
  const ck = await send('Network.getAllCookies');
  log('youtube cookies', ((ck.result || {}).cookies || []).filter(c => /youtube|google/.test(c.domain)).map(c => c.domain + ':' + c.name));
  // the fix: search results are checked with YouTube's oEmbed (CORS) so owner-blocked songs (Sing King: MTabotfLZh0) never reach the queue
  log('embeddable() check', await ev("typeof embeddable==='function'?embeddable([{id:'MTabotfLZh0'},{id:'S9jEfJfzpx8'},{id:'M7lc1UVf-VE'}]).then(function(l){return l.map(function(s){return s.id}).join(',')}):'no embeddable() on page yet'"));
  log('search() check', await ev("search('perfect ed sheeran').then(function(l){return l.slice(0,8).map(function(s){return s.id+' '+s.title}).join(' | ')},function(e){return 'ERR '+e.message})"));
  log('home screen songs', await ev("[].map.call(document.querySelectorAll('#results .card'),function(b){return b.textContent.slice(0,50)}).join(' | ')||document.querySelector('#results').textContent"));
  const results = [];
  for (const v of VIDS) results.push(`app ${v}: ${await play(v, 'app')}`);

  // variant: YouTube's privacy host (fixed error 153 for some sites) — same page, player rebuilt with host set
  log('\n### variant nocookie-host');
  log(await ev("(function(){var P=YT.Player;try{player.destroy()}catch(e){}if(!document.getElementById('yt')){var d=document.createElement('div');d.id='yt';document.getElementById('player').insertBefore(d,document.getElementById('player').firstChild)}YT.Player=function(i,o){o.host='https://www.youtube-nocookie.com';return new P(i,o)};onYouTubeIframeAPIReady();YT.Player=P;return 'rebuilt'})()"));
  await sleep(5000); await ready();
  for (const v of VIDS.slice(0, 3)) results.push(`nocookie ${v}: ${await play(v, 'nocookie')}`);

  if (/Android/.test(ua)) {
    const cv = (ua.match(/Chrome\/[\d.]+/) || ['Chrome/120.0.0.0'])[0];
    // what Chrome on an ordinary phone sends (a TV build name or "; wv" may be what YouTube refuses)
    await variantUA('phoneUA', `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) ${cv} Mobile Safari/537.36`, results);
    // the WebView's stock user agent, as the app shipped before the UA change
    if (!/; wv\)/.test(ua)) await variantUA('stockUA', ua.replace(/\) AppleWebKit/, '; wv) AppleWebKit').replace(/ Chrome\//, ' Version/4.0 Chrome/'), results);
  }
  log('\nSUMMARY\n' + results.join('\n'));
  process.exit(0);
})().catch(e => { log('FATAL', String(e && e.stack || e)); process.exit(1); });
