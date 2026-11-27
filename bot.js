/*
 * Stockfish integration for Two-Move Chess.
 *
 * Stockfish only understands normal chess (one move per turn), so it is used as
 * a search/evaluation oracle and the two-move logic lives here:
 *
 *  Bot turn: take Stockfish's top first moves, then its top second moves from
 *  each resulting position (same side to move again), and score every pair by
 *  simulating the opponent's reply turn: Stockfish picks the opponent's best
 *  first move(s), then the position is searched again with the opponent to move
 *  again. The pair whose worst-case result is best for the bot gets played.
 *
 *  Win probability: Stockfish's win/draw/loss estimate (UCI_ShowWDL). When the
 *  side to move still has two moves, its best first move is played out and the
 *  position is evaluated with that same side to move again, so the extra move
 *  is counted.
 */
(function (root) {
  'use strict';

  const MATE = 100000;

  /** UCI wrapper around a Stockfish web worker. Searches run one at a time. */
  class Stockfish {
    constructor(url) {
      this.worker = new Worker(url);
      this.listeners = new Set();
      this.chain = Promise.resolve();
      this.worker.onmessage = (e) => {
        const line = typeof e.data === 'string' ? e.data : String(e.data);
        for (const fn of [...this.listeners]) fn(line);
      };
      this.ready = this.init();
    }

    send(cmd) { this.worker.postMessage(cmd); }

    waitFor(pred) {
      return new Promise((resolve) => {
        const fn = (line) => { if (pred(line)) { this.listeners.delete(fn); resolve(line); } };
        this.listeners.add(fn);
      });
    }

    async init() {
      this.send('uci');
      await this.waitFor((l) => l === 'uciok');
      this.send('setoption name UCI_ShowWDL value true');
      this.send('setoption name Hash value 32');
      this.send('isready');
      await this.waitFor((l) => l === 'readyok');
    }

    /**
     * Search a FEN. Returns { best, lines: [{ move, score, wdl, depth }] } where
     * score is in centipawns from the side to move (mates mapped to +-MATE).
     */
    search(fen, { depth = 10, multipv = 1, movetime } = {}) {
      const run = async () => {
        await this.ready;
        const lines = [];
        const onInfo = (l) => {
          if (!l.startsWith('info') || !l.includes(' pv ')) return;
          const t = l.split(' ');
          const get = (k) => { const i = t.indexOf(k); return i >= 0 ? t[i + 1] : null; };
          const k = +(get('multipv') || 1);
          const si = t.indexOf('score');
          let score = 0;
          if (si >= 0) {
            const v = +t[si + 2];
            score = t[si + 1] === 'mate' ? (v > 0 ? MATE - v : -MATE - v) : v;
          }
          const wi = t.indexOf('wdl');
          const wdl = wi >= 0 ? [+t[wi + 1], +t[wi + 2], +t[wi + 3]] : null;
          lines[k - 1] = { move: t[t.indexOf('pv') + 1], score, wdl, depth: +get('depth') };
        };
        this.listeners.add(onInfo);
        this.send(`setoption name MultiPV value ${multipv}`);
        this.send(`position fen ${fen}`);
        this.send(`go depth ${depth}${movetime ? ` movetime ${movetime}` : ''}`);
        const done = await this.waitFor((l) => l.startsWith('bestmove'));
        this.listeners.delete(onInfo);
        const best = done.split(' ')[1];
        return { best: best && best !== '(none)' ? best : null, lines: lines.filter(Boolean) };
      };
      const p = this.chain.then(run);
      this.chain = p.catch(() => {});
      return p;
    }

    stop() { this.send('stop'); }
  }

  function uciToMove(u) {
    const sq = (s) => (8 - +s[1]) * 8 + 'abcdefgh'.indexOf(s[0]);
    return { from: sq(u.slice(0, 2)), to: sq(u.slice(2, 4)), promo: u[4] || null };
  }

  const LEVELS = {
    // first/second: candidate moves considered for the bot's own two moves.
    // opp: how many opponent first moves are tried when checking a reply turn
    // (catches "attack with move 1, capture with move 2" threats).
    easy:   { first: 3, second: 2, opp: 1, depth: 4,  probe: 3, noise: 120 },
    medium: { first: 4, second: 3, opp: 4, depth: 8,  probe: 5, noise: 20 },
    hard:   { first: 6, second: 4, opp: 6, depth: 12, probe: 8, noise: 0 },
  };

  // Settings used for the win-probability estimate (no randomness).
  const ANALYSIS = { first: 4, second: 3, opp: 4, depth: 10, probe: 7, noise: 0 };

  const flip = (wdl) => [wdl[2], wdl[1], wdl[0]];

  class TwoMoveBot {
    constructor(engine) { this.sf = engine; }

    /** {score, wdl} for `me` from a finished game, or null if still running. */
    static terminal(g, me) {
      if (!g.result) return null;
      if (!g.result.winner) return { score: 0, wdl: [0, 1, 0] };
      return g.result.winner === me
        ? { score: MATE, wdl: [1, 0, 0] }
        : { score: -MATE, wdl: [0, 0, 1] };
    }

    /** Stockfish's view of g, converted to `me`'s point of view. */
    async evalFor(g, me, depth) {
      const t = TwoMoveBot.terminal(g, me);
      if (t) return t;
      const r = await this.sf.search(g.toFEN(), { depth });
      const line = r.lines[0];
      if (!line) return { score: 0, wdl: [0, 1, 0] };
      const wdl = line.wdl ? line.wdl.map((x) => x / 1000) : [0.5, 0, 0.5];
      return g.turn === me ? { score: line.score, wdl } : { score: -line.score, wdl: flip(wdl) };
    }

    /**
     * Value for `me` of a position where the opponent is about to start a turn:
     * the worst outcome over the opponent first moves tried (Stockfish's
     * favourites plus every capture, since "capture, then capture again" is the
     * classic two-move tactic), each followed by a fresh search with the
     * opponent to move again.
     */
    async scoreAfterTurn(g, me, cfg) {
      const t = TwoMoveBot.terminal(g, me);
      if (t) return t;
      const r = await this.sf.search(g.toFEN(), { depth: cfg.probe, multipv: cfg.opp });
      if (!r.lines.length) return { score: 0, wdl: [0, 1, 0] };
      const tries = r.lines.map((l) => uciToMove(l.move));
      const seen = new Set(tries.map((m) => `${m.from}-${m.to}-${m.promo || ''}`));
      for (const m of g.legalMoves()) {
        if (!m.capture || (m.promo && m.promo !== 'q')) continue;
        const k = `${m.from}-${m.to}-${m.promo || ''}`;
        if (!seen.has(k)) { seen.add(k); tries.push(m); }
      }
      let worst = null;
      for (const m of tries) {
        const g2 = g.clone();
        if (!g2.move(m)) continue;
        const v = await this.evalFor(g2, me, cfg.probe);
        if (!worst || v.score < worst.score) worst = v;
      }
      return worst || { score: 0, wdl: [0, 1, 0] };
    }

    /**
     * Evaluate every candidate plan (one or two moves) for the side to move.
     * Returns options sorted best-first: [{ moves: [uci...], score, wdl }].
     */
    async planTurn(game, cfg, isCancelled = () => false) {
      const me = game.turn;
      const root = await this.sf.search(game.toFEN(), { depth: cfg.depth, multipv: cfg.first });
      // Classic chess: Stockfish's own search already sees the replies, so its
      // scores are used directly.
      if (game.movesPerTurn === 1) {
        if (isCancelled()) return null;
        return root.lines.map((l) => ({ moves: [l.move], score: l.score, wdl: l.wdl })).sort((a, c) => c.score - a.score);
      }
      const options = [];
      for (const l1 of root.lines) {
        if (isCancelled()) return null;
        const g1 = game.clone();
        if (!g1.move(uciToMove(l1.move))) continue;
        if (g1.turn !== me || g1.result) {
          options.push({ moves: [l1.move], ...(await this.scoreAfterTurn(g1, me, cfg)) });
          continue;
        }
        const r2 = await this.sf.search(g1.toFEN(), { depth: cfg.depth, multipv: cfg.second });
        for (const l2 of r2.lines) {
          if (isCancelled()) return null;
          const g2 = g1.clone();
          if (!g2.move(uciToMove(l2.move))) continue;
          options.push({ moves: [l1.move, l2.move], ...(await this.scoreAfterTurn(g2, me, cfg)) });
        }
      }
      return options.sort((a, b) => b.score - a.score);
    }

    /**
     * Pick the move(s) to play for the side to move.
     * Returns an array of 1-2 move objects ({from,to,promo}), or null if cancelled.
     */
    async chooseTurn(game, level = 'medium', isCancelled = () => false) {
      const cfg = LEVELS[level] || LEVELS.medium;
      const options = await this.planTurn(game, cfg, isCancelled);
      if (!options) return null;
      if (!options.length) {
        const legal = game.legalMoves();
        return legal.length ? [legal[0]] : [];
      }
      for (const o of options) o.pick = o.score + (cfg.noise ? (Math.random() - 0.5) * 2 * cfg.noise : 0);
      options.sort((a, b) => b.pick - a.pick);
      return options[0].moves.map(uciToMove);
    }

    /**
     * Winning chances from White's point of view: { white, black } fractions
     * summing to 1 (draw share folded in), or null if unavailable.
     *
     * Score = best plan found for the side to move, after the opponent's
     * strongest reply tried, mapped through the logistic curve Lichess uses for
     * "win%". Stockfish's own WDL output is not used: it is calibrated for
     * normal chess and saturates at 0/100% in this far sharper variant.
     */
    async winProbability(game, isCancelled = () => false) {
      let cpWhite;
      let plans = [];
      const t = TwoMoveBot.terminal(game, 'w');
      if (t) cpWhite = t.score;
      else {
        const options = await this.planTurn(game, ANALYSIS, isCancelled);
        if (!options || !options.length) return null;
        const sign = game.turn === 'w' ? 1 : -1;
        cpWhite = sign * options[0].score;
        plans = dedupePlans(options).slice(0, 3).map((o) => ({
          moves: o.moves.map(uciToMove),
          san: planSan(game, o.moves),
          cp: sign * o.score,
        }));
      }
      if (game.result && !game.result.winner) return { white: 0.5, black: 0.5, cp: 0, plans };
      return { white: winChance(cpWhite), black: 1 - winChance(cpWhite), cp: cpWhite, plans };
    }

    /**
     * Review one turn: compare the moves actually played from `start` (which
     * led to `end`) with the best plan found. Scores are from the mover's view.
     */
    async reviewTurn(start, end, played, isCancelled = () => false) {
      const me = start.turn;
      const options = await this.planTurn(start, ANALYSIS, isCancelled);
      if (!options) return null;
      const key = played.map(moveKey).join(' ');
      const same = options.find((o) => o.moves.map((u) => moveKey(uciToMove(u))).join(' ') === key);
      const playedScore = same ? same.score : start.movesPerTurn === 1
        ? (await this.evalFor(end, me, ANALYSIS.depth - 1)).score
        : (await this.scoreAfterTurn(end, me, ANALYSIS)).score;
      const best = options.length && options[0].score >= playedScore
        ? { moves: options[0].moves, score: options[0].score }
        : { moves: played.map(moveToUci), score: playedScore };
      const loss = Math.max(0, (winChance(best.score) - winChance(playedScore)) * 100);
      return {
        color: me,
        bestScore: best.score,
        playedScore,
        bestSan: planSan(start, best.moves),
        bestMoves: best.moves.map(uciToMove),
        isBest: !!same && same === options[0] || playedScore >= best.score,
        loss,
      };
    }
  }

  const winChance = (cp) => 1 / (1 + Math.exp(-0.00368208 * cp));
  const moveKey = (m) => `${m.from}-${m.to}-${m.promo || ''}`;
  const moveToUci = (m) => {
    const n = (s) => 'abcdefgh'[s & 7] + (8 - (s >> 3));
    return n(m.from) + n(m.to) + (m.promo || '');
  };

  /** SAN strings for a sequence of UCI moves played from `game`. */
  function planSan(game, ucis) {
    const g = game.clone();
    const out = [];
    for (const u of ucis) {
      const e = g.move(uciToMove(u));
      if (!e) break;
      out.push(e.san);
    }
    return out;
  }

  /** Keep one entry per distinct plan (the same pair can arise twice). */
  function dedupePlans(options) {
    const seen = new Set();
    return options.filter((o) => {
      const k = o.moves.join(' ');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  const api = { Stockfish, TwoMoveBot, uciToMove, moveToUci, winChance, LEVELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TwoMoveBotKit = api;
})(typeof window !== 'undefined' ? window : globalThis);
