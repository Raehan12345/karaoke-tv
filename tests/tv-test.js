// Virtual TV test. Run from the repo root: node tests/tv-test.js [screenshot-dir]
// Serves the app over http, fakes YouTube's player, the PeerJS phone link and the network,
// then drives the TV with remote-control key presses (arrows / OK / Back) at 1080p and 720p.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');

const ROOT = path.join(__dirname, '..');
const shots = process.argv[2];

// ---- fakes injected in place of third-party scripts ----
const FAKE_PEER = `
window.__peers = [];
function Emitter() {} Emitter.prototype.on = function (e, f) { (this.h = this.h || {}); (this.h[e] = this.h[e] || []).push(f); return this; };
Emitter.prototype.emit = function (e, a) { ((this.h || {})[e] || []).forEach(function (f) { f(a); }); };
function Conn() { var c = this; c.open = false; c.sent = []; setTimeout(function () { c.open = true; c.emit('open'); }, 5); }
Conn.prototype = new Emitter(); Conn.prototype.send = function (m) { this.sent.push(JSON.parse(JSON.stringify(m))); };
function Peer(id) { var p = this; __peers.push(p); setTimeout(function () { p.emit('open', id || 'phone'); }, 5); }
Peer.prototype = new Emitter(); Peer.prototype.destroy = function () {}; Peer.prototype.reconnect = function () {};
Peer.prototype.call = function (id, st) { var c = new Conn(); c.stream = st; c.close = function () { this.closed = true; this.emit('close'); }; window.__call = c; return c; };
Peer.prototype.connect = function (id) { window.__connectedTo = id; return (window.__phoneConn = new Conn()); };
window.Conn = Conn;`;
const FAKE_YT = `
window.YT = { Player: function (el, o) {
  var p = this; window.__yt = p; p.loaded = []; p.state = -1;
  p.loadVideoById = function (id) { p.loaded.push(id); p.state = 1; };
  p.stopVideo = function () { p.state = 5; }; p.pauseVideo = function () { p.state = 2; }; p.playVideo = function () { p.state = 1; };
  p.getPlayerState = function () { return p.state; };
  p.end = function () { o.events.onStateChange({ data: 0 }); }; p.fail = function (code) { o.events.onError({ data: code || 100 }); };
  setTimeout(function () { o.events.onReady(); }, 0);
} };
setTimeout(function () { onYouTubeIframeAPIReady(); }, 0);`;

// fake catalog: 30 English artists (artist N has 31-N songs), 1 Mandarin artist, some genres
const vid = (i) => ('v' + String(i).padStart(10, '0'));
const songs = []; let n = 0;
for (let a = 1; a <= 30; a++) for (let k = 0; k < 31 - a; k++) songs.push([vid(n++), 'Artist ' + a, 'Song ' + a + '-' + k, 'English']);
for (let k = 0; k < 5; k++) songs.push([vid(n++), '周杰伦 Jay Chou', '晴天 ' + k, 'Mandarin']);
songs.push([vid(n++), 'Ed Sheeran', 'Perfect', 'English']);
songs.push([vid(n++), 'Constructor', 'Proto Song', 'English'], null, ['bad"id', 'X', 'Y', 'English']); // inherited-key artist + malformed rows
const CATALOG = { updated: '2026-12-24', songs, genres: { 'artist 1': 'Rock', 'artist 2': 'Rock', 'artist 3': 'Pop', '周杰伦 jay chou': 'C-Pop' } };

function serve() {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      const f = path.join(ROOT, decodeURIComponent(req.url.split(/[?#]/)[0]));
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); return rsp.end(); }
      rsp.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }); rsp.end(fs.readFileSync(f));
    }).listen(0, () => res(srv));
  });
}

async function newPage(browser, base, { width, height, catalog }) {
  const p = await browser.newPage({ viewport: { width, height } });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.errs = errs;
  await p.route('**/*', (r) => {
    const u = r.request().url();
    if (u.startsWith(base)) {
      if (u.endsWith('/catalog.json')) return catalog ? r.fulfill({ json: CATALOG }) : r.fulfill({ status: 404, body: '' });
      return r.continue();
    }
    if (u.includes('peerjs')) return r.fulfill({ body: FAKE_PEER, contentType: 'text/javascript' });
    if (u.includes('youtube.com/iframe_api')) return r.fulfill({ body: FAKE_YT, contentType: 'text/javascript' });
    if (u.includes('instances.json')) return r.fulfill({ json: [['dead.test', { type: 'https', api: true, cors: true }], ['inv.test', { type: 'https', api: true, cors: true }]] });
    if (u.includes('dead.test')) return r.fulfill({ status: 500, body: 'down' });
    if (u.includes('inv.test/api/v1/search') && u.includes('nothingfound')) return r.fulfill({ json: [] });
    if (u.includes('inv.test/api/v1/search')) return r.fulfill({ json: [{ type: 'video', videoId: 'blockedVid1', title: 'Blocked Song (Karaoke)' }, { type: 'video', videoId: 'onlineVid01', title: 'Online Song (Karaoke)' }] });
    if (u.includes('youtube.com/oembed')) return r.fulfill(u.includes('blockedVid1') ? { status: 401, body: 'Unauthorized' } : { json: {} });
    if (/fonts\.(googleapis|gstatic)/.test(u)) return r.continue();
    return r.fulfill({ status: 404, body: '' }); // QR images, thumbnails: not needed
  });
  return p;
}
const ev = (p, f, a) => p.evaluate(f, a);
const focused = (p) => ev(p, () => document.activeElement.textContent.trim().slice(0, 40));
const keys = async (p, ...ks) => { for (const k of ks) await p.keyboard.press(k); };

(async () => {
  const srv = await serve(); const base = 'http://localhost:' + srv.address().port;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let checks = 0; const ok = (c, msg) => { assert.ok(c, msg); checks++; console.log('  ✓ ' + msg); };

  for (const [width, height] of [[1920, 1080], [1280, 720]]) {
    console.log(`TV ${width}x${height} with catalog`);
    const p = await newPage(browser, base, { width, height, catalog: true });
    await p.goto(base + '/index.html');
    await p.waitForSelector('.artist');
    ok((await p.textContent('#heading')) === 'Popular artists', 'home shows Popular artists');
    ok((await p.textContent('.artist')).includes('Artist 1') && (await p.textContent('.artist')).includes('30 songs'), 'most popular artist first, with song count');
    ok(await ev(p, () => document.querySelectorAll('#langs button').length === 3), 'language chips: All / English / Mandarin');

    // D-pad from search box down to the first artist, OK opens their songs
    await keys(p, 'ArrowDown'); ok(await ev(p, () => document.activeElement.parentNode.id === 'cats'), 'Down from search lands on the genre chips');
    for (let i = 0; i < 4 && !(await ev(p, () => document.activeElement.classList.contains('artist'))); i++) await keys(p, 'ArrowDown');
    ok(await ev(p, () => document.activeElement.classList.contains('artist')), 'D-pad reaches the artist grid');
    await keys(p, 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft'); const f0 = await focused(p);
    ok(f0.includes('Artist 1') || f0.includes('Artist 5'), 'Left walks to the first column (got: ' + f0 + ')');
    await keys(p, 'ArrowUp'); ok(await ev(p, () => document.activeElement.parentNode.id === 'langs'), 'Up from the grid lands on the language chips'); await keys(p, 'ArrowDown'); const fa = await focused(p);
    ok(fa.includes('Artist 1'), 'Up to the chips and back Down lands on the first artist (got: ' + fa + ')');
    await keys(p, 'ArrowRight'); ok((await focused(p)).includes('Artist 2'), 'Right moves to next artist');
    await keys(p, 'ArrowLeft', 'Enter');
    ok((await p.textContent('#heading')) === 'Artist 1' && (await p.locator('.card').count()) === 30, 'OK on artist shows their 30 songs');
    ok(await ev(p, () => document.activeElement.classList.contains('card')), 'focus moves into the song list');

    // pick a song: splash countdown -> player
    await keys(p, 'Enter');
    ok(await ev(p, () => document.querySelector('#splash').className === 'on'), 'Next-up countdown shows');
    ok((await p.textContent('#spSong')).includes('Song 1-0'), 'countdown shows the song');
    await p.waitForTimeout(5600);
    ok(await ev(p, () => document.querySelector('#splash').className === '' && __yt.loaded[0] === 'v0000000000'), 'countdown ends by itself and the video starts');
    await keys(p, 'Enter'); ok(await ev(p, () => __yt.state === 1), 'OK right after the song starts does not pause (double-press guard)');
    await p.waitForTimeout(1600); await keys(p, 'Enter'); ok(await ev(p, () => __yt.state === 2), 'OK pauses'); await keys(p, 'Enter'); ok(await ev(p, () => __yt.state === 1), 'OK resumes');
    await keys(p, 'Escape'); ok(await ev(p, () => document.querySelector('#player').className === 'on mini'), 'Back shrinks the player so you can browse');

    // queue two more, song end auto-advances, broken video auto-skips
    await ev(p, () => { document.querySelectorAll('.card')[1].click(); document.querySelectorAll('.card')[2].click(); });
    ok(await ev(p, () => queue.length === 2), 'two songs queued');
    await ev(p, () => __yt.end());
    ok(await ev(p, () => now.song === 'Song 1-1' && document.querySelector('#splash').className === 'on'), 'song end -> next singer countdown');
    await keys(p, 'Enter'); await ev(p, () => __yt.fail());
    ok(await ev(p, () => now.song === 'Song 1-2'), 'unplayable (removed) video is skipped automatically');
    await keys(p, 'Enter'); await ev(p, () => __yt.end());
    ok(await ev(p, () => now === null && document.querySelector('#player').className === ''), 'queue empty -> back to browsing');

    // language + genre filters
    await ev(p, () => document.querySelector('#cats button').click());
    await ev(p, () => [...document.querySelectorAll('#langs button')].find((b) => b.textContent === 'Mandarin').click());
    ok(await ev(p, () => document.querySelectorAll('.artist').length === 1 && document.querySelector('#heading').textContent === 'Popular artists · Mandarin'), 'Mandarin filter shows only Mandarin artists');
    await ev(p, () => [...document.querySelectorAll('#langs button')].find((b) => b.textContent === 'All languages').click());
    ok(await ev(p, () => [...document.querySelectorAll('#cats button')].map((b) => b.textContent).join() === 'My favourites,Popular artists,Rock,Pop,C-Pop,Party games,Party stats'), 'genre chips come from the catalog, biggest first, after My favourites');
    await ev(p, () => document.querySelector('#cats button').click());
    ok(await ev(p, () => document.querySelector('#heading').textContent === 'My favourites' && document.querySelectorAll('.card').length === 3 && document.querySelector('.card b').textContent === 'Song 1-2'), 'My favourites lists songs sung on this TV (ties: most recent first)');
    await p.reload(); await p.waitForSelector('.artist');
    ok(await ev(p, () => document.querySelector('#cats button').textContent === 'My favourites'), 'favourites survive an app restart');
    await ev(p, () => { localStorage.sung = 'broken{'; buildChips(); });
    ok(await ev(p, () => document.querySelector('#cats button').textContent === 'Popular artists'), 'corrupt saved data is ignored, no crash');
    await ev(p, () => [...document.querySelectorAll('#cats button')].find((b) => b.textContent === 'Rock').click());
    ok(await ev(p, () => document.querySelectorAll('.card').length === 6), 'Rock shows max 3 songs per artist (variety)');

    // search: catalog first, online fallback (skipping a dead server)
    await p.fill('#q', 'perfect'); await p.focus('#q'); await keys(p, 'Enter');
    await p.waitForFunction(() => document.querySelectorAll('.card').length === 1);
    ok((await p.textContent('.card')).includes('Ed Sheeran'), 'search finds catalog songs instantly');
    await p.fill('#q', '周杰倫'); await keys(p, 'Enter');
    await p.waitForFunction(() => document.querySelectorAll('.card').length === 5);
    ok(true, 'Traditional Chinese search (周杰倫) finds Simplified catalog entries (周杰伦)');
    await p.fill('#q', 'nothingfound'); await keys(p, 'Enter');
    await p.waitForFunction(() => /No songs/.test(document.querySelector('#results').textContent));
    ok(!/unavailable/i.test(await p.textContent('#results')), 'a search with no matches says so, not "search unavailable"');
    await p.fill('#q', 'zzz unknown'); await keys(p, 'Enter');
    await p.waitForFunction(() => (document.querySelector('.card') || {}).textContent === 'Online Song (Karaoke)');
    ok(true, 'unknown song falls back to online search, skipping a dead server');
    ok(await ev(p, () => document.querySelectorAll('.card').length === 1), 'videos whose owner blocks embedding (oEmbed 401) are not offered');

    // phone remote protocol (fake PeerJS connection)
    await ev(p, () => { window.__c = new Conn(); __peers[0].emit('connection', __c); });
    await p.waitForTimeout(30);
    ok(await ev(p, () => __c.sent.some((m) => m.t === 'state')), 'TV sends queue state when a phone connects');
    await ev(p, () => __c.emit('data', { t: 'add', song: { id: 'abcdefghijk', title: 'Phone pick', singer: 'Raehan' } }));
    ok((await p.textContent('#spSinger')) === 'Raehan', 'song added from phone shows the singer name');
    await ev(p, () => __c.emit('data', { t: 'add', song: { id: '<img onerror=alert(1)>', title: 'x' } }));
    await ev(p, () => __c.emit('data', { t: 'add' }));
    ok(await ev(p, () => queue.length === 0), 'bad phone messages are ignored');
    await ev(p, () => __c.emit('data', { t: 'artists' })); await p.waitForTimeout(20);
    ok(await ev(p, () => __c.sent.some((m) => m.t === 'artists' && m.list[0].name === 'Artist 1')), 'phone gets the popular artists list');
    await ev(p, () => __c.emit('data', { t: 'search', q: 'jay chou' })); await p.waitForTimeout(20);
    ok(await ev(p, () => __c.sent.some((m) => m.t === 'results' && m.list.length === 5)), 'phone search uses the catalog');
    await ev(p, () => __c.emit('data', { t: 'skip' }));
    ok(await ev(p, () => now === null), 'phone skip works');
    ok(await ev(p, () => document.querySelector('#splash').className === ''), 'skipping the last song during its countdown closes the countdown');

    // duplicates, Back safety, hold during countdown
    await ev(p, () => { __c.emit('data', { t: 'add', song: { id: 'dupdupdup01', title: 'Dup' } }); __c.emit('data', { t: 'add', song: { id: 'dupdupdup01', title: 'Dup' } }); });
    ok(await ev(p, () => (now && now.id === 'dupdupdup01') && !queue.some((x) => x.id === 'dupdupdup01') && /Already in the queue/.test(document.querySelector('#toast').textContent)), 'the same song cannot be queued twice');
    ok(await ev(p, () => document.querySelector('#splash').className === 'on'), 'countdown is showing');
    await keys(p, 'Escape');
    ok(await ev(p, () => now === null && queue[0].id === 'dupdupdup01' && document.querySelector('#splash').className === '' && document.querySelector('#nowBtn').textContent.includes('Start next song')), 'Back during the countdown puts the song on hold, first in line');
    await ev(p, () => __c.emit('data', { t: 'add', song: { id: 'heldheld001', title: 'Held' } }));
    await ev(p, () => __c.emit('data', { t: 'skip', name: 'Mei' }));
    ok(await ev(p, () => now === null && queue.length === 2 && document.querySelector('#splash').className === ''), 'on hold: a phone adding or skipping does not restart the queue');
    await ev(p, () => queue.pop());
    await ev(p, () => document.querySelector('#nowBtn').click());
    ok(await ev(p, () => now && now.id === 'dupdupdup01' && document.querySelector('#splash').className === 'on'), '"Start next song" resumes the queue');
    await keys(p, 'Enter'); await keys(p, 'Escape');
    ok(await ev(p, () => document.querySelector('#player').className === 'on mini' && document.querySelector('aside').style.paddingBottom === '15vw'), 'mini player keeps the Up next list clear');
    ok(await ev(p, () => tvBack() === true && /Back again to exit/.test(document.querySelector('#toast').textContent)), 'Back while a song plays only warns, does not exit');
    ok(await ev(p, () => tvBack() === false), 'a second Back within 3 s really exits');
    // owner blocks embedding (150): same singer gets another upload of the same song instead of a skip
    await ev(p, () => { while (now) next(); held = false; add({ id: 'blockedVid1', artist: 'Ed Sheeran', song: 'Perfect', title: 'Ed Sheeran \u2013 Perfect', singer: 'Mei' }); document.querySelector('#splash').className = ''; __yt.fail(150); });
    await p.waitForFunction(() => now && now.alt, null, { timeout: 10000 }).catch(() => {});
    ok(await ev(p, () => now && now.alt && now.id !== 'blockedVid1' && now.singer === 'Mei' && blocked.blockedVid1 === 1), 'blocked video (150): plays another version for the same singer and remembers the blocked one');
    ok(await ev(p, () => { showResults([{ id: 'blockedVid1', artist: 'A', song: 'B', title: 'A - B' }, { id: 'okokokokok1', artist: 'C', song: 'D', title: 'C - D' }]); return true; }));
    await p.waitForTimeout(300);
    ok(await ev(p, () => { const c = document.querySelectorAll('#results .card'); return c[0].style.display === 'none' && c[1].style.display !== 'none'; }), 'browse views hide songs whose owner blocks TV playback');
    await ev(p, () => { while (now) next(); fails = 0; ['fff00000001', 'fff00000002', 'fff00000003', 'fff00000004'].forEach((id) => add({ id, title: id })); });
    for (let i = 0; i < 3; i++) { await ev(p, () => { document.querySelector('#splash').className = ''; __yt.fail(5); }); }
    ok(await ev(p, () => now === null && queue.length === 2 && /won.t play on this TV.*code 5/.test(document.querySelector('#toast').textContent)), '3 failed videos in a row: stop with the error code, keep the rest of the queue');
    await ev(p, () => { queue.length = 0; held = false; render(); });
    await ev(p, () => tvPause());
    ok(await ev(p, () => __yt.state === 2), 'leaving the Android app (Home) pauses the song');
    ok(await ev(p, () => { tvResume(); return true; }), 'coming back to the app does not crash');
    await ev(p, () => { while (now) next(); });

    // fair rotation: Raehan queues 3, then Mei queues 1 -> Mei sings 2nd, not 4th
    await ev(p, () => { ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3'].forEach((id) => __c.emit('data', { t: 'add', song: { id, title: id, singer: 'Raehan' } })); __c.emit('data', { t: 'add', song: { id: 'bbbbbbbbbb1', title: 'b', singer: 'Mei' } }); });
    ok(await ev(p, () => [now.singer].concat(queue.map((q) => q.singer)).join() === 'Raehan,Mei,Raehan,Raehan'), 'fair rotation lets a new singer in before someone\'s 2nd song');
    await ev(p, () => { while (now) next(); });

    // phone mic: a WebRTC call arrives, TV plays it, shows the badge, volume follows the phone
    await ev(p, () => {
      const ac = new AudioContext(), osc = ac.createOscillator(), dst = ac.createMediaStreamDestination(); osc.connect(dst); osc.start();
      window.__mc = new Conn(); __mc.peer = __c.peer = 'phone-1'; __mc.answer = () => { __mc.answered = true; }; __mc.peerConnection = { getReceivers: () => [] };
      __peers[0].emit('call', __mc); __mc.emit('stream', dst.stream);
    });
    ok(await ev(p, () => __mc.answered && mics['phone-1'] && mics['phone-1'].srcObject && document.querySelector('#mics').textContent === '1 phone mic live'), 'phone mic call is answered and played on the TV');
    await ev(p, () => __c.emit('data', { t: 'micvol', v: 0.2 }));
    ok(await ev(p, () => !!mics['phone-1'].fx && mics['phone-1'].muted === false && mics['phone-1'].fx.out.gain.value === 0 && Math.abs(mics['phone-1'].volume - 0.8) < 0.01), 'no effect: mic plays on the direct (fastest) path at the slider volume x4 boost, chain silent');
    await ev(p, () => __c.emit('data', { t: 'micfx', fx: 'stadium' }));
    ok(await ev(p, () => Math.abs(mics['phone-1'].fx.echo.gain.value - 0.35) < 0.01 && Math.abs(mics['phone-1'].fx.rev.gain.value - 0.9) < 0.01), 'Stadium effect turns on echo + reverb');
    ok(await ev(p, () => mics['phone-1'].muted === true && Math.abs(mics['phone-1'].fx.out.gain.value - 0.8) < 0.01), 'with an effect the sound comes from the effects chain at the slider volume');
    await ev(p, () => __c.emit('data', { t: 'micfx', fx: 'none' }));
    ok(await ev(p, () => mics['phone-1'].fx.echo.gain.value === 0 && mics['phone-1'].fx.rev.gain.value === 0 && mics['phone-1'].muted === false), 'None turns effects off and goes back to the direct path');
    await ev(p, () => __c.emit('data', { t: 'micfx', fx: 'bogus' }));
    ok(await ev(p, () => micPrefs['phone-1'].fx === 'none'), 'unknown effect ignored');
    await ev(p, () => { __c.emit('data', { t: 'micfx', fx: 'echo' }); const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination(); o.connect(d); o.start(); __mc.emit('stream', d.stream); });
    ok(await ev(p, () => Math.abs(mics['phone-1'].fx.echo.gain.value - 0.45) < 0.01 && Math.abs(mics['phone-1'].fx.out.gain.value - 0.8) < 0.01), 'effect + volume survive the mic reconnecting');
    await ev(p, () => __mc.emit('close'));
    ok(await ev(p, () => !mics['phone-1'] && document.querySelector('#mics').style.display === 'none'), 'mic badge goes away when the phone stops');

    // review fixes: robustness
    await ev(p, () => __c.emit('data', { t: 'search', q: 'proto' })); await p.waitForTimeout(20);
    ok(await ev(p, () => __c.sent.some((m) => m.t === 'results' && m.q === 'proto' && m.list.length === 1)), 'search reply echoes the query; malformed catalog rows are skipped, artist "Constructor" works');
    await ev(p, () => { doSearch('zzz slow online'); setView(showArtists, 'Popular artists'); });
    await p.waitForTimeout(500);
    ok(await ev(p, () => document.querySelectorAll('.artist').length > 0 && document.querySelector('#heading').textContent === 'Popular artists'), 'a slow search does not overwrite a newer view');
    await p.fill('#q', 'perfect'); await p.focus('#q'); await keys(p, 'Enter');
    await p.waitForFunction(() => document.querySelectorAll('.card').length === 1);
    await ev(p, () => [...document.querySelectorAll('#langs button')].find((b) => b.textContent === 'English').click());
    await p.waitForTimeout(50);
    ok(p.errs.length === 0 && (await ev(p, () => document.querySelector('.card').textContent.includes('Ed Sheeran'))), 'language chip after a search re-runs the search (no crash)');
    await ev(p, () => [...document.querySelectorAll('#cats button')].find((b) => b.textContent === 'Rock').focus()); await keys(p, 'Enter');
    ok(await ev(p, () => document.activeElement.textContent === 'Rock' && document.querySelector('#heading').textContent.indexOf('Rock') === 0), 'OK on a genre chip keeps focus on that chip');
    await ev(p, () => showResults([{ id: '"><img src=x onerror=window.__xss=1>', title: 't' }])); await p.waitForTimeout(100);
    ok(await ev(p, () => !window.__xss && document.querySelectorAll('.card img').length === 1), 'video ids from the network cannot inject HTML');
    await ev(p, () => ['ccccccccc01', 'ccccccccc02', 'ccccccccc03', 'ccccccccc04'].forEach((id) => __c.emit('data', { t: 'add', song: { id, title: id } })));
    await ev(p, () => __yt.fail());
    ok(await ev(p, () => now.id === 'ccccccccc01'), 'a late player error during the countdown does not skip the next song');
    await ev(p, () => { const b = document.querySelectorAll('#queue button')[1]; b.focus(); b.click(); });
    ok(await ev(p, () => queue.length === 3 && document.activeElement.textContent === 'Press OK again to remove'), 'first OK on a queued song only asks to confirm');
    await ev(p, () => document.activeElement.click());
    ok(await ev(p, () => queue.length === 2 && document.activeElement.getAttribute('data-rm') === '1'), 'second OK removes it and keeps focus in the queue');
    await ev(p, () => __c.emit('data', { t: 'remove', id: 'ccccccccc02' }));
    ok(await ev(p, () => queue.length === 1 && document.activeElement.getAttribute('data-rm') === '0'), 'phone removing the focused item does not lose TV focus');
    await ev(p, () => { while (now) next(); });
    await ev(p, () => { window.__ls = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('QuotaExceeded'); }; __c.emit('data', { t: 'key', key: 'x' }); remember({ id: 'ddddddddddd', title: 'd' }); __c.emit('data', null); Storage.prototype.setItem = __ls; });
    ok(p.errs.length === 0, 'full/blocked storage and null phone messages do not crash');
    await ev(p, () => { for (let i = 0; i < 60; i++) __c.emit('data', { t: 'react', k: 'clap' }); });
    ok(await ev(p, () => document.querySelectorAll('#reacts span').length <= 41), 'reaction spam is capped');
    await ev(p, () => { document.querySelector('#reacts').innerHTML = ''; });

    // reactions
    await ev(p, () => { __c.emit('data', { t: 'react', k: 'fire' }); __c.emit('data', { t: 'react', k: '<script>' }); });
    ok(await ev(p, () => document.querySelectorAll('#reacts span').length === 1 && document.querySelector('#reacts span').textContent === '🔥'), 'reactions float on the TV, unknown ones ignored');

    // party stats
    await ev(p, () => { partyStats.songs = 0; partyStats.singers = Object.create(null); ['Raehan', 'Raehan', 'Mei'].forEach((n, i) => { now = { id: 'ddddddddd0' + i, title: 'S' + i, singer: n }; start(); }); now = null; });
    await ev(p, () => { now = { id: 'cccccccccc1', title: 'Cheer Song', singer: 'Mei' }; react('clap'); react('heart'); now = null; partyStats.champions.push({ game: 'Guess the Song', name: '<i>Jun</i>', score: 420 }); });
    await ev(p, () => [...document.querySelectorAll('#cats button')].find((b) => b.textContent === 'Party stats').click());
    const statsTxt = await p.textContent('#results');
    ok((await p.textContent('#heading')).startsWith('Party stats') && /tonight\s*3(?!\d)/.test(statsTxt), 'Party stats shows songs sung tonight');
    ok(/Raehan · 2 songs/.test(statsTxt) && statsTxt.indexOf('Raehan') < statsTxt.indexOf('Mei'), 'Party stats ranks top singers');
    ok(statsTxt.includes('Cheer Song · 2 reactions'), 'Party stats shows the most cheered song');
    ok(statsTxt.includes('<i>Jun</i>') && statsTxt.includes('420 pts'), 'Party stats shows game champions (escaped)');
    ok(await ev(p, () => document.activeElement.textContent === 'Party stats'), 'focus stays on the Party stats chip');

    if (height === 1080) { // PeerJS recovery (slow: real 5 s retry timers)
      await ev(p, () => { const pr = __peers[0]; pr.disconnected = true; pr.reconnect = () => { pr.rc = 1; }; pr.emit('error', { type: 'network' }); });
      await p.waitForTimeout(5300);
      ok(await ev(p, () => __peers[0].rc === 1), 'phone link reconnects after a network error');
      const id0 = await ev(p, () => localStorage.peerId);
      await ev(p, () => __peers[0].emit('error', { type: 'unavailable-id' }));
      await p.waitForTimeout(5300);
      ok(await ev(p, (id) => __peers.length === 2 && localStorage.peerId === id, id0), 'taken peer id (old session) is retried, keeping the same TV code');
    }
    if (shots) {
      await keys(p, 'Escape');
      await ev(p, () => { clearInterval(countT); now = null; queue = []; document.querySelector('#splash').className = ''; document.querySelector('#player').className = ''; now = { id: 'v0000000000', title: 'Artist 1 – Song 1-0', singer: 'Raehan' }; document.querySelector('#player').className = 'on mini'; render(); queue.push({ id: 'v0000000001', title: 'Artist 1 – Song 1-1', artist: 'Artist 1', song: 'Song 1-1', singer: 'Mei' }); setView(showArtists, 'Popular artists'); buildChips(); });
      await p.locator('.artist').nth(1).focus(); await p.waitForTimeout(300);
      await p.screenshot({ path: `${shots}/tv-${height}-browse.png` });
    }
    ok(p.errs.length === 0, 'no script errors (' + p.errs.join(' | ') + ')');
    await p.close();
  }

  console.log('TV without catalog (first run, before the weekly job)');
  const p = await newPage(browser, base, { width: 1920, height: 1080, catalog: false });
  await p.goto(base + '/index.html');
  await p.waitForFunction(() => (document.querySelector('.card') || {}).textContent === 'Online Song (Karaoke)');
  ok((await ev(p, () => document.querySelectorAll('#cats button').length)) === 18, 'falls back to online search + genre buttons');
  ok(p.errs.length === 0, 'no script errors');

  console.log('Phone remote');
  const r = await newPage(browser, base, { width: 390, height: 844, catalog: true });
  r.on('dialog', (d) => d.accept()); // 'Skip the current song?' confirm
  await r.goto(base + '/remote.html');
  ok(await r.isVisible('#cform'), 'no QR link: asks for the TV code');
  await r.fill('#code', 'AB12CD'); await r.click('#cform button'); await r.waitForTimeout(50);
  ok(await ev(r, () => __connectedTo === 'karaoke-tv-ab12cd' && localStorage.tvId === 'karaoke-tv-ab12cd'), 'typed code connects and is remembered');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'artists')), 'phone asks TV for popular artists');
  await ev(r, () => __phoneConn.emit('data', { t: 'artists', list: [{ name: 'Ed Sheeran', n: 1 }] }));
  await r.fill('#name', 'Raehan'); await r.click('#artists button');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'search' && m.q === 'Ed Sheeran')), 'tapping an artist searches their songs');
  await ev(r, () => __phoneConn.emit('data', { t: 'results', list: [{ id: 'v0000000999', title: 'Ed Sheeran – Perfect' }] }));
  await r.click('[data-i="0"]');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'add' && m.song.singer === 'Raehan')), 'Add sends the song with your name');
  await ev(r, () => __phoneConn.emit('data', { t: 'state', now: { title: '<b>x</b>' }, queue: [{ title: 'Q1', singer: 'Mei' }] }));
  ok((await r.textContent('#queue')).includes('<b>x</b>') && (await r.textContent('#queue')).includes('Mei'), 'queue shows on phone, text is escaped');
  await r.fill('#link', 'https://youtu.be/dQw4w9WgXcQ?si=abc'); await r.click('#lform button'); await r.waitForTimeout(100);
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'add' && m.song.id === 'dQw4w9WgXcQ')), 'pasted YouTube link is queued');
  await r.click('#skip'); ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'skip')), 'skip button works');
  await r.click('#reacts [data-r="clap"]'); ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'react' && m.k === 'clap')), 'reaction buttons send to TV');
  await r.click('#mic'); await r.waitForFunction(() => window.__call);
  ok(await ev(r, () => __call.stream.getAudioTracks().length === 1 && __connectedTo === 'karaoke-tv-ab12cd' && /live/.test(document.querySelector('#mic').textContent)), 'phone mic streams the microphone to the TV');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'micvol' && m.v === 1)), 'mic volume is sent when the mic starts');
  await r.click('#mic');
  ok(await ev(r, () => __call.closed && __call.stream.getAudioTracks()[0].readyState === 'live' && /Use phone as mic/.test(document.querySelector('#mic').textContent)), 'tapping again stops sending but keeps the mic open (iPhones process fresh captures like a call)');
  await ev(r, () => { window.__first = __call.stream; }); await r.click('#mic'); await r.waitForFunction(() => __call.stream !== undefined && !__call.closed);
  ok(await ev(r, () => __call.stream === __first && /live/.test(document.querySelector('#mic').textContent)), 'starting again reuses the open mic');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'micfx' && m.fx === 'studio')), 'new phones default to the Studio effect');
  await ev(r, () => dispatchEvent(new Event('pagehide')));
  ok(await ev(r, () => __first.getAudioTracks()[0].readyState === 'ended' && /Use phone as mic/.test(document.querySelector('#mic').textContent)), 'leaving the page releases the mic');
  if (shots) await r.screenshot({ path: `${shots}/phone.png` });
  const r2 = await newPage(browser, base, { width: 390, height: 844, catalog: true });
  await r2.addInitScript(() => localStorage.tvId = 'karaoke-tv-ab12cd'); await r2.goto(base + '/remote.html'); await r2.waitForTimeout(50);
  ok(await ev(r2, () => __connectedTo === 'karaoke-tv-ab12cd'), 'reopening the remote reconnects to the last TV');
  ok(r.errs.length === 0 && r2.errs.length === 0, 'no script errors on phone');

  await browser.close(); srv.close();
  console.log(`\nALL ${checks} CHECKS PASSED`);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
