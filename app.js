(() => {
  'use strict';
  const { Game, findKing } = window.TwoMoveChess;
  const { Stockfish, TwoMoveBot, winChance } = window.TwoMoveBotKit;

  const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  const NAME = { w: 'White', b: 'Black' };
  const glyph = (t) => GLYPH[t] + '︎'; // text presentation, avoids emoji pawns
  const $ = (sel) => document.querySelector(sel);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const boardEl = $('#board');
  const game = new Game();

  // ---------- UI state ----------
  let view = null;          // null = live position, otherwise number of moves shown
  let selected = null;
  let flipped = false;
  let autoFlip = false;
  let drag = null;
  let promoResolve = null;
  let replayTimer = null;
  let showBest = false;
  let planIndex = 0;        // which suggested plan the arrows show
  let skipAnim = false;
  let lastRendered = { len: -1, key: '' };

  // ---------- Stockfish ----------
  const SF_URL = 'vendor/stockfish/stockfish.js';
  let mode = 'human';       // 'human' | 'bot'
  let colorChoice = 'w';    // 'w' | 'b' | 'random'
  let humanColor = 'w';
  let level = 'medium';
  let botThinking = false;
  let botGen = 0;
  let bot = null, analyst = null, reviewer = null;
  let sfError = null;

  try {
    if (location.protocol === 'file:') throw new Error('file');
    bot = new TwoMoveBot(new Stockfish(SF_URL));
    analyst = new TwoMoveBot(new Stockfish(SF_URL));
    analyst.sf.worker.onerror = bot.sf.worker.onerror = () => { sfError = 'load'; renderOdds(null); renderReview(); };
  } catch (e) {
    sfError = location.protocol === 'file:' ? 'file' : 'load';
  }

  const isBotTurn = () => mode === 'bot' && !game.result && game.turn !== humanColor;
  const isLive = () => view === null;
  const histKey = (g, n = g.history.length) => g.history.slice(0, n).map((h) => `${h.from}-${h.to}-${h.san}`).join(',');
  const shown = () => (isLive() ? game : game.at(view));
  const plyShown = () => (isLive() ? game.history.length : view);

  // ---------- Board construction ----------
  const squares = [];
  for (let i = 0; i < 64; i++) {
    const el = document.createElement('div');
    el.dataset.sq = i;
    boardEl.appendChild(el);
    squares.push(el);
  }

  function lastTurnMoves(g) {
    const h = g.history;
    if (!h.length) return [];
    const last = h[h.length - 1];
    const out = [];
    for (let i = h.length - 1; i >= 0 && h[i].color === last.color && h[i].turn === last.turn; i--) out.unshift(h[i]);
    return out;
  }

  /** Turns as [{start, end, color, turn}] ranges over game.history. */
  function segmentTurns(history) {
    const out = [];
    history.forEach((h, i) => {
      const cur = out[out.length - 1];
      if (cur && cur.color === h.color && cur.turn === h.turn) cur.end = i + 1;
      else out.push({ start: i, end: i + 1, color: h.color, turn: h.turn });
    });
    return out;
  }

  const displayPos = (s) => {
    const r = s >> 3, f = s & 7;
    return { r: flipped ? 7 - r : r, f: flipped ? 7 - f : f };
  };

  // ---------- Rendering ----------
  function render() {
    const g = shown();
    const live = isLive();
    const canMove = live && !isBotTurn() && !game.result;
    const legal = canMove ? game.legalMoves() : [];
    const targets = selected != null ? legal.filter((m) => m.from === selected) : [];
    const movableFrom = new Set(legal.map((m) => m.from));
    const recent = lastTurnMoves(g);
    const lastSquares = new Set(recent.flatMap((m) => [m.from, m.to]));
    const badges = new Map(recent.length > 1 ? recent.map((m) => [m.to, m.index]) : []);
    const checkSq = g.inCheck(g.turn) ? findKing(g.board, g.turn) : -1;

    for (let i = 0; i < 64; i++) {
      const el = squares[i];
      const r = i >> 3, f = i & 7;
      const d = displayPos(i);
      el.style.gridRow = d.r + 1;
      el.style.gridColumn = d.f + 1;

      const tgt = targets.find((m) => m.to === i);
      const cls = ['sq', (r + f) % 2 === 0 ? 'light' : 'dark'];
      if (lastSquares.has(i)) cls.push('last');
      if (i === selected) cls.push('selected');
      if (i === checkSq) cls.push('check');
      if (movableFrom.has(i)) cls.push('movable');
      if (tgt) cls.push('target', tgt.capture ? 'capture' : 'quiet');
      el.className = cls.join(' ');

      const p = g.board[i];
      let html = '';
      if (d.r === 7) html += `<span class="coord file">${'abcdefgh'[f]}</span>`;
      if (d.f === 0) html += `<span class="coord rank">${8 - r}</span>`;
      if (p) html += `<span class="piece ${p.c}${drag && drag.active && drag.from === i ? ' lifted' : ''}">${glyph(p.t)}</span>`;
      if (badges.has(i)) html += `<span class="badge">${badges.get(i)}</span>`;
      el.innerHTML = html;
    }

    // Slide the piece when the shown position advanced by exactly one move.
    const key = histKey(g);
    const len = g.history.length;
    if (!skipAnim && len > 0 && len === lastRendered.len + 1 && key.startsWith(lastRendered.key)) animateMove(g.history[len - 1]);
    skipAnim = false;
    lastRendered = { len, key };

    $('.board-col').classList.toggle('reviewing', !live);
    renderBars(g);
    renderStatus(g);
    renderMoves();
    renderNav();
    renderReview();
    $('#btn-undo').disabled = game.undoStack.length === 0;
    scheduleAnalysis(g);
    renderArrows();
    if (isBotTurn() && !botThinking) playBotTurn();
  }

  function animateMove(h) {
    const pieceEl = squares[h.to].querySelector('.piece');
    if (!pieceEl || !pieceEl.animate) return;
    const a = squares[h.from].getBoundingClientRect();
    const b = squares[h.to].getBoundingClientRect();
    pieceEl.animate(
      [{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: 'none' }],
      { duration: 190, easing: 'cubic-bezier(.2,.7,.3,1)' },
    );
  }

  function renderBars(g) {
    const capturedBy = { w: [], b: [] };
    for (const h of g.history) if (h.captured) capturedBy[h.color].push(h.captured.t);
    const material = (c) => capturedBy[c].reduce((s, t) => s + VALUE[t], 0);
    const diff = material('w') - material('b');

    const bar = (c) => {
      const active = !g.result && g.turn === c;
      const caps = capturedBy[c].sort((a, b) => VALUE[b] - VALUE[a]).map(glyph).join('');
      const adv = c === 'w' ? diff : -diff;
      const pips = active
        ? `<div class="pips" title="Moves left this turn">${Array.from({ length: g.movesPerTurn }, (_, k) =>
            `<span class="pip${k < g.movesLeft ? ' on' : ''}"></span>`).join('')}</div>`
        : '';
      let label = NAME[c];
      if (mode === 'bot') label += c === humanColor ? ' · You' : ' · Stockfish';
      return {
        cls: 'player-bar' + (active ? ' active' : ''),
        html: `<span class="swatch ${c}"></span><span class="name">${label}</span>` +
          `<span class="caps">${caps}</span>${adv > 0 ? `<span class="adv">+${adv}</span>` : ''}${pips}`,
      };
    };
    const top = bar(flipped ? 'w' : 'b'), bottom = bar(flipped ? 'b' : 'w');
    $('#bar-top').className = top.cls; $('#bar-top').innerHTML = top.html;
    $('#bar-bottom').className = bottom.cls; $('#bar-bottom').innerHTML = bottom.html;
  }

  function resultText(g = game) {
    const r = g.result;
    if (!r) return null;
    if (r.reason === 'checkmate') return { title: `${NAME[r.winner]} wins`, sub: 'Checkmate.' };
    const map = {
      stalemate: 'Stalemate — the side to move has no legal move.',
      'threefold repetition': 'The same position occurred three times.',
      'insufficient material': 'Neither side has enough material to checkmate.',
      '50-move rule': '50 turns each without a capture or pawn move.',
    };
    return { title: 'Draw', sub: map[r.reason] || r.reason };
  }

  function renderStatus(g) {
    const el = $('#status');
    const live = isLive();
    const res = resultText(g);
    if (res) {
      el.innerHTML = `<p class="headline">${res.title}</p><div class="sub">${res.sub}</div>`;
      return;
    }
    const c = g.turn;
    let who;
    if (!live) who = `${NAME[c]} to move`;
    else if (mode === 'bot') who = c === humanColor ? 'Your move' : 'Stockfish is thinking';
    else who = `${NAME[c]} to move`;
    const thinking = live && mode === 'bot' && c !== humanColor;
    let html = `<p class="headline">${who}${thinking ? '<span class="thinking"><i></i><i></i><i></i></span>' : ''}</p>` +
      `<div class="sub">${!live ? 'Reviewing · ' : mode === 'bot' ? NAME[c] + ' · ' : ''}Move ${g.moveIndex} of ${g.movesPerTurn}</div>`;
    const n = g.notice;
    if (n && n.type === 'check') html += `<div class="note">${NAME[n.color]}'s first move gave check, so their turn ended early.</div>`;
    if (n && n.type === 'pass') html += `<div class="note">${NAME[n.color]} had no legal second move, so the turn passed.</div>`;
    if (g.inCheck(c)) html += `<div class="note warn">${NAME[c]} is in check — this move must get out of it.</div>`;
    el.innerHTML = html;
  }

  function renderMoves() {
    const el = $('#movelist');
    if (!game.history.length) {
      el.innerHTML = '<div class="empty">No moves yet. White starts with two moves.</div>';
      return;
    }
    const tags = reviewTags();
    const at = plyShown();
    const rows = new Map();
    game.history.forEach((h, idx) => {
      if (!rows.has(h.turn)) rows.set(h.turn, { w: [], b: [] });
      rows.get(h.turn)[h.color].push({ san: h.san, ply: idx + 1, latest: idx === game.history.length - 1 });
    });
    const cell = (list, turn, color) => {
      const moves = list.map((m) =>
        `<span class="mv${m.latest ? ' latest' : ''}${!isLive() && m.ply === at ? ' viewing' : ''}" data-ply="${m.ply}">${esc(m.san)}</span>`).join(' ');
      const t = tags.get(`${turn}${color}`);
      return moves + (t ? `<span class="tag ${t.cls}" title="${t.title}">${t.sym}</span>` : '');
    };
    el.innerHTML = [...rows].map(([t, r]) =>
      `<div class="mrow"><span class="num">${t}.</span><span>${cell(r.w, t, 'w')}</span><span>${cell(r.b, t, 'b')}</span></div>`).join('');
    const viewing = el.querySelector('.viewing');
    if (viewing) scrollListTo(el, viewing);
    else if (isLive()) el.scrollTop = el.scrollHeight;
  }

  /** Scroll only the move list (never the page) so `item` is visible. */
  function scrollListTo(list, item) {
    const top = item.offsetTop, bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 6;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 6;
  }

  $('#movelist').addEventListener('click', (e) => {
    const mv = e.target.closest('.mv');
    if (mv) goTo(+mv.dataset.ply);
  });

  // ---------- Review & replay navigation ----------
  function goTo(n, fromReplay = false) {
    if (!fromReplay) stopReplay();
    const len = game.history.length;
    n = Math.max(0, Math.min(n, len));
    view = n >= len ? null : n;
    selected = null;
    render();
  }

  function renderNav() {
    const len = game.history.length;
    const at = plyShown();
    $('#nav-first').disabled = at === 0;
    $('#nav-prev').disabled = at === 0;
    $('#nav-next').disabled = isLive();
    $('#nav-last').disabled = isLive();
    $('#nav-play').disabled = len === 0;
    $('#nav-play').classList.toggle('playing', !!replayTimer);
    $('#nav-play span').textContent = replayTimer ? 'Pause' : 'Replay';
    const info = $('#nav-info');
    if (isLive()) {
      info.innerHTML = len ? '<span><span class="live-dot"></span>Live game</span>' : '';
    } else {
      const h = game.history[at - 1];
      const where = at === 0 ? 'Start position' : `After ${h.turn}. ${NAME[h.color]} — ${esc(h.san)}`;
      info.innerHTML = `<span class="viewing">${where}</span><span>· move ${at} of ${len}</span>` +
        (replayTimer ? '' : `<button class="link-btn" id="btn-continue" title="Discard the later moves and play on from this position">Play from here</button>`);
      const btn = $('#btn-continue');
      if (btn) btn.onclick = continueFromHere;
    }
  }

  function startReplay() {
    if (!game.history.length) return;
    if (isLive()) view = 0;
    selected = null;
    replayTimer = setInterval(() => {
      const next = plyShown() + 1;
      goTo(next, true);
      if (isLive()) stopReplay();
    }, 900);
    render();
  }

  function stopReplay() {
    if (!replayTimer) return;
    clearInterval(replayTimer);
    replayTimer = null;
    renderNav();
  }

  function continueFromHere() {
    if (isLive()) return;
    const target = view;
    let confirmBtn = $('#btn-continue');
    if (confirmBtn && !confirmBtn.dataset.armed) {
      confirmBtn.dataset.armed = '1';
      confirmBtn.textContent = `Discard ${game.history.length - target} later move${game.history.length - target === 1 ? '' : 's'}?`;
      setTimeout(() => { if (confirmBtn.isConnected) renderNav(); }, 3000);
      return;
    }
    cancelBot();
    while (game.history.length > target && game.undo()) { /* rewind */ }
    view = null;
    selected = null;
    $('#gameover').classList.add('hidden');
    if (mode === 'bot' && !game.result) flipped = humanColor === 'b';
    render();
  }

  $('#nav-first').addEventListener('click', () => goTo(0));
  $('#nav-prev').addEventListener('click', () => goTo(plyShown() - 1));
  $('#nav-next').addEventListener('click', () => goTo(plyShown() + 1));
  $('#nav-last').addEventListener('click', () => goTo(game.history.length));
  $('#nav-play').addEventListener('click', () => (replayTimer ? stopReplay() : startReplay()));

  // ---------- Winning chances & best moves ----------
  let analysisKey = null;
  let analysisGen = 0;
  let analysis = null;      // { key, plans }

  function renderOdds(p) {
    const card = $('.odds');
    if (sfError) {
      $('#odds-meta').textContent = sfError === 'file'
        ? 'Open via a local server to enable Stockfish'
        : 'Stockfish failed to load';
    }
    if (!p) { card.classList.add('stale'); return; }
    card.classList.remove('stale');
    const w = Math.round(p.white * 100);
    $('#seg-w').style.width = w + '%';
    $('#seg-b').style.width = 100 - w + '%';
    $('#pct-w').textContent = w + '%';
    $('#pct-b').textContent = 100 - w + '%';
    $('#odds-cp').textContent = p.final ? '' : fmtCp(p.cp);
    $('#odds-meta').textContent = p.final ? 'Final' : 'Stockfish estimate';
  }

  function fmtCp(cp) {
    if (Math.abs(cp) >= 90000) return cp > 0 ? 'White mates' : 'Black mates';
    return (cp >= 0 ? '+' : '−') + (Math.abs(cp) / 100).toFixed(1);
  }

  function scheduleAnalysis(g) {
    if (!analyst) { renderOdds(null); renderPlans(); return; }
    const key = histKey(g) + '|' + (g.result ? g.result.reason : '');
    if (key === analysisKey) return;
    analysisKey = key;
    analysis = null;
    planIndex = 0;
    const gen = ++analysisGen;
    $('.odds').classList.add('stale');
    if (!sfError) $('#odds-meta').textContent = 'Calculating…';
    renderPlans();
    analyst.sf.stop();
    const stale = () => gen !== analysisGen;
    const snapshot = g.clone();
    analyst.winProbability(snapshot, stale)
      .then((p) => {
        if (stale() || !p) return;
        analysis = { key, plans: p.plans || [], turn: snapshot.turn };
        const out = smoothed(snapshot, p);
        if (snapshot.result) out.final = true;
        renderOdds(out);
        renderPlans();
        renderArrows();
      })
      .catch((e) => console.error(e));
  }

  // Each estimate leans against the side to move (it must survive the reply's
  // double move). Averaging with the last estimate made for the other side
  // cancels most of that swing while still reacting within one turn.
  const cpCache = new Map();

  function smoothed(g, p) {
    cpCache.set(histKey(g), { cp: p.cp, turn: g.turn });
    if (g.result || Math.abs(p.cp) >= 90000) return p;
    for (let n = g.history.length - 1; n >= 0; n--) {
      const prev = cpCache.get(histKey(g, n));
      if (!prev || prev.turn === g.turn) continue;
      if (Math.abs(prev.cp) >= 90000) break;
      const cp = (p.cp + prev.cp) / 2;
      return { white: winChance(cp), black: 1 - winChance(cp), cp };
    }
    return p;
  }

  function renderPlans() {
    const el = $('#plans');
    el.hidden = !showBest;
    if (!showBest) return;
    const g = shown();
    if (sfError) { el.innerHTML = '<li class="empty">Needs Stockfish (open via a local server).</li>'; return; }
    if (g.result) { el.innerHTML = '<li class="empty">Game over — no moves to suggest.</li>'; return; }
    if (!analysis) { el.innerHTML = '<li class="empty">Searching…</li>'; return; }
    if (!analysis.plans.length) { el.innerHTML = '<li class="empty">No suggestion.</li>'; return; }
    el.innerHTML = analysis.plans.map((pl, i) =>
      `<li class="${i === planIndex ? 'on' : ''}" data-i="${i}" title="Show on board">` +
      `<span class="rank">${i + 1}</span>` +
      `<span class="line">${pl.san.map(esc).join('<span class="then">→</span>')}</span>` +
      `<span class="ev">${fmtCp(pl.cp)}</span></li>`).join('');
  }

  $('#plans').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    planIndex = +li.dataset.i;
    renderPlans();
    renderArrows();
  });

  $('#chk-best').addEventListener('change', (e) => {
    showBest = e.target.checked;
    renderPlans();
    renderArrows();
  });

  function renderArrows() {
    const svg = $('#arrows');
    const g = shown();
    if (!showBest || !analysis || g.result || analysis.key !== analysisKey || !analysis.plans[planIndex]) {
      svg.innerHTML = '';
      return;
    }
    const moves = analysis.plans[planIndex].moves;
    svg.innerHTML = moves.map((m, i) => arrowSvg(m.from, m.to, i + 1, moves.length > 1)).reverse().join('');
  }

  function arrowSvg(from, to, n, numbered) {
    const a = displayPos(from), b = displayPos(to);
    const x1 = a.f + 0.5, y1 = a.r + 0.5, x2 = b.f + 0.5, y2 = b.r + 0.5;
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
    const ux = dx / len, uy = dy / len;
    const head = 0.38, half = 0.24;
    const sx = x1 + ux * 0.18, sy = y1 + uy * 0.18;
    const bx = x2 - ux * (head + 0.06), by = y2 - uy * (head + 0.06);
    const tx = x2 - ux * 0.06, ty = y2 - uy * 0.06;
    const px = -uy * half, py = ux * half;
    const f = (v) => v.toFixed(3);
    const mx = sx + (bx - sx) * 0.45, my = sy + (by - sy) * 0.45;
    return `<g class="a${n}">` +
      `<line class="shaft" x1="${f(sx)}" y1="${f(sy)}" x2="${f(bx + ux * 0.02)}" y2="${f(by + uy * 0.02)}"/>` +
      `<polygon class="head" points="${f(tx)},${f(ty)} ${f(bx + px)},${f(by + py)} ${f(bx - px)},${f(by - py)}"/>` +
      (numbered ? `<circle class="num-bg" cx="${f(mx)}" cy="${f(my)}" r=".17"/><text class="num" x="${f(mx)}" y="${f(my)}">${n}</text>` : '') +
      '</g>';
  }

  // ---------- Game review ----------
  let review = null;        // { status, turns, results, lineKey, len, gen, progress }
  let reviewGen = 0;

  const CLASSES = [
    { cls: 'blunder', min: 25, sym: '??', title: 'Blunder' },
    { cls: 'mistake', min: 14, sym: '?', title: 'Mistake' },
    { cls: 'inaccuracy', min: 7, sym: '?!', title: 'Inaccuracy' },
  ];

  function classify(r) {
    if (!r) return null;
    for (const c of CLASSES) if (r.loss >= c.min) return c;
    if (r.isBest || r.loss < 1.5) return { cls: 'best', sym: '★', title: 'Best' };
    return { cls: 'good', sym: '', title: 'Good' };
  }

  const reviewValid = () => review && histKey(game, review.len) === review.lineKey && game.history.length >= review.len;

  function reviewTags() {
    const map = new Map();
    if (!reviewValid()) return map;
    review.turns.forEach((t, i) => {
      const c = review.results[i] && classify(review.results[i]);
      if (c && c.sym) map.set(`${t.turn}${t.color}`, { ...c, title: `${c.title} (−${review.results[i].loss.toFixed(0)}%)` });
    });
    return map;
  }

  async function runReview() {
    if (sfError) return;
    if (!game.history.length) return;
    if (!reviewer) reviewer = new TwoMoveBot(new Stockfish(SF_URL));
    const gen = ++reviewGen;
    const src = game.clone();
    src.undoStack = game.undoStack.slice();
    const turns = segmentTurns(src.history);
    review = { status: 'running', turns, results: [], lineKey: histKey(src), len: src.history.length, done: 0 };
    renderReview();
    const cancelled = () => gen !== reviewGen;
    for (let i = 0; i < turns.length; i++) {
      const t = turns[i];
      const played = src.history.slice(t.start, t.end).map((h) => ({ from: h.from, to: h.to, promo: h.promo || null }));
      let res = null;
      try {
        res = await reviewer.reviewTurn(src.at(t.start), src.at(t.end), played, cancelled);
      } catch (e) { console.error(e); }
      if (cancelled()) return;
      review.results[i] = res;
      review.done = i + 1;
      renderReview();
      renderMoves();
    }
    review.status = 'done';
    review.final = src.result;
    if (activeTab !== 'review') $('#review-dot').hidden = false;
    renderReview();
    renderMoves();
  }

  function cancelReview() {
    reviewGen++;
    if (reviewer) reviewer.sf.stop();
    review = null;
    renderReview();
    renderMoves();
  }

  function renderReview() {
    const body = $('#review-body');
    const meta = $('#review-meta');
    if (sfError) {
      meta.textContent = '';
      body.innerHTML = '<p class="lead">Game review needs Stockfish — open the app via a local server.</p>';
      return;
    }
    if (!review || !reviewValid()) {
      meta.textContent = '';
      const n = segmentTurns(game.history).length;
      body.innerHTML = `<p class="lead">${review ? 'The game changed since the last review. ' : ''}` +
        `Stockfish checks every turn against the best plan it can find and flags inaccuracies, mistakes and blunders.</p>` +
        `<button class="btn primary" id="btn-analyze" ${n ? '' : 'disabled'}>${n ? `Review ${n} turn${n === 1 ? '' : 's'}` : 'Play some moves first'}</button>`;
      const btn = $('#btn-analyze');
      if (btn) btn.onclick = runReview;
      return;
    }

    const { turns, results } = review;
    const running = review.status === 'running';
    const newMoves = game.history.length > review.len;
    meta.textContent = running ? `Turn ${review.done} of ${turns.length}` : `${turns.length} turns`;

    let html = '';
    if (running) {
      html += `<div class="progress"><span style="width:${(review.done / turns.length) * 100}%"></span></div>`;
    }
    html += graphSvg();
    if (!running) html += summaryTable();
    html += detailHtml();
    html += '<div class="review-actions">';
    if (running) html += '<button class="btn" id="btn-review-cancel">Stop</button>';
    else if (newMoves) html += '<button class="btn primary" id="btn-analyze">Include new moves</button>';
    else html += '<button class="btn" id="btn-analyze">Run again</button>';
    html += '</div>';
    body.innerHTML = html;

    const graph = $('#review-graph');
    if (graph) graph.addEventListener('click', onGraphClick);
    const a = $('#btn-analyze'); if (a) a.onclick = runReview;
    const c = $('#btn-review-cancel'); if (c) c.onclick = cancelReview;
    const s = $('#btn-show-best'); if (s) s.onclick = () => {
      const t = review.turns[+s.dataset.turn];
      goTo(t.start);
      if (!showBest) { showBest = true; $('#chk-best').checked = true; renderPlans(); renderArrows(); }
    };
  }

  /** White's win chance (0-100) at the start of each reviewed turn, plus the end. */
  function graphPoints() {
    const pts = [];
    review.turns.forEach((t, i) => {
      const r = review.results[i];
      if (!r) return;
      const cp = t.color === 'w' ? r.bestScore : -r.bestScore;
      pts.push({ i, ply: t.start, cp });
    });
    // Smooth the side-to-move bias like the live bar does.
    const out = pts.map((p, k) => {
      const prev = pts[k - 1];
      const cp = prev && Math.abs(prev.cp) < 90000 && Math.abs(p.cp) < 90000 ? (p.cp + prev.cp) / 2 : p.cp;
      return { ...p, w: winChance(cp) * 100 };
    });
    if (review.status === 'done' && review.final) {
      const w = review.final.winner === 'w' ? 100 : review.final.winner === 'b' ? 0 : 50;
      out.push({ i: review.turns.length, ply: review.len, w });
    }
    return out;
  }

  function graphSvg() {
    const pts = graphPoints();
    const W = 300, H = 100;
    const n = Math.max(pts.length ? pts[pts.length - 1].i : 1, 1);
    const x = (i) => (Math.min(i, n) / n) * W;
    const y = (w) => H - (w / 100) * H;
    let area = '';
    if (pts.length) {
      area = `M0,${H} L0,${y(pts[0].w).toFixed(1)} ` + pts.map((p) => `L${x(p.i).toFixed(1)},${y(p.w).toFixed(1)}`).join(' ') +
        ` L${x(pts[pts.length - 1].i).toFixed(1)},${H} Z`;
    }
    // Mark each flagged turn where its effect shows: the start of the next turn.
    const dots = pts.map((p) => {
      const r = review.results[p.i];
      const c = r && classify(r);
      if (!c || !['blunder', 'mistake', 'inaccuracy'].includes(c.cls)) return '';
      const t = review.turns[p.i];
      const next = pts.find((q) => q.i === p.i + 1) || p;
      return `<circle class="dot ${c.cls}" cx="${x(next.i).toFixed(1)}" cy="${y(next.w).toFixed(1)}" r="3.2"><title>${t.turn}. ${NAME[t.color]}: ${c.title}</title></circle>`;
    }).join('');
    const at = plyShown();
    let cursorI = review.turns.findIndex((t) => at >= t.start && at < t.end);
    if (at >= review.len) cursorI = review.turns.length;
    const cursor = cursorI >= 0 ? `<line class="cursor" x1="${x(cursorI)}" x2="${x(cursorI)}" y1="0" y2="${H}"/>` : '';
    return `<svg class="graph" id="review-graph" data-n="${n}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="White's winning chances through the game">` +
      `<path class="area" d="${area}"/><line class="mid" x1="0" x2="${W}" y1="50" y2="50"/>${cursor}${dots}</svg>`;
  }

  function onGraphClick(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const n = +e.currentTarget.dataset.n || 1;
    const i = Math.round(((e.clientX - rect.left) / rect.width) * n);
    // Point i is the start of turn i: show the position at that moment.
    if (i <= 0) return goTo(0);
    const t = review.turns[i];
    goTo(t ? t.start : review.len);
  }

  function summaryTable() {
    const rows = { w: { acc: [], best: 0, inaccuracy: 0, mistake: 0, blunder: 0 }, b: { acc: [], best: 0, inaccuracy: 0, mistake: 0, blunder: 0 } };
    review.turns.forEach((t, i) => {
      const r = review.results[i];
      if (!r) return;
      const c = classify(r);
      const row = rows[t.color];
      if (row[c.cls] !== undefined) row[c.cls]++;
      row.acc.push(Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * r.loss) - 3.1669)));
    });
    const acc = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) + '%' : '–');
    const who = (c) => (mode === 'bot' ? (c === humanColor ? 'You' : 'Stockfish') : NAME[c]);
    const sw = (v) => `<span class="sw" style="background:var(${v})"></span>`;
    return `<table class="summary"><thead><tr><th></th><th>Accuracy</th><th title="Best">${sw('--c-best')}</th>` +
      `<th title="Inaccuracies">${sw('--c-inacc')}</th><th title="Mistakes">${sw('--c-mistake')}</th><th title="Blunders">${sw('--c-blunder')}</th></tr></thead><tbody>` +
      ['w', 'b'].map((c) => `<tr><td><span class="lbl"><span class="swatch ${c}" style="width:12px;height:12px;border-radius:3px;border:1px solid #0006;display:inline-block"></span>${who(c)}</span></td>` +
        `<td class="acc">${acc(rows[c].acc)}</td><td>${rows[c].best}</td><td>${rows[c].inaccuracy}</td><td>${rows[c].mistake}</td><td>${rows[c].blunder}</td></tr>`).join('') +
      '</tbody></table>';
  }

  function detailHtml() {
    const at = plyShown();
    const i = review.turns.findIndex((t) => at > t.start && at <= t.end);
    if (i < 0 || !review.results[i]) {
      return review.status === 'done'
        ? '<div class="detail">Click the graph or a move to inspect a turn.</div>'
        : '';
    }
    const t = review.turns[i], r = review.results[i];
    const c = classify(r);
    const played = game.history.slice(t.start, t.end).map((h) => esc(h.san)).join(' → ');
    const who = mode === 'bot' ? (t.color === humanColor ? 'You' : 'Stockfish') : NAME[t.color];
    let html = `<div class="detail"><span class="who">${t.turn}. ${who} played ${played}</span>`;
    if (c.sym) html += ` <span class="tag ${c.cls}">${c.sym}</span>`;
    html += ` — ${c.title}${r.loss >= 1.5 ? ` (−${r.loss.toFixed(0)}% winning chance)` : ''}.`;
    if (!(r.isBest || r.loss < 1.5)) {
      html += `<div class="best-line">Best was <b>${r.bestSan.map(esc).join(' → ')}</b>. ` +
        `<button class="link-btn" id="btn-show-best" data-turn="${i}">Show on board</button></div>`;
    }
    return html + '</div>';
  }

  // ---------- Bot ----------
  function cancelBot() {
    botGen++;
    botThinking = false;
    if (bot) bot.sf.stop();
  }

  async function playBotTurn() {
    if (!bot || !isBotTurn() || botThinking) return;
    botThinking = true;
    const gen = ++botGen;
    const color = game.turn;
    if (isLive()) renderStatus(game);
    let moves = null;
    try {
      const started = performance.now();
      moves = await bot.chooseTurn(game.clone(), level, () => gen !== botGen);
      const elapsed = performance.now() - started;
      if (elapsed < 450) await sleep(450 - elapsed);
    } catch (e) {
      console.error(e);
    }
    if (gen !== botGen) return;

    let moved = false;
    for (const m of moves || []) {
      if (game.turn !== color || game.result || gen !== botGen) break;
      if (moved) await sleep(500);
      if (gen !== botGen) return;
      if (game.move(m)) moved = true;
      if (isLive()) selected = null;
      render();
    }
    if (!moved && game.turn === color && !game.result) {
      // Safety net: never stall the game.
      const legal = game.legalMoves();
      if (legal.length) game.move(legal[0]);
    }
    botThinking = false;
    render();
    if (game.result && isLive()) showGameOver();
  }

  // ---------- Moving ----------
  function targetsFrom(s) {
    return game.legalMoves().filter((m) => m.from === s);
  }

  function choosePromotion(color) {
    return new Promise((resolve) => {
      const box = $('#promo-choices');
      box.innerHTML = '';
      for (const t of 'qrbn') {
        const b = document.createElement('button');
        b.innerHTML = `<span class="piece ${color}">${glyph(t)}</span>`;
        b.setAttribute('aria-label', { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[t]);
        b.onclick = () => { $('#promo').classList.add('hidden'); promoResolve = null; resolve(t); };
        box.appendChild(b);
      }
      promoResolve = resolve;
      $('#promo').classList.remove('hidden');
    });
  }

  async function tryMove(from, to, dragged = false) {
    const cands = targetsFrom(from).filter((m) => m.to === to);
    if (!cands.length) return false;
    let promo = null;
    if (cands[0].promo) {
      promo = await choosePromotion(game.turn);
      if (!promo) { selected = null; render(); return false; }
    }
    if (isBotTurn() || !isLive()) return false;
    const prevTurn = game.turn;
    game.move({ from, to, promo });
    selected = null;
    skipAnim = dragged;
    if (autoFlip && mode === 'human' && game.turn !== prevTurn && !game.result) flipped = game.turn === 'b';
    render();
    if (game.result) showGameOver();
    return true;
  }

  function showGameOver() {
    const res = resultText();
    $('#go-title').textContent = res.title;
    $('#go-sub').textContent = res.sub;
    $('#go-review').hidden = !!sfError;
    $('#gameover').classList.remove('hidden');
  }

  // ---------- Pointer input (click + drag) ----------
  function squareAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const sq = el && el.closest('#board > div');
    return sq ? +sq.dataset.sq : null;
  }

  boardEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || promoResolve) return;
    if (!isLive()) { flashNav(); return; }
    if (game.result || isBotTurn()) return;
    const s = squareAt(e.clientX, e.clientY);
    if (s == null) return;

    if (selected != null && selected !== s && targetsFrom(selected).some((m) => m.to === s)) {
      tryMove(selected, s);
      return;
    }
    const p = game.board[s];
    if (p && p.c === game.turn && targetsFrom(s).length) {
      const wasSelected = selected === s;
      selected = s;
      drag = { from: s, startX: e.clientX, startY: e.clientY, active: false, wasSelected, ghost: null };
      boardEl.setPointerCapture(e.pointerId);
      render();
    } else {
      selected = null;
      render();
    }
  });

  function flashNav() {
    const info = $('#nav-info');
    info.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(0)' }], { duration: 220 });
  }

  boardEl.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
      drag.active = true;
      const p = game.board[drag.from];
      const g = document.createElement('span');
      g.className = `piece ${p.c} ghost`;
      g.textContent = glyph(p.t);
      document.body.appendChild(g);
      drag.ghost = g;
      render();
    }
    drag.ghost.style.left = e.clientX + 'px';
    drag.ghost.style.top = e.clientY + 'px';
  });

  function endDrag(e, cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.ghost) d.ghost.remove();
    if (cancelled) { render(); return; }
    if (d.active) {
      const s = squareAt(e.clientX, e.clientY);
      if (s != null && s !== d.from && targetsFrom(d.from).some((m) => m.to === s)) { tryMove(d.from, s, true); return; }
    } else if (d.wasSelected) {
      selected = null;
    }
    render();
  }
  boardEl.addEventListener('pointerup', (e) => endDrag(e, false));
  boardEl.addEventListener('pointercancel', (e) => endDrag(e, true));

  // ---------- Controls ----------
  let confirmTimer = null;
  $('#btn-new').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (game.history.length && !game.result && !confirmTimer) {
      btn.textContent = 'Click again to confirm';
      confirmTimer = setTimeout(() => { btn.textContent = 'New game'; confirmTimer = null; }, 2500);
      return;
    }
    clearTimeout(confirmTimer); confirmTimer = null;
    btn.textContent = 'New game';
    newGame();
  });

  function newGame() {
    cancelBot();
    stopReplay();
    cancelReview();
    game.reset();
    view = null;
    selected = null;
    if (mode === 'bot') {
      if (colorChoice === 'random') pickRandomColor();
      flipped = humanColor === 'b';
    } else if (autoFlip) flipped = false;
    $('#gameover').classList.add('hidden');
    renderSetup();
    render();
  }

  function undo() {
    if (!game.undoStack.length) return;
    cancelBot();
    stopReplay();
    view = null;
    game.undo();
    // Against the bot, rewind to the start of your own turn.
    if (mode === 'bot') {
      while (game.undoStack.length && (game.turn !== humanColor || game.moveIndex !== 1)) game.undo();
    }
    selected = null;
    if (autoFlip && mode === 'human') flipped = game.turn === 'b';
    $('#gameover').classList.add('hidden');
    render();
  }

  // ---------- Sidebar tabs ----------
  let activeTab = 'game';
  function showTab(name) {
    activeTab = name;
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', on);
    });
    document.querySelectorAll('.tabpanel').forEach((p) => p.classList.toggle('on', p.dataset.panel === name));
    if (name === 'review') $('#review-dot').hidden = true;
    if (name === 'game') {
      const v = $('#movelist .viewing');
      if (v) scrollListTo($('#movelist'), v);
      else $('#movelist').scrollTop = $('#movelist').scrollHeight;
    }
  }
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (t) showTab(t.dataset.tab);
  });

  // ---------- Opponent setup ----------
  function pickRandomColor() {
    humanColor = Math.random() < 0.5 ? 'w' : 'b';
  }

  function renderSetup() {
    $('#bot-opts').hidden = mode !== 'bot';
    document.querySelectorAll('#mode button').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === mode);
      b.setAttribute('aria-checked', b.dataset.mode === mode);
    });
    document.querySelectorAll('#color-tiles .tile').forEach((t) => {
      const on = t.dataset.color === colorChoice;
      t.classList.toggle('on', on);
      t.setAttribute('aria-checked', on);
    });
    document.querySelectorAll('#level-tiles .tile').forEach((t) => {
      const on = t.dataset.level === level;
      t.classList.toggle('on', on);
      t.setAttribute('aria-checked', on);
    });
    $('#random-sub').textContent = colorChoice === 'random' ? `You got ${NAME[humanColor]}` : 'Coin flip';
    $('#chk-autoflip').closest('label').style.display = mode === 'bot' ? 'none' : '';
  }

  function applySetup() {
    cancelBot();
    renderSetup();
    if (mode === 'bot') flipped = humanColor === 'b';
    selected = null;
    render();
  }

  $('#mode').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.mode === mode) return;
    if (b.dataset.mode === 'bot' && !bot) {
      $('#odds-meta').textContent = 'Stockfish unavailable — open via a local server';
      return;
    }
    mode = b.dataset.mode;
    applySetup();
  });

  $('#color-tiles').addEventListener('click', (e) => {
    const t = e.target.closest('.tile');
    if (!t) return;
    colorChoice = t.dataset.color;
    if (colorChoice === 'random') pickRandomColor();
    else humanColor = colorChoice;
    applySetup();
  });

  $('#level-tiles').addEventListener('click', (e) => {
    const t = e.target.closest('.tile');
    if (!t) return;
    level = t.dataset.level;
    renderSetup();
  });

  $('#btn-undo').addEventListener('click', undo);
  $('#btn-flip').addEventListener('click', () => { flipped = !flipped; render(); });
  $('#chk-autoflip').addEventListener('change', (e) => {
    autoFlip = e.target.checked;
    if (autoFlip) flipped = game.turn === 'b';
    render();
  });
  $('#go-new').addEventListener('click', newGame);
  $('#go-review').addEventListener('click', () => {
    $('#gameover').classList.add('hidden');
    showTab('review');
    if (!reviewValid() || review.len !== game.history.length) runReview();
  });
  $('#promo').addEventListener('click', (e) => {
    if (e.target.id === 'promo' && promoResolve) {
      const r = promoResolve; promoResolve = null;
      $('#promo').classList.add('hidden');
      r(null);
    }
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (['input', 'select', 'textarea'].includes(tag) && e.target.type !== 'checkbox') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (promoResolve) {
      if (e.key === 'Escape') { const r = promoResolve; promoResolve = null; $('#promo').classList.add('hidden'); r(null); }
      return;
    }
    switch (e.key) {
      case 'ArrowLeft': e.preventDefault(); goTo(plyShown() - 1); break;
      case 'ArrowRight': e.preventDefault(); goTo(plyShown() + 1); break;
      case 'Home': e.preventDefault(); goTo(0); break;
      case 'End': e.preventDefault(); goTo(game.history.length); break;
      case ' ':
        if (tag === 'button') return;
        e.preventDefault();
        replayTimer ? stopReplay() : startReplay();
        break;
      case 'Escape': selected = null; render(); break;
      default:
    }
  });

  renderSetup();
  render();
})();
