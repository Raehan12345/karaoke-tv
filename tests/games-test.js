// Party games test (games.js + phone game UI). Run from the repo root: node tests/games-test.js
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
Peer.prototype.call = function (id, st) { var c = new Conn(); c.stream = st; c.close = function () { this.emit('close'); }; window.__call = c; return c; };
Peer.prototype.connect = function (id) { window.__connectedTo = id; return (window.__phoneConn = new Conn()); };
window.Conn = Conn;`;
const FAKE_YT = `
window.YT = { Player: function (el, o) {
  var p = this; window.__yt = p; p.loaded = []; p.state = -1;
  p.loadVideoById = function (id) { p.loaded.push(id); p.state = 1; };
  p.stopVideo = function () { p.state = 5; }; p.pauseVideo = function () { p.state = 2; }; p.playVideo = function () { p.state = 1; };
  p.getPlayerState = function () { return p.state; };
  p.end = function () { o.events.onStateChange({ data: 0 }); }; p.fail = function () { o.events.onError({ data: 150 }); };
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
      rsp.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' }); rsp.end(fs.readFileSync(f));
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
    if (u.includes('inv.test/api/v1/search')) return r.fulfill({ json: [{ type: 'video', videoId: 'onlineVid01', title: 'Online Song (Karaoke)' }] });
    if (/fonts\.(googleapis|gstatic)/.test(u)) return r.continue();
    return r.fulfill({ status: 404, body: '' }); // QR images, thumbnails: not needed
  });
  return p;
}
const ev = (p, f, a) => p.evaluate(f, a);
const focused = (p) => ev(p, () => document.activeElement.textContent.trim().slice(0, 40));
const keys = async (p, ...ks) => { for (const k of ks) await p.keyboard.press(k); };
const chip = (p, t) => ev(p, (t) => [...document.querySelectorAll('#cats button')].find((b) => b.textContent === t).focus(), t);
const gm = (p) => ev(p, () => { const g = document.querySelector('#gm'); return g && g.className.includes('on') ? g.textContent : ''; });
const toastText = (p) => ev(p, () => document.querySelector('#toast').style.display === 'block' ? document.querySelector('#toast').textContent : '');
// the right answer = title of the clip the fake player loaded
const correctIdx = (p, choices) => ev(p, (ch) => ch.indexOf(cat.songs.find((s) => s.id === __yt.loaded[__yt.loaded.length - 1]).title), choices);
const lastGame = (p, who, g) => ev(p, ([who, g]) => window[who].sent.filter((m) => m.t === 'game' && m.g === g).pop(), [who, g]);

(async () => {
  const srv = await serve(); const base = 'http://localhost:' + srv.address().port;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let checks = 0; const ok = (c, msg) => { assert.ok(c, msg); checks++; console.log('  ✓ ' + msg); };

  console.log('TV games');
  const p = await newPage(browser, base, { width: 1920, height: 1080, catalog: true });
  await p.goto(base + '/index.html');
  await p.waitForSelector('.artist'); await p.waitForFunction(() => window.Games && window.__yt);

  // menu via the chip and the D-pad
  await chip(p, 'Party games'); await keys(p, 'Enter');
  ok((await gm(p)).includes('Guess the Song') && (await gm(p)).includes('Song Roulette'), 'OK on the Party games chip opens the games menu');
  await keys(p, 'ArrowRight'); ok(await ev(p, () => document.querySelectorAll('#gm .gb')[1].classList.contains('sel')), 'Right selects Song Roulette');
  await keys(p, 'Escape'); ok((await gm(p)) === '' && (await focused(p)) === 'Party games', 'Back closes the menu and gives focus back to the chip');

  // roulette with nobody singing yet
  await keys(p, 'Enter', 'ArrowRight', 'Enter');
  ok((await toastText(p)).includes('Need at least 2 singers') && (await gm(p)) === '', 'roulette without 2 names: toast, menu closes');

  // Guess the Song with 2 phones
  await ev(p, () => { window.__a = new Conn(); __a.peer = 'pa'; window.__b = new Conn(); __b.peer = 'pb'; __peers[0].emit('connection', __a); __peers[0].emit('connection', __b); });
  await p.waitForTimeout(30);
  await chip(p, 'Party games'); await keys(p, 'Enter', 'Enter');
  let q = await lastGame(p, '__a', 'guess');
  ok(q && q.round === 1 && q.choices.length === 4 && new Set(q.choices).size === 4 && q.ends > 9000 && q.ends <= 10000, 'phones get round 1 with 4 different choices');
  ok(await ev(p, () => document.querySelector('#player').className === 'on' && __yt.state === 1 && Games.active()), 'clip plays fullscreen while the game is active');
  ok((await gm(p)).includes('Guess the song!') && (await gm(p)).includes('Round 1/5') && (await gm(p)).includes('0/2 phones answered'), 'TV covers the video: title, round, answered count');
  await ev(p, () => __a.emit('data', { t: 'add', song: { id: 'eeeeeeeeee1', title: 'Wait for it', singer: 'Mei' } }));
  await ev(p, () => __a.emit('data', { t: 'skip' }));
  ok(await ev(p, () => now === null && queue.length === 1 && __yt.state === 1), 'songs added during the game wait in the queue; skip cannot kill the clip');
  ok(await ev(p, () => __a.sent.some((m) => m.t === 'game' && m.g === 'note' && m.msg === 'Skip is off during the game')), 'phone skip during the game gets "Skip is off during the game"');
  await ev(p, () => __a.emit('data', { t: 'pause' }));
  ok(await ev(p, () => __yt.state === 1), 'phone pause is ignored during the game');
  ok((await gm(p)).includes('OK reveal answer') && await ev(p, () => { const m = getComputedStyle(document.querySelector('#gm .muted')); return parseFloat(m.fontSize) === parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.5 && m.color === 'rgb(201, 184, 255)'; }), 'TV hint reads "OK reveal answer", 1.5rem, #c9b8ff');
  await ev(p, () => { window.__c = new Conn(); __c.peer = 'pc'; __peers[0].emit('connection', __c); });
  await p.waitForTimeout(30);
  ok((await lastGame(p, '__c', 'guess') || {}).round === 1 && (await gm(p)).includes('0/3 phones answered'), 'phone joining mid-round gets the current question and is counted');
  await ev(p, () => { __c.open = false; });
  const clip1 = await ev(p, () => __yt.loaded.length);
  await ev(p, () => __yt.fail());
  ok(await ev((p), (n) => __yt.loaded.length === n + 1 && __a.sent.filter((m) => m.g === 'guess' && m.round === 1).length === 2, clip1) && (await gm(p)).includes('Round 1/5'), 'a clip that can\'t play re-rolls the round');
  for (let r = 1; r <= 5; r++) {
    q = await lastGame(p, '__a', 'guess'); const ci = await correctIdx(p, q.choices);
    ok(q.round === r && ci >= 0, `round ${r}: the playing song is one of the choices`);
    await ev(p, ([r, ci]) => { __a.emit('data', { t: 'game', g: 'answer', round: r, i: ci, name: 'Alice' }); __b.emit('data', { t: 'game', g: 'answer', round: r, i: (ci + 1) % 4, name: 'Bob' }); }, [r, ci]);
    const rv = await lastGame(p, '__b', 'reveal');
    if (r === 1) {
      ok(rv && rv.round === 1 && rv.answer === ci && (await gm(p)).includes('It was'), 'all phones answered: answer revealed at once');
      ok(await ev(p, () => document.querySelector('#gm').className.includes('peek')), 'reveal uncovers the video');
      ok(/Alice \+(1\d\d|200)/.test(await gm(p)) && (await gm(p)).includes('Bob ✗'), 'fast right answer scores 100-200, wrong scores 0');
      ok(await ev(p, () => { const h = getComputedStyle(document.querySelector('#gm h1')); return h.fontFamily.startsWith('Outfit') && h.fontWeight === '800'; }), 'song title on the reveal uses Outfit 800');
      await ev(p, (r) => __a.emit('data', { t: 'game', g: 'answer', round: r, i: 0, name: 'Alice' }), r);
    }
    await keys(p, 'Enter'); // OK = next round
  }
  const over = await lastGame(p, '__b', 'over');
  ok(over && over.board[0].name === 'Alice' && over.board[0].score >= 500 && over.board[1].name === 'Bob' && over.board[1].score === 0, 'final board sent to phones: Alice wins, Bob 0');
  ok(await ev(p, () => partyStats.champions.length === 1 && partyStats.champions[0].name === 'Alice' && partyStats.champions[0].game === 'Guess the Song'), 'winner recorded in party stats');
  ok((await gm(p)).includes('Alice') && await ev(p, () => __yt.state === 5 && document.querySelector('#player').className === ''), 'leaderboard on TV, clip stopped');
  await keys(p, 'Enter');
  ok((await gm(p)) === '' && await ev(p, () => now && now.title === 'Wait for it' && !Games.active()), 'OK closes the board; the waiting song starts');
  ok(await ev(p, () => __a.sent.some((m) => m.t === 'game' && m.g === 'end')), 'phones are told the game closed');
  await ev(p, () => { while (now) next(); });

  // same names stay apart; a tie crowns both
  await ev(p, () => Games.menu()); await keys(p, 'Enter');
  for (let r = 1; r <= 5; r++) {
    q = await lastGame(p, '__a', 'guess'); const ci = await correctIdx(p, q.choices);
    await ev(p, ([r, ci]) => { const d = Date.now(), dn = Date.now; Date.now = () => d; __a.emit('data', { t: 'game', g: 'answer', round: r, i: ci, name: 'Mom' }); __b.emit('data', { t: 'game', g: 'answer', round: r, i: ci, name: 'Mom' }); Date.now = dn; }, [r, ci]);
    await keys(p, 'Enter');
  }
  const tie = await lastGame(p, '__a', 'over');
  ok(tie.board.length === 2 && tie.board[0].score === tie.board[1].score && (await gm(p)).includes('🏆 Mom & Mom') && await ev(p, () => partyStats.champions.length === 3), 'two "Mom"s score apart; a tie crowns both');
  await keys(p, 'Enter');

  // start refused while a song plays
  await ev(p, () => add(cat.songs[0]));
  await ev(p, () => __a.emit('data', { t: 'game', g: 'start', game: 'guess', name: 'Alice' }));
  ok((await toastText(p)).includes('Finish the current song first') && (await gm(p)) === '', 'no Guess the Song during a song');
  ok((await lastGame(p, '__a', 'refused') || {}).msg === 'Finish the current song first', 'the phone is told why the game did not start');
  await ev(p, () => { while (now) next(); });

  // TV-only: no phones, answer with arrows + OK; time-out reveal
  await ev(p, () => { __a.open = false; __b.open = false; });
  await ev(p, () => Games.menu());
  ok(await ev(p, () => tvBack() === true && !Games.active() && !document.querySelector('#gm.on, #gm[style*="block"]')), 'Android Back (tvBack) closes the games menu instead of exiting the app');
  // language filter: used for the pool, unless it leaves fewer than 8 songs
  const choiceArtists = () => ev(p, () => [...document.querySelectorAll('#gm .gb')].map((b) => cat.songs.find((s) => s.title === b.textContent).artist));
  await ev(p, () => { window.__inLang = inLang; inLang = (s) => s.artist === 'Artist 1' || s.artist === 'Artist 2'; Games.menu(); }); await keys(p, 'Enter');
  ok((await choiceArtists()).every((a) => a === 'Artist 1' || a === 'Artist 2'), 'Guess the Song uses the language filter');
  await keys(p, 'Escape');
  await ev(p, () => { inLang = (s) => s.lang === 'Mandarin'; Games.menu(); }); await keys(p, 'Enter');
  ok((await choiceArtists()).length === 4, 'a language with < 8 songs falls back to all songs');
  await keys(p, 'Escape'); await ev(p, () => { inLang = __inLang; while (now) next(); });
  await ev(p, () => Games.menu()); await keys(p, 'Enter');
  ok((await gm(p)).includes('Scan the QR to play on your phone'), 'no phones: TV says scan the QR');
  await keys(p, 'ArrowRight', 'ArrowDown');
  ok(await ev(p, () => document.querySelectorAll('#gm .gb')[3].classList.contains('sel')), 'arrows move the TV answer highlight');
  await keys(p, 'Enter');
  ok(/TV (\+\d+|✗)/.test(await gm(p)), 'OK answers on the TV as a single player');
  await keys(p, 'Enter'); await p.waitForTimeout(10600);
  ok((await gm(p)).includes('Nobody answered'), 'round reveals by itself after 10 s');

  // Back mid-round: karaoke is back to normal
  await keys(p, 'Enter'); await keys(p, 'Escape');
  ok((await gm(p)) === '' && await ev(p, () => __yt.state === 5 && document.querySelector('#player').className === '' && !Games.active()), 'Back quits mid-round: overlay gone, player stopped');
  await p.waitForTimeout(3500);
  ok(await ev(p, () => document.querySelector('#player').className === '' && (document.querySelector('#gm').className === '')), 'no game timers left running after quitting');
  await ev(p, () => add(cat.songs[1]));
  ok(await ev(p, () => now && document.querySelector('#splash').className === 'on'), 'queueing a song afterwards works as usual');
  await ev(p, () => { while (now) next(); });

  // Song Roulette, started from a phone (Alice, Bob and Mom are known from the game)
  await ev(p, () => { __a.open = true; __a.emit('data', { t: 'game', g: 'start', game: 'roulette', name: 'Alice' }); });
  ok((await gm(p)).includes('Song Roulette'), 'phone starts Song Roulette');
  await p.waitForFunction(() => now, null, { timeout: 8000 });
  ok(await ev(p, () => ['Alice', 'Bob', 'Mom'].includes(now.singer) && cat.songs.some((s) => s.id === now.id && s.title === now.title)), 'roulette picks a singer and queues a catalog song for them');
  ok((await gm(p)) === '', 'nothing was playing: roulette closes at once so "Next up" is visible');
  await p.waitForTimeout(2700);
  ok((await gm(p)) === '' && await ev(p, () => document.querySelector('#splash').className === 'on'), 'roulette steps aside for the "Next up" screen');
  await ev(p, () => { while (now) next(); });

  // on hold: phones are told, and can resume
  await ev(p, () => { add(cat.songs[5]); hold(); });
  ok(await ev(p, () => { const st = __a.sent.filter((m) => m.t === 'state').pop(); return st.held === true && !st.now && st.queue.length === 1; }), 'state sent to phones says the TV is on hold');
  await ev(p, () => __a.emit('data', { t: 'resume' }));
  ok(await ev(p, () => now && now.id === cat.songs[5].id), 'phone resume starts the held song');
  await ev(p, () => { while (now) next(); });

  // a game crash never breaks karaoke
  await ev(p, () => { Games.menu(); window.__cat = cat; cat = { songs: null }; });
  await keys(p, 'Enter');
  ok((await gm(p)) === '' && (await toastText(p)) === 'Game stopped', 'a game error closes the game');
  await ev(p, () => { cat = __cat; add(cat.songs[2]); });
  ok(await ev(p, () => !!now), 'karaoke still works after a game error');
  ok(p.errs.length === 0, 'no script errors (' + p.errs.join(' | ') + ')');
  await p.close();

  console.log('TV games without catalog');
  const p2 = await newPage(browser, base, { width: 1280, height: 720, catalog: false });
  await p2.goto(base + '/index.html'); await p2.waitForFunction(() => window.Games && window.__yt && document.querySelector('.card'));
  await ev(p2, () => Games.menu()); await keys(p2, 'Enter');
  ok((await toastText(p2)).includes('Games need the song list') && (await gm(p2)) === '', 'Guess the Song needs the song list');
  await ev(p2, () => { queue.push({ id: 'x', singer: 'A' }, { id: 'y', singer: 'B' }); Games.menu(); }); await keys(p2, 'ArrowRight', 'Enter');
  await p2.waitForTimeout(2600);
  ok((await gm(p2)).includes('pick any song') && ['A', 'B'].includes(await ev(p2, () => document.querySelector('#gm .spin').textContent)), 'roulette without catalog just picks a person');
  await keys(p2, 'Escape'); ok((await gm(p2)) === '' && p2.errs.length === 0, 'Back closes roulette, no script errors');
  await p2.close();

  console.log('Phone game UI + mic effects');
  const r = await newPage(browser, base, { width: 390, height: 844, catalog: true });
  await r.addInitScript(() => localStorage.tvId = 'karaoke-tv-ab12cd'); await r.goto(base + '/remote.html'); await r.waitForTimeout(50);
  await r.click('#gguess');
  ok(await ev(r, () => !__phoneConn.sent.some((m) => m.t === 'game') && getComputedStyle(document.querySelector('#namehint')).display !== 'none' && document.activeElement.id === 'name'), 'no name yet: game not started, name box focused with a hint');
  await r.fill('#name', 'Raehan');
  ok(await ev(r, () => document.querySelector('#namehint').style.display === 'none'), 'hint goes away once you type');
  await r.click('#gguess');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'game' && m.g === 'start' && m.game === 'guess' && m.name === 'Raehan')), 'Guess the Song button starts the game on the TV with your name');
  await r.click('#groul');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'game' && m.g === 'start' && m.game === 'roulette')), 'Song Roulette button starts roulette');
  await ev(r, () => __phoneConn.emit('data', { t: 'game', g: 'refused', msg: 'Finish the current song first' }));
  ok((await r.textContent('#gmsg')) === 'Finish the current song first', 'phone shows why the TV refused the game');
  await ev(r, () => __phoneConn.emit('data', { t: 'game', g: 'guess', round: 2, choices: ['A – 1', 'B – 2', '<b>C</b> – 3', 'D – 4'], ends: 10000 }));
  ok(await ev(r, () => document.querySelectorAll('#game [data-g]').length === 4 && document.querySelectorAll('#game b b').length === 0 && document.querySelector('#game').textContent.includes('<b>C</b>')), '4 answer buttons appear, titles escaped');
  ok(/⏱ (10|9) s/.test(await r.textContent('#gleft')) && (await r.textContent('#gmsg')) === '', 'phone shows the seconds left');
  await ev(r, () => __phoneConn.emit('data', { t: 'game', g: 'note', msg: 'Skip is off during the game' }));
  ok((await r.textContent('#gmsg')) === 'Skip is off during the game' && await ev(r, () => document.querySelectorAll('#game [data-g]').length === 4), 'skip note shows without clearing the question');
  await r.fill('#name', ''); await r.click('#game [data-g="0"]');
  ok(await ev(r, () => !__phoneConn.sent.some((m) => m.g === 'answer') && document.querySelector('#namehint').style.display !== 'none'), 'no name: answer not sent, name asked for');
  await r.fill('#name', 'Raehan');
  await r.click('#game [data-g="2"]');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'game' && m.g === 'answer' && m.round === 2 && m.i === 2 && m.name === 'Raehan')), 'answer is sent with round, choice and name');
  ok(await ev(r, () => [...document.querySelectorAll('#game [data-g]')].every((b) => b.disabled)), 'buttons lock after answering');
  await ev(r, () => __phoneConn.emit('data', { t: 'game', g: 'reveal', round: 2, answer: 1, title: 'B – 2' }));
  ok(await ev(r, () => { const b = document.querySelectorAll('#game [data-g]'); return b[1].textContent.startsWith('✓') && b[2].textContent.startsWith('✗') && document.querySelector('#game').textContent.includes('It was B – 2'); }), 'reveal shows ✓ on the answer and ✗ on your pick');
  ok(await ev(r, () => { const b = document.querySelectorAll('#game [data-g]'); return getComputedStyle(b[1]).opacity === '1' && getComputedStyle(b[2]).opacity === '0.45'; }), 'reveal: right answer at full opacity, others faded');
  await ev(r, () => __phoneConn.emit('data', { t: 'game', g: 'over', board: [{ name: 'Mei', score: 480 }, { name: 'Raehan', score: 120 }] }));
  ok((await r.textContent('#game')).includes('Final scores') && (await r.textContent('#game')).includes('Mei480'), 'final board shows on the phone');
  await ev(r, () => __phoneConn.emit('data', { t: 'game', g: 'end' }));
  ok((await r.textContent('#game')) === '', 'game box clears when the TV closes the game');
  await ev(r, () => __phoneConn.emit('data', { t: 'results', list: [{ id: 'mmmmmmmmmm1', title: 'Mine' }] }));
  await r.click('#results [data-i="0"]'); await r.fill('#name', 'Rae');
  await ev(r, () => __phoneConn.emit('data', { t: 'state', now: { id: 'nnnnnnnnnn1', title: 'N1', singer: 'Mei' }, queue: [{ id: 'mmmmmmmmmm1', title: 'Mine', singer: 'Raehan' }] }));
  ok(await ev(r, () => document.querySelectorAll('#queue [data-rm]').length === 1 && document.querySelector('#queue').textContent.includes('Now: N1 — Mei')), 'your songs keep ✕ after renaming; "Now" shows the singer');
  await r.fill('#name', 'Raehan');
  await ev(r, () => __phoneConn.emit('data', { t: 'state', now: null, held: true, queue: [{ id: 'qqqqqqqqqq1', title: 'Q1', singer: 'Mei' }] }));
  await r.click('#resume');
  ok((await r.textContent('#queue')).includes('On hold') && await ev(r, () => __phoneConn.sent.some((m) => m.t === 'resume')), 'TV on hold: phone shows On hold and ▶ Start sends resume');
  await ev(r, () => __phoneConn.emit('data', { t: 'state', now: null, queue: [{ id: 'qqqqqqqqqq1', title: 'Q1', singer: 'Mei' }, { id: 'qqqqqqqqqq2', title: 'Q2', singer: ' raehan ' }] }));
  ok(await ev(r, () => document.querySelectorAll('#queue [data-rm]').length === 1 && document.querySelector('#queue').textContent.includes("You're #2")), 'queue: ✕ and "You\'re #N" only on your own songs');
  await r.click('#queue [data-rm]');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'remove' && m.id === 'qqqqqqqqqq2' && m.i === 1)), 'removing your song sends its id');
  r.once('dialog', (d) => d.dismiss()); await r.click('#skip');
  ok(await ev(r, () => !__phoneConn.sent.some((m) => m.t === 'skip')), 'skip asks first: cancel sends nothing');
  r.once('dialog', (d) => d.accept()); await r.click('#skip');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'skip' && m.name === 'Raehan')), 'confirmed skip is sent with your name');
  await ev(r, () => { window.__gum = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('none', 'NotFoundError')); });
  await r.click('#mic'); await r.waitForTimeout(50);
  ok((await r.textContent('#status')) === 'No microphone found on this phone', 'phone without a mic gets a clear message');
  await ev(r, () => { navigator.mediaDevices.getUserMedia = __gum; });
  await r.click('#mic'); await r.waitForFunction(() => window.__call);
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'micfx' && m.fx === 'studio') && document.querySelector('#micfx [data-fx="studio"]').className === 'on'), 'mic effect is sent when the mic starts (Studio by default)');
  await r.click('#micfx [data-fx="echo"]');
  ok(await ev(r, () => __phoneConn.sent.some((m) => m.t === 'micfx' && m.fx === 'echo') && document.querySelector('#micfx .on').textContent === 'Echo' && localStorage.micfx === 'echo'), 'Echo button sends micfx, highlights and is remembered');
  await r.reload(); await r.waitForTimeout(50);
  ok(await ev(r, () => document.querySelector('#micfx .on').textContent === 'Echo'), 'mic effect choice survives a reload');
  ok(r.errs.length === 0, 'no script errors on phone (' + r.errs.join(' | ') + ')');

  await browser.close(); srv.close();
  console.log(`\nALL ${checks} CHECKS PASSED`);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
