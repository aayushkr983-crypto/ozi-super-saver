/* OZI Super Saver – a 3-round slot-style match game.
   Everything runs in the browser; progress and the 48-hour lock are kept in localStorage. */
(() => {
  'use strict';

  // ---------- config ----------
  const ROUNDS = 3;
  const LOCK_MS = 48 * 60 * 60 * 1000;
  const SYMBOLS = ['star', 'heart', 'shield'];
  const PITCH = 72;                     // px between symbols on a reel
  const STORE_KEY = 'ozi-super-saver-v1';
  const TIERS = [
    { at: 100, title: 'FREE TOY', c: 'rgba(255,147,147,.5)' },
    { at: 350, title: '₹150 FLAT OFF', c: 'rgba(255,255,255,.26)' },
    { at: 500, title: '₹250 FLAT OFF', c: 'rgba(251,182,45,.5)' },
    { at: 1000, title: '₹500 GIFT CARD', c: 'rgba(0,190,92,.5)' },
  ];
  // Test hook: add ?lock=10 to the URL to make the lock 10 seconds instead of 48 hours.
  const qs = new URLSearchParams(location.search);
  // Test mode: open the link with #test at the end to use a 10-second lock instead of 48 hours.
  const testMode = location.hash === '#test';
  const lockMs = testMode ? 10000 : qs.has('lock') ? Math.max(1, +qs.get('lock') || 10) * 1000 : LOCK_MS;

  const $ = (s) => document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (n) => Math.floor(Math.random() * n);
  const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };

  // ---------- storage ----------
  const defaults = { game: null, lockUntil: 0, last: null, total: 0, muted: false };
  let store;
  try { store = Object.assign({}, defaults, JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); }
  catch (e) { store = Object.assign({}, defaults); }
  const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) {} };
  const isLocked = () => store.lockUntil > Date.now();
  if (testMode && store.lockUntil > Date.now() + lockMs) { store.lockUntil = Date.now() + lockMs; save(); }

  // ---------- scale the 393x852 design to any screen ----------
  // Each screen only needs its content band to fit (the design has empty
  // background above and below), so phones get the biggest possible game.
  function fit() {
    const vw = window.innerWidth, vh = window.innerHeight;
    const mob = vw / vh < 0.8 && vw <= 600;
    document.querySelectorAll('.stage').forEach((st) => {
      const top = +st.dataset.top || 0, bot = +st.dataset.bot || 852;
      let s = Math.min(vw / 393, vh / (bot - top), 1.35);
      let dy = (426 - (top + bot) / 2) * s;
      const spacer = st.parentElement.querySelector('.scroll-spacer');
      if (spacer) {
        if (mob) {
          // phones: this page is shown at full phone width, exactly like the
          // design, and scrolls if the phone is shorter than the design
          s = vw / 393;
          dy = Math.max(0, 426 * s - vh / 2);
          spacer.style.height = Math.max(vh, 852 * s) + 'px';
        } else spacer.style.height = '0px';
      }
      st.style.setProperty('--s', s.toFixed(4));
      st.style.setProperty('--dy', dy.toFixed(1) + 'px');
      // the whole visible screen, measured in design pixels (for edge-to-edge pictures)
      st.style.setProperty('--W', (vw / s).toFixed(1) + 'px');
      st.style.setProperty('--H', (vh / s).toFixed(1) + 'px');
      st.style.setProperty('--y0', (426 - dy / s - vh / s / 2).toFixed(1) + 'px');
    });
    // phones (portrait screens) get pictures that fill the screen edge to edge
    document.documentElement.classList.toggle('mob', mob);
  }
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', () => setTimeout(fit, 200));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fit);
  fit();

  // =====================================================================
  // AUDIO – all sounds are synthesised, no audio files to download
  // =====================================================================
  const Audio = (() => {
    let ctx = null, master = null, sfxBus = null, musicBus = null;
    let musicTimer = null, nextNoteTime = 0, step = 0;

    // A short silent WAV. Playing it through an <audio> element inside a tap
    // switches iPhones into "playback" mode, so the game is heard even when
    // the ring/silent switch is on silent (Web Audio alone is muted by it).
    function silentWav() {
      const n = 4410, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, 44100, true); v.setUint32(28, 88200, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      w(36, 'data'); v.setUint32(40, n * 2, true);
      let bin = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
      return 'data:audio/wav;base64,' + btoa(bin);
    }
    let keepAlive = null;
    function create() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
      ctx = new AC();
      master = ctx.createGain(); master.gain.value = store.muted ? 0 : 1; master.connect(ctx.destination);
      sfxBus = ctx.createGain(); sfxBus.gain.value = 0.55; sfxBus.connect(master);
      musicBus = ctx.createGain(); musicBus.gain.value = 0.16; musicBus.connect(master);
      startMusic();
      return true;
    }
    // Called at page load (works where the browser allows sound) and again on
    // every tap until sound is running (needed on iPhone and most phones).
    function init(fromGesture) {
      if (!ctx && !create()) return;
      if (fromGesture) {
        try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
        if (!keepAlive) {
          keepAlive = document.createElement('audio');
          keepAlive.src = silentWav(); keepAlive.loop = true; keepAlive.setAttribute('playsinline', '');
          keepAlive.volume = 0.01;
        }
        if (keepAlive.paused) { const p = keepAlive.play(); if (p && p.catch) p.catch(() => {}); }
        // a silent buffer started inside the tap unlocks Web Audio on iOS
        try {
          const b = ctx.createBuffer(1, 1, 22050), src = ctx.createBufferSource();
          src.buffer = b; src.connect(ctx.destination); src.start(0);
        } catch (e) {}
      }
      if (ctx.state !== 'running') { const r = ctx.resume(); if (r && r.catch) r.catch(() => {}); }
    }

    function tone(freq, dur, { type = 'square', vol = 0.3, at = 0, slide = 0, bus = sfxBus, attack = 0.005 } = {}) {
      if (!ctx) return;
      const t = ctx.currentTime + at;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(bus); o.start(t); o.stop(t + dur + 0.02);
    }
    function noise(dur, { vol = 0.2, at = 0, freq = 1200 } = {}) {
      if (!ctx) return;
      const t = ctx.currentTime + at;
      const len = Math.floor(ctx.sampleRate * dur);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate); const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const s = ctx.createBufferSource(); s.buffer = buf;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq;
      const g = ctx.createGain(); g.gain.value = vol;
      s.connect(f); f.connect(g); g.connect(sfxBus); s.start(t);
    }

    const sfx = {
      click() { tone(660, 0.06, { vol: 0.25 }); tone(990, 0.05, { vol: 0.15, at: 0.03 }); },
      tick(p = 1) { tone(1400 * p, 0.025, { type: 'square', vol: 0.08 }); },
      lever() { noise(0.25, { vol: 0.35, freq: 600 }); tone(220, 0.25, { type: 'sawtooth', vol: 0.12, slide: 300 }); },
      stop(i) { tone(160 - i * 15, 0.16, { type: 'sine', vol: 0.6, slide: -90 }); noise(0.06, { vol: 0.3, freq: 2500 }); },
      coin(i = 0) { tone(988 + i * 40, 0.07, { vol: 0.16 }); tone(1319 + i * 40, 0.12, { vol: 0.16, at: 0.06 }); },
      none() { [392, 370, 349, 330].forEach((f, i) => tone(f, 0.18, { type: 'triangle', vol: 0.3, at: i * 0.14 })); },
      two() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.14, { vol: 0.2, at: i * 0.08 })); },
      three() {
        const seq = [523, 659, 784, 1047, 784, 1047, 1319, 1568];
        seq.forEach((f, i) => { tone(f, 0.16, { vol: 0.2, at: i * 0.085 }); tone(f / 2, 0.16, { type: 'triangle', vol: 0.2, at: i * 0.085 }); });
        tone(2093, 0.6, { type: 'triangle', vol: 0.18, at: seq.length * 0.085 });
      },
      fanfare() {
        const m = [[523, 0], [523, .12], [523, .24], [659, .36], [784, .6], [659, .84], [784, 1.0], [1047, 1.2]];
        m.forEach(([f, t]) => { tone(f, 0.2, { vol: 0.2, at: t }); tone(f / 2, 0.2, { type: 'triangle', vol: 0.22, at: t }); });
        tone(1047, 0.8, { type: 'triangle', vol: 0.2, at: 1.3 });
      },
      whoosh() { noise(0.3, { vol: 0.25, freq: 900 }); },
      jingle() { [659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.12, { vol: 0.18, at: i * 0.07 })); tone(1568, 0.3, { type: 'triangle', vol: 0.2, at: 0.3 }); },
      boing() { tone(300, 0.35, { type: 'sine', vol: 0.5, slide: 500 }); tone(600, 0.2, { type: 'triangle', vol: 0.15, at: 0.05, slide: -300 }); },
      nav() { noise(0.18, { vol: 0.2, freq: 1800 }); tone(880, 0.08, { vol: 0.12, at: 0.04 }); },
    };

    // --- tiny chiptune loop (C – Am – F – G), 8th notes ---
    const BPM = 112, STEP = 60 / BPM / 2;
    const chords = [[48, 55, 60, 64], [45, 52, 57, 60], [41, 48, 53, 57], [43, 50, 55, 59]];
    const melody = [72, 0, 76, 79, 76, 0, 74, 72, 69, 0, 72, 76, 74, 0, 72, 69, 65, 0, 69, 72, 74, 72, 69, 0, 67, 71, 74, 0, 79, 77, 74, 71];
    const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
    function scheduleStep(s, t) {
      const bar = Math.floor(s / 8) % 4, i = s % 8, ch = chords[bar];
      const at = t - ctx.currentTime;
      if (i % 2 === 0) tone(mtof(ch[0] - 12 + (i === 4 ? 12 : 0)), STEP * 0.9, { type: 'triangle', vol: 0.5, at, bus: musicBus });
      tone(mtof(ch[1 + (i % 3)] + 12), STEP * 0.5, { type: 'square', vol: 0.06, at, bus: musicBus });
      const n = melody[s % 32];
      if (n) tone(mtof(n), STEP * 0.85, { type: 'square', vol: 0.14, at, bus: musicBus });
      if (i % 4 === 2) { // hi-hat
        if (!ctx) return; noiseHat(at);
      }
    }
    function noiseHat(at) {
      const t = ctx.currentTime + at, len = Math.floor(ctx.sampleRate * 0.04);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const s = ctx.createBufferSource(); s.buffer = buf;
      const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
      const g = ctx.createGain(); g.gain.value = 0.25;
      s.connect(f); f.connect(g); g.connect(musicBus); s.start(t);
    }
    function startMusic() {
      if (!ctx || musicTimer) return;
      nextNoteTime = ctx.currentTime + 0.1;
      musicTimer = setInterval(() => {
        if (ctx.state !== 'running') return;
        while (nextNoteTime < ctx.currentTime + 0.15) { scheduleStep(step++, nextNoteTime); nextNoteTime += STEP; }
      }, 40);
    }
    function setMuted(m) {
      if (!ctx) return;
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, 0.05);
    }
    function duckMusic(on) { if (ctx) musicBus.gain.setTargetAtTime(on ? 0.05 : 0.16, ctx.currentTime, 0.1); }
    document.addEventListener('visibilitychange', () => {
      if (!ctx) return;
      if (document.hidden) { ctx.suspend(); if (keepAlive) keepAlive.pause(); }
      else { ctx.resume().catch(() => {}); nextNoteTime = ctx.currentTime + 0.1; }
    });
    const running = () => !!ctx && ctx.state === 'running';
    return { init, sfx, setMuted, duckMusic, running };
  })();
  let welcomed = false;
  const gestureTypes = ['touchend', 'click', 'pointerup', 'keydown'];
  const unlockAudio = (e) => {
    Audio.init(true);
    if (!welcomed) {
      welcomed = true;
      const hint = document.getElementById('soundHint'); if (hint) hint.classList.add('off');
      // welcome tune the first time sound becomes possible (skip if the tap hit a button with its own sound)
      if (!(e.target && e.target.closest && e.target.closest('button'))) Audio.sfx.jingle();
    }
    // keep trying on later taps until the browser reports sound is running
    setTimeout(() => { if (Audio.running()) gestureTypes.forEach((t) => window.removeEventListener(t, unlockAudio, true)); }, 200);
  };
  gestureTypes.forEach((t) => window.addEventListener(t, unlockAudio, true));

  // =====================================================================
  // SCREENS
  // =====================================================================
  let current = null;
  function show(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
    current = id;
    if (id === 'home') renderHome();
    if (id === 'game') renderGame();
    if (id === 'rewards') { $('#rewards').scrollTop = 0; renderRewards(); }
  }
  function press(el, fn) {
    el.addEventListener('click', (e) => { e.preventDefault(); Audio.sfx.click(); vibrate(10); fn(e); });
  }

  // ---------- HOME ----------
  function renderHome() { updateLockChip(); }
  function updateLockChip() {
    const chip = $('#homeLockChip');
    if (isLocked()) { chip.classList.remove('hidden'); $('#homeLockTime').textContent = fmt(store.lockUntil - Date.now(), true); }
    else chip.classList.add('hidden');
  }
  press($('#btnPlay'), () => { Audio.sfx.nav(); show('game'); });
  $('#logoBtn').addEventListener('click', () => {
    Audio.init(true); Audio.sfx.boing(); vibrate(15);
    const b = $('#logoBtn'); b.classList.remove('boing'); void b.offsetWidth; b.classList.add('boing');
  });
  press($('#btnRewards'), () => { Audio.sfx.nav(); show('rewards'); });

  // ---------- REWARDS ----------
  // The four reward cards are the exact artwork from the Figma file.
  const tiersEl = $('#tiers');
  TIERS.forEach((t, i) => {
    const d = document.createElement('img');
    d.className = 'tier'; d.src = `assets/r${i + 1}.svg`; d.alt = `${t.title}, unlock on ${t.at} score`;
    d.style.top = i * 88 + 'px';
    d.style.animationDelay = 0.08 * i + 0.1 + 's';
    tiersEl.appendChild(d);
  });
  function renderRewards() {
    $('#ptsVal').textContent = store.total;
    tiersEl.querySelectorAll('.tier').forEach((d, i) => {
      d.classList.toggle('unlocked', store.total >= TIERS[i].at);
      d.style.animation = 'none'; void d.offsetWidth; d.style.animation = '';
    });
  }
  press($('#btnBack'), () => show('home'));
  press($('#btnHowto'), () => $('#sheet').classList.add('open'));
  document.querySelectorAll('#sheet [data-close]').forEach((el) => el.addEventListener('click', () => { Audio.sfx.click(); $('#sheet').classList.remove('open'); }));

  // =====================================================================
  // GAME
  // =====================================================================
  const gameEl = $('#game'), cta = $('#btnCta'), ctaLabel = $('#ctaLabel');
  const reels = [...document.querySelectorAll('.reel')];
  let spinning = false;
  let visible = [[0, 1, 2], [1, 2, 0], [2, 0, 1]]; // per reel: [top, mid, bottom] symbol indexes

  function newGame() { store.game = { results: [] }; save(); }
  function points(mid) {
    const [a, b, c] = mid;
    if (a === b && b === c) return 20;
    if (a === b || b === c) return 10;
    return 5;
  }
  const totalOf = (res) => res.reduce((s, r) => s + r.pts, 0);

  function symImg(i) { const im = document.createElement('img'); im.className = 'sym'; im.src = `assets/${SYMBOLS[i]}.svg`; im.alt = SYMBOLS[i]; return im; }
  function setReel(r, col) {
    const strip = reels[r].querySelector('.strip');
    strip.style.transform = 'translateY(0)';
    strip.replaceChildren(...col.map(symImg));
  }
  function drawVisible() { visible.forEach((col, r) => setReel(r, col)); }

  function setScore(n, animate) {
    const el = $('#scoreVal'), box = $('.scorebox');
    if (n == null) { el.textContent = ''; box.classList.remove('has-score'); return; }
    box.classList.add('has-score');
    if (!animate) { el.textContent = '+' + n; return; }
    const from = parseInt(el.textContent.replace('+', ''), 10) || 0;
    const steps = Math.max(1, Math.round((n - from) / 1));
    let i = 0;
    const iv = setInterval(() => {
      i++;
      const v = Math.round(from + ((n - from) * i) / steps);
      el.textContent = '+' + v;
      if (i % 2 === 0) Audio.sfx.coin(i % 6);
      if (i >= steps) { clearInterval(iv); el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
    }, Math.max(25, 520 / steps));
  }

  function renderGame() {
    clearMarks();
    const g = store.game;
    if (isLocked()) return showDone(false);
    if (store.lockUntil && !isLocked() && store.last && (!g || !g.results.length) && gameEl.classList.contains('is-done')) {
      // lock just expired while on this screen
    }
    gameEl.classList.remove('is-done');
    cta.classList.remove('timer');
    $('#lowerText').textContent = '';
    if (!g) {
      // fresh machine
      setScore(null);
      ctaLabel.textContent = store.last ? 'PLAY AGAIN' : 'START GAME';
      $('#roundText').textContent = `ROUND - 0/${ROUNDS}`;
      drawVisible();
      cta.classList.add('idle-pulse');
      $('#swipeHint').style.opacity = 1;
      return;
    }
    const n = g.results.length;
    const last = g.results[n - 1];
    if (last) visible = last.grid;
    drawVisible();
    if (n) { setScore(totalOf(g.results)); markWin(last, false); } else setScore(null);
    $('#roundText').textContent = `ROUND - ${n}/${ROUNDS}`;
    ctaLabel.textContent = n === 0 ? 'START GAME' : n < ROUNDS ? 'NEXT ROUND >' : 'ALL DONE';
    cta.classList.toggle('idle-pulse', true);
    $('#swipeHint').style.opacity = n < ROUNDS ? 1 : 0;
  }

  function clearMarks() {
    document.querySelectorAll('.sym.win,.sym.dim').forEach((s) => s.classList.remove('win', 'dim'));
    $('#payline').classList.remove('on');
  }
  function markWin(res, fx) {
    const mids = reels.map((r) => r.querySelectorAll('.sym')[1]);
    const [a, b, c] = res.grid.map((col) => col[1]);
    const win = [false, false, false];
    if (a === b) win[0] = win[1] = true;
    if (b === c) win[1] = win[2] = true;
    const any = win.some(Boolean);
    mids.forEach((m, i) => m && (win[i] ? m.classList.add('win') : any && m.classList.add('dim')));
    reels.forEach((r) => { const s = r.querySelectorAll('.sym'); s[0] && s[0].classList.add('dim'); s[2] && s[2].classList.add('dim'); });
    if (fx) $('#payline').classList.add('on');
  }

  async function spin() {
    if (spinning || isLocked()) return;
    if (!store.game || store.game.results.length >= ROUNDS) newGame();
    spinning = true;
    clearMarks();
    cta.classList.remove('idle-pulse'); cta.classList.add('busy');
    $('#swipeHint').style.opacity = 0;
    if (store.game.results.length === 0) setScore(null);

    // decide the outcome first and save it, so a refresh can't re-roll the round
    const grid = [0, 1, 2].map(() => [rand(3), rand(3), rand(3)]);
    const res = { grid, pts: points(grid.map((c) => c[1])) };
    store.game.results.push(res);
    const round = store.game.results.length;
    $('#roundText').textContent = `ROUND - ${round}/${ROUNDS}`;
    bumpRound();
    if (round === ROUNDS) finishGame();
    save();

    Audio.sfx.lever(); Audio.duckMusic(true); vibrate(20);
    $('#monitor').classList.remove('shake'); void $('#monitor').offsetWidth; $('#monitor').classList.add('shake');

    // ticking while reels run
    let tickRate = 1;
    const ticker = setInterval(() => Audio.sfx.tick(tickRate), 75);

    const stops = reels.map((reel, r) => {
      const strip = reel.querySelector('.strip');
      const extra = 14 + r * 6;
      const filler = Array.from({ length: extra }, () => rand(3));
      const order = [...grid[r], ...filler, ...visible[r]];
      strip.replaceChildren(...order.map(symImg));
      const startY = -(order.length - 3) * PITCH;
      const dur = 1150 + r * 420;
      reel.classList.add('blur');
      const anim = strip.animate([
        { transform: `translateY(${startY}px)`, easing: 'cubic-bezier(.35,.05,.4,1)' },
        { transform: 'translateY(14px)', offset: 0.9, easing: 'ease-out' },
        { transform: 'translateY(0px)' },
      ], { duration: dur, fill: 'forwards' });
      setTimeout(() => reel.classList.remove('blur'), dur * 0.8);
      return anim.finished.then(() => {
        strip.style.transform = 'translateY(0)';
        // trim the strip back to 3 symbols
        strip.replaceChildren(...grid[r].map(symImg));
        anim.cancel();
        Audio.sfx.stop(r); vibrate(15);
        tickRate = 1 - (r + 1) * 0.18;
      });
    });
    await Promise.all(stops);
    clearInterval(ticker);
    visible = grid;

    // result feedback
    markWin(res, res.pts > 5);
    const ft = $('#floatText');
    ft.textContent = res.pts === 20 ? 'ALL MATCH! +20' : res.pts === 10 ? 'NICE! +10' : 'NO MATCH +5';
    ft.classList.remove('show'); void ft.offsetWidth; ft.classList.add('show');
    if (res.pts === 20) { Audio.sfx.three(); confetti(120); $('#selector').classList.add('flash'); vibrate([30, 40, 30, 40, 60]); }
    else if (res.pts === 10) { Audio.sfx.two(); confetti(40); $('#selector').classList.add('flash'); vibrate([25, 40, 25]); }
    else { Audio.sfx.none(); }
    setTimeout(() => $('#selector').classList.remove('flash'), 1600);
    await wait(350);
    setScore(totalOf(store.game.results), true);
    Audio.duckMusic(false);

    if (round === ROUNDS) {
      // last round: go straight to the celebration screen, no extra tap
      await wait(1700);
      store.game = null; save();
      Audio.sfx.whoosh();
      spinning = false;
      showDone(true);
      return;
    }
    await wait(500);
    ctaLabel.textContent = 'NEXT ROUND >';
    cta.classList.remove('busy'); cta.classList.add('idle-pulse');
    spinning = false;
  }

  function bumpRound() {
    const r = $('#roundText'); r.classList.remove('bump'); void r.offsetWidth; r.classList.add('bump');
  }
  function finishGame() {
    const results = store.game.results;
    const score = totalOf(results);
    const allMatch = results.some((r) => r.pts === 20);
    store.last = { score, allMatch, results, at: Date.now() };
    store.total += score;
    store.lockUntil = Date.now() + lockMs;
  }

  function headline(last) {
    if (!last) return ['HURRAY!', 'SEE YOU SOON'];
    if (last.allMatch) return ['HURRAY!', "IT'S ALL MATCH"];
    return ['HURRAY!', 'GAME COMPLETE'];
  }

  function showDone(celebrate) {
    const last = store.last;
    gameEl.classList.add('is-done');
    cta.classList.remove('idle-pulse', 'busy'); cta.classList.add('timer');
    const [l1, l2] = headline(last);
    $('#doneL1').textContent = l1; $('#doneL2').textContent = l2;
    $('#doneL3').textContent = last ? `YOU SCORED ${last.score} POINTS` : '';
    $('#lowerText').textContent = 'NEXT UNLOCK';
    $('#roundText').textContent = `ROUND - ${ROUNDS}/${ROUNDS}`;
    if (last) {
      setScore(last.score);
      const lr = last.results[last.results.length - 1];
      if (lr) { visible = lr.grid; drawVisible(); }
    }
    tickTimer();
    if (celebrate) { Audio.sfx.fanfare(); confetti(last && last.allMatch ? 220 : 120); vibrate([40, 60, 40, 60, 120]); }
  }

  function fmt(ms, short) {
    const t = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const p = (n) => String(n).padStart(2, '0');
    return short ? `${p(h)}:${p(m)}:${p(s)}` : `${p(h)} : ${p(m)} : ${p(s)}`;
  }
  function tickTimer() {
    if (current === 'home') updateLockChip();
    if (!gameEl.classList.contains('is-done')) return;
    const left = store.lockUntil - Date.now();
    if (left > 0) ctaLabel.textContent = fmt(left);
    else if (cta.classList.contains('timer')) {
      // unlocked!
      cta.classList.remove('timer');
      ctaLabel.textContent = 'PLAY AGAIN';
      $('#lowerText').textContent = 'UNLOCKED!';
      cta.classList.add('idle-pulse');
      Audio.sfx.two();
    }
  }
  setInterval(tickTimer, 1000);

  function onCta() {
    if (spinning) return;
    if (gameEl.classList.contains('is-done')) {
      if (isLocked()) { Audio.sfx.none(); $('#monitor').classList.remove('shake'); void $('#monitor').offsetWidth; $('#monitor').classList.add('shake'); return; }
      store.game = null; save();
      renderGame();
      return;
    }
    const g = store.game;
    if (g && g.results.length >= ROUNDS) {
      // ALL DONE
      store.game = null; save();
      Audio.sfx.whoosh();
      showDone(true);
      return;
    }
    spin();
  }
  cta.addEventListener('click', () => { Audio.sfx.click(); vibrate(10); onCta(); });

  // swipe down on the machine to spin (like pulling a lever)
  (() => {
    const mon = $('#monitor'); let y0 = null, fired = false;
    mon.addEventListener('pointerdown', (e) => { y0 = e.clientY; fired = false; });
    mon.addEventListener('pointermove', (e) => {
      if (y0 == null || fired) return;
      if (e.clientY - y0 > 40) {
        fired = true; y0 = null;
        if (gameEl.classList.contains('is-done')) return;
        const g = store.game;
        if (!g || g.results.length < ROUNDS) onCta();
      }
    });
    const end = () => { y0 = null; };
    mon.addEventListener('pointerup', end); mon.addEventListener('pointercancel', end);
    mon.style.touchAction = 'none';
  })();

  press($('#btnHome'), () => show('home'));
  const vols = document.querySelectorAll('.vol-btn');
  const paintVol = () => vols.forEach((v) => v.classList.toggle('muted', store.muted));
  vols.forEach((v) => v.addEventListener('click', (e) => {
    e.stopPropagation();
    store.muted = !store.muted; save(); paintVol();
    Audio.init(true); Audio.setMuted(store.muted);
    if (!store.muted) Audio.sfx.jingle();
    vibrate(10);
  }));
  paintVol();

  // =====================================================================
  // CONFETTI
  // =====================================================================
  const cv = $('#confetti'), cx = cv.getContext('2d');
  let parts = [], raf = null;
  function confetti(n) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const colors = ['#FF3993', '#FFD60F', '#2BE46B', '#2EA8FF', '#ffffff', '#FF6331'];
    for (let i = 0; i < n; i++) {
      parts.push({
        x: innerWidth / 2 + (Math.random() - 0.5) * 80, y: innerHeight * 0.42,
        vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4,
        w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
        c: colors[rand(colors.length)], life: 0,
      });
    }
    if (!raf) raf = requestAnimationFrame(drawConfetti);
  }
  function drawConfetti() {
    cx.clearRect(0, 0, innerWidth, innerHeight);
    parts = parts.filter((p) => p.y < innerHeight + 40 && p.life < 260);
    for (const p of parts) {
      p.life++; p.vy += 0.35; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      cx.save(); cx.translate(p.x, p.y); cx.rotate(p.r); cx.scale(1, Math.cos(p.life * 0.15));
      cx.fillStyle = p.c; cx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); cx.restore();
    }
    raf = parts.length ? requestAnimationFrame(drawConfetti) : (cx.clearRect(0, 0, innerWidth, innerHeight), null);
  }

  // =====================================================================
  // BOOT – preload artwork, then show home
  // =====================================================================
  const imgs = ['room.jpg', 'room-top.jpg', 'logo.svg', 'star.svg', 'heart.svg', 'shield.svg', 'cta.svg', 'lower.svg', 'scorebox.svg', 'scoreTitle.svg', 'selector.svg', 'home.svg', 'volume.svg', 'claim.svg', 'r1.svg', 'r2.svg', 'r3.svg', 'r4.svg', 'done-rays.svg'];
  const loads = imgs.map((f) => new Promise((r) => { const i = new Image(); i.onload = i.onerror = r; i.src = 'assets/' + f; }));
  const fonts = document.fonts ? Promise.race([document.fonts.load('20px Pixel'), wait(2500)]) : Promise.resolve();
  Promise.race([Promise.all([...loads, fonts]), wait(6000)]).then(() => {
    show(qs.get('screen') || 'home');
    // Try to start the music straight away. Most phone browsers only allow
    // sound after the first tap, so if it is blocked we wait for that tap.
    Audio.init();
    setTimeout(() => {
      if (Audio.running()) { welcomed = true; $('#soundHint').classList.add('off'); Audio.sfx.jingle(); }
    }, 300);
    $('#loader').classList.add('gone');
    setTimeout(() => $('#loader').remove(), 500);
  });
})();
