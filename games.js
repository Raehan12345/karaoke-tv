// Party games for the TV: "Guess the Song" (phones race to name the clip) and "Song Roulette" (picks a singer + a song).
// ES5 only (old TV browsers). index.html routes phone messages and remote keys here first; see window.Games at the bottom.
(function () {
  var ROUNDS = 5, SECS = 10, BACK = { 27: 1, 10009: 1, 461: 1, 8: 1 };
  var G = null, ov = null, timers = [], prevFocus = null, phoneNames = {};

  var css = document.createElement('style');
  css.textContent =
    '#gm { position: fixed; top: 0; right: 0; bottom: 0; left: 0; z-index: 17; display: none; text-align: center; padding: 7vh 4vw 0; color: #fff; font-family: Outfit, system-ui, sans-serif; background: radial-gradient(circle at 50% 40%, #3d0d55, #0b0618 70%); }' +
    '#gm.on { display: block; }' +
    '#gm.peek { top: auto; padding: 2rem 4vw 2.5rem; background: linear-gradient(transparent, rgba(11,6,24,.95) 35%); }' +
    '#gm h1 { font-family: Monoton, Outfit, sans-serif; font-weight: 400; font-size: 4rem; margin: 0 0 1rem; color: #ffe3fa; text-shadow: 0 0 .2rem #fff, 0 0 .8rem #ff2bd6, 0 0 2rem #ff2bd6; }' +
    '#gm p { font-size: 1.5rem; margin: .6rem 0; }' +
    '#gm .gc { color: #18e0ff; font-weight: 800; }' +
    '#gm .muted { color: #c9b8ff; font-size: 1.5rem; }' +
    '#gm h1.t { font-family: Outfit, sans-serif; font-weight: 800; }' +
    '#gm .gb { display: inline-block; vertical-align: top; width: 38vw; margin: .7rem; padding: 1.3rem 1.5rem; font: 600 1.5rem Outfit, sans-serif; color: #fff; border-radius: 1.2rem; background: rgba(255,255,255,.08); border: .2rem solid transparent; }' +
    '#gm .gb.sel { border-color: #ff2bd6; box-shadow: 0 0 0 .2rem #ff2bd6, 0 0 1.8rem rgba(255,43,214,.6); }' +
    '#gm .gb.ok { background: #18e0ff; color: #001a20; }' +
    '#gm .menu .gb { width: 30vw; padding: 3rem 1.5rem; font-size: 2.2rem; }' +
    '#gm .spin { font-size: 6rem; font-weight: 800; margin: 2rem 0 1rem; text-shadow: 0 0 2rem #ff2bd6; }' +
    '#gm .song { font-size: 2.2rem; color: #d9ccff; min-height: 3rem; }' +
    '#gm ol { display: inline-block; text-align: left; font-size: 2rem; margin: 1rem 0; }' +
    '#gm ol li { margin: .4rem 0; } #gm ol li:first-child { color: #ffd23f; font-weight: 800; }';
  document.head.appendChild(css);

  function show(html, cls) {
    if (!ov) { ov = document.createElement('div'); ov.id = 'gm'; document.body.appendChild(ov); ov.onclick = onClick; }
    ov.className = 'on' + (cls ? ' ' + cls : '');
    ov.innerHTML = html;
  }
  function later(f, ms) { timers.push(setTimeout(function () { safe(f); }, ms)); }
  function clearTimers() { for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]); timers = []; }
  // a game bug must never break karaoke: close the game and carry on
  function safe(f) { try { return f(); } catch (e) { try { close(); toast('Game stopped'); } catch (x) { /* nothing left to do */ } return true; } }
  function sendAll(m) { conns.forEach(function (c) { if (c.open) c.send(m); }); }
  function phones() { return conns.filter(function (c) { return c.open; }).length; }
  function rnd(n) { return Math.floor(Math.random() * n); }
  // catalog is sorted most popular artist first; respect the TV's language filter unless it leaves too few songs
  function pool() { var p = window.inLang ? cat.songs.filter(inLang) : cat.songs; return (p.length < 8 ? cat.songs : p).slice(0, 300); }
  function refuse(msg) { toast(msg); return msg; }

  function open(g) {
    clearTimers();
    if (!prevFocus && document.activeElement && document.activeElement.blur) { prevFocus = document.activeElement; prevFocus.blur(); } // so OK can't also click a TV button
    G = g;
  }
  function close() {
    clearTimers();
    var g = G; G = null;
    if (ov) ov.className = '';
    if (g && g.type === 'guess') {
      if (player && player.stopVideo) player.stopVideo();
      $('#player').className = '';
      sendAll({ t: 'game', g: 'end' });
      if (queue.length && !now && !held) next(); // songs phones queued during the game
    }
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    prevFocus = null;
  }

  // ---------- menu ----------
  function menu() {
    open({ type: 'menu', sel: 0 });
    drawMenu();
  }
  function drawMenu() {
    show('<h1>Party games</h1><div class="menu">' + ['\uD83C\uDFB5 Guess the Song', '\uD83C\uDFB2 Song Roulette'].map(function (t, i) {
      return '<button class="gb' + (G.sel === i ? ' sel' : '') + '" data-gm="' + i + '">' + t + '</button>';
    }).join('') + '</div><p class="muted">\u25C0 \u25B6 choose \u00b7 OK start \u00b7 Back close \u00b7 phones can start games too</p>');
  }
  function onClick(e) { // mouse / touch fallback
    var b = e.target.closest && e.target.closest('[data-gm],[data-ga]');
    if (!b || !G) return;
    safe(function () {
      if (G.type === 'menu') { G.sel = +b.getAttribute('data-gm'); key(13); } else if (G.type === 'guess' && b.getAttribute('data-ga')) { G.sel = +b.getAttribute('data-ga'); key(13); }
    });
  }

  // ---------- Guess the Song ----------
  function startGuess() {
    if (now) return refuse('Finish the current song first');
    if (!cat || cat.songs.length < 4) return refuse('Games need the song list \u2014 try again later');
    if (!player || !player.loadVideoById) return refuse('Player not ready yet \u2014 try again in a moment');
    open({ type: 'guess', round: 0, scores: {}, fails: 0 });
    round();
  }
  function round() {
    clearTimers();
    var p = pool(), song = p[rnd(p.length)], titles = [song.title];
    for (var tries = 0; titles.length < 4 && tries < 200; tries++) { var t = p[rnd(p.length)].title; if (titles.indexOf(t) < 0) titles.push(t); }
    for (var i = titles.length - 1; i > 0; i--) { var j = rnd(i + 1), x = titles[i]; titles[i] = titles[j]; titles[j] = x; }
    G.round++; G.phase = 'round'; G.song = song; G.choices = titles; G.correct = titles.indexOf(song.title);
    G.answers = {}; G.sel = 0; G.ends = Date.now() + SECS * 1000; G.sent = {};
    player.loadVideoById(song.id, 30); // ~30 s in: past the intro, into the chorus-ish part
    $('#player').className = 'on';
    conns.forEach(function (c) { if (c.open) { sendRound(c); clearTimers(); tick(); } });
    tick();
  }
  function sendRound(c) { G.sent[c.peer] = 1; c.send({ t: 'game', g: 'guess', round: G.round, choices: G.choices, ends: Math.max(0, G.ends - Date.now()) }); }
  function tick() { // only phones that got this round's question count towards "x/y answered"
    var left = Math.max(0, Math.ceil((G.ends - Date.now()) / 1000)), got = Object.keys(G.answers).length,
      n = conns.filter(function (c) { return c.open && G.sent[c.peer]; }).length;
    if (!left || (n && got >= n) || (!n && G.answers.tv)) return reveal();
    show('<h1>Guess the song! \uD83C\uDFB5</h1><p>Round ' + G.round + '/' + ROUNDS + ' \u00b7 <span class="gc">' + left + '</span> s \u00b7 ' +
      (n ? got + '/' + n + ' phones answered' : 'Scan the QR to play on your phone') + '</p>' +
      G.choices.map(function (t, i) { return '<button class="gb' + (!n && G.sel === i ? ' sel' : '') + '" data-ga="' + i + '">' + esc(t) + '</button>'; }).join('') +
      '<p class="muted">' + (n ? 'Answer on your phone \u2014 faster = more points \u00b7 OK reveal answer \u00b7 Back quit' : 'Arrows + OK to answer here \u00b7 Back quit') + '</p>');
    later(tick, 1000);
  }
  function answer(key, name, i) {
    if (G.answers[key] || !(i >= 0 && i < 4)) return;
    var ms = Math.max(0, Math.min(SECS * 1000, G.ends - Date.now()));
    G.answers[key] = { name: name, pts: i === G.correct ? 100 + Math.round(ms / (SECS * 10)) : 0 };
    var sc = G.scores[key] = G.scores[key] || { score: 0 }; // by phone, so two "Mom"s stay apart
    sc.name = name; sc.score += G.answers[key].pts;
    clearTimers(); tick();
  }
  function reveal() {
    clearTimers();
    G.phase = 'reveal'; G.fails = 0;
    var got = Object.keys(G.answers).map(function (k) { return G.answers[k]; }).sort(function (a, b) { return b.pts - a.pts; });
    sendAll({ t: 'game', g: 'reveal', round: G.round, answer: G.correct, title: G.song.title });
    show('<p class="gc">It was\u2026</p><h1 class="t">' + esc(G.song.title) + '</h1><p>' +
      (got.length ? got.map(function (a) { return esc(a.name) + ' ' + (a.pts ? '+' + a.pts : '\u2717'); }).join(' \u00b7 ') : 'Nobody answered') +
      '</p><p class="muted">OK next \u00b7 Back quit</p>', 'peek'); // video uncovered: see the singer
    later(G.round >= ROUNDS ? over : round, 3000);
  }
  function over() {
    clearTimers();
    G.phase = 'over';
    if (player && player.stopVideo) player.stopVideo();
    $('#player').className = '';
    var board = Object.keys(G.scores).map(function (k) { return G.scores[k]; }).sort(function (a, b) { return b.score - a.score; });
    var top = board.filter(function (b) { return b.score > 0 && b.score === board[0].score; }); // ties share the crown
    if (window.partyStats) top.forEach(function (b) { partyStats.champions.push({ game: 'Guess the Song', name: b.name, score: b.score }); });
    sendAll({ t: 'game', g: 'over', board: board });
    show('<h1>' + (top.length ? '\uD83C\uDFC6 ' + top.map(function (b) { return esc(b.name); }).join(' &amp; ') : 'Game over') + '</h1>' +
      (board.length ? '<ol>' + board.map(function (b) { return '<li>' + esc(b.name) + ' \u2014 ' + b.score + '</li>'; }).join('') + '</ol>' : '<p>No answers this time</p>') +
      '<p class="muted">OK close</p>');
  }

  // ---------- Song Roulette ----------
  function names() {
    var seen = {}, out = [], st = window.partyStats && partyStats.singers ? Object.keys(partyStats.singers) : [];
    st.concat(queue.map(function (s) { return s.singer; }), now ? [now.singer] : [], Object.keys(phoneNames).map(function (k) { return phoneNames[k]; }))
      .forEach(function (n) { n = String(n || '').trim(); if (n && !seen[n.toLowerCase()]) { seen[n.toLowerCase()] = 1; out.push(n); } });
    return out;
  }
  function startRoulette() {
    if (names().length < 2) return refuse('Need at least 2 singers \u2014 add songs with your name from the phone');
    open({ type: 'roulette' });
    spinAll();
  }
  // flicker through the list, slowing down, and stop on one (~2 s)
  function spin(list, label, done) {
    var pick;
    (function step(d) {
      pick = list[rnd(list.length)];
      label(pick);
      if (d > 350) return done(pick);
      later(function () { step(d * 1.15); }, d);
    })(50);
  }
  function drawRoulette(name, song, hint) {
    show('<h1>Song Roulette</h1><div class="spin">' + esc(name) + '</div><div class="song">' + esc(song) + '</div><p class="muted">' + hint + '</p>');
  }
  function spinAll() {
    clearTimers();
    G.spinning = true;
    var ns = names();
    if (ns.length < 2) { close(); return toast('Need at least 2 singers \u2014 add songs with your name from the phone'); }
    spin(ns, function (n) { drawRoulette(n, '', 'Spinning\u2026'); }, function (name) {
      if (!cat || !cat.songs.length) return finish(name, null);
      spin(pool(), function (s) { drawRoulette(name, s.title, 'Spinning\u2026'); }, function (s) { finish(name, s); });
    });
  }
  function finish(name, s) {
    G.spinning = false;
    if (!s) return drawRoulette(name, 'Your turn \u2014 pick any song!', 'OK spin again \u00b7 Back close');
    var idle = !now && !held; // on hold, add() won't start it
    if (!add({ id: s.id, title: s.title, artist: s.artist, song: s.song, lang: s.lang, singer: name })) return drawRoulette(name, s.title + ' is already queued', 'OK spin again \u00b7 Back close');
    toast(name + ' sings ' + s.title + '!');
    if (idle) return close(); // their song starts now: step aside for the "Next up" screen
    drawRoulette(name, s.title, 'Added to the queue \u00b7 OK spin again \u00b7 Back close');
  }

  // ---------- entry points (called by index.html) ----------
  function key(k) {
    if (!G) return false;
    if (BACK[k]) { close(); return true; }
    if (G.type === 'menu') {
      if (k === 37 || k === 39) { G.sel = 1 - G.sel; drawMenu(); }
      if (k === 13) { var s = G.sel; G = null; s ? startRoulette() : startGuess(); if (!G) close(); } // start failed (toast shown): close the menu
    } else if (G.type === 'guess') {
      var tvOnly = !phones();
      if (G.phase === 'round' && tvOnly && k >= 37 && k <= 40) { G.sel ^= k === 37 || k === 39 ? 1 : 2; clearTimers(); tick(); }
      else if (k === 13) {
        if (G.phase === 'round') { if (tvOnly) answer('tv', 'TV', G.sel); else reveal(); }
        else if (G.phase === 'reveal') G.round >= ROUNDS ? over() : round();
        else close();
      }
    } else if (G.type === 'roulette' && k === 13 && !G.spinning) spinAll();
    return true; // a game is on screen: the TV app ignores the key
  }
  function message(c, m) {
    if (!m || typeof m !== 'object') return false;
    if (G && G.type === 'guess') { // the game owns the player: songs wait in the queue, skip is ignored
      if (m.t === 'pause' || m.t === 'resume') return true;
      if (m.t === 'skip') { c.send({ t: 'game', g: 'note', msg: 'Skip is off during the game' }); return true; }
      if (m.t === 'add') {
        if (m.song && /^[\w-]{11}$/.test(m.song.id)) { if (add({ id: m.song.id, title: String(m.song.title).slice(0, 150), singer: String(m.song.singer || '').slice(0, 40) }, true)) toast('Queued \u2014 plays after the game'); }
        return true;
      }
    }
    if (m.t !== 'game') return false;
    var name = String(m.name || '').trim().slice(0, 40);
    if (name) phoneNames[c.peer] = name;
    if (m.g === 'start' && (!G || G.type === 'menu')) {
      G = null; // leave the menu
      var why = m.game === 'guess' ? startGuess() : m.game === 'roulette' ? startRoulette() : '';
      if (!G) { close(); if (why) c.send({ t: 'game', g: 'refused', msg: why }); } // start refused: tell the TV and the phone
    }
    if (m.g === 'answer' && G && G.type === 'guess' && G.phase === 'round' && m.round === G.round)
      answer(c.peer, name || 'Player ' + (conns.indexOf(c) + 1), +m.i);
    return true;
  }

  window.Games = {
    message: function (c, m) { return safe(function () { return message(c, m); }); },
    key: function (k) { return safe(function () { return key(k); }); },
    menu: function () { safe(menu); },
    active: function () { return !!G && G.type === 'guess'; }, // only Guess the Song uses the player
    // a phone connected mid-round gets the current question
    joined: function (c) { safe(function () { if (G && G.type === 'guess' && G.phase === 'round' && c.open) { sendRound(c); clearTimers(); tick(); } }); },
    // the clip can't play: replay the round with another song (give up after a few in a row, e.g. offline)
    error: function () {
      safe(function () {
        if (!G || G.type !== 'guess' || G.phase !== 'round') return;
        if (++G.fails > 3) { close(); return toast('Clips won\u2019t play right now \u2014 game stopped'); }
        G.round--; round();
      });
    }
  };
})();
