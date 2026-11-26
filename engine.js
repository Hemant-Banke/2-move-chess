/*
 * Two-Move Chess engine.
 *
 * Board: array of 64 squares, index = row * 8 + file, row 0 = rank 8 (black's back rank).
 * Piece: { t: 'p'|'n'|'b'|'r'|'q'|'k', c: 'w'|'b' } or null.
 *
 * Turn rules (Marseillais convention for the cases plain chess does not cover):
 *  - Each turn the side to move makes two ordinary, fully legal chess moves.
 *  - Every single move must leave the mover's own king out of check, so a player
 *    in check must escape it with the first move.
 *  - If the first move gives check, the turn ends immediately (otherwise the
 *    second move could capture the king).
 *  - If no legal second move exists, the turn passes after the first move.
 *  - Checkmate / stalemate are judged at the start of a turn: no legal first move.
 *  - En passant: a pawn that made a double step during the opponent's previous
 *    turn may be captured en passant on either move of the current turn.
 *  - Draws: stalemate, threefold repetition (at turn boundaries), insufficient
 *    material, and 50 turns per side without a capture or pawn move.
 */
(function (root) {
  'use strict';

  const FILES = 'abcdefgh';
  const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const KING = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  const onBoard = (r, f) => r >= 0 && r < 8 && f >= 0 && f < 8;
  const sqName = (s) => FILES[s & 7] + (8 - (s >> 3));
  const opp = (c) => (c === 'w' ? 'b' : 'w');

  function initialBoard() {
    const b = new Array(64).fill(null);
    const back = 'rnbqkbnr';
    for (let f = 0; f < 8; f++) {
      b[f] = { t: back[f], c: 'b' };
      b[8 + f] = { t: 'p', c: 'b' };
      b[48 + f] = { t: 'p', c: 'w' };
      b[56 + f] = { t: back[f], c: 'w' };
    }
    return b;
  }

  function findKing(board, c) {
    for (let i = 0; i < 64; i++) {
      const p = board[i];
      if (p && p.t === 'k' && p.c === c) return i;
    }
    return -1;
  }

  function isAttacked(board, s, by) {
    if (s < 0) return false;
    const r = s >> 3, f = s & 7;
    const pr = by === 'w' ? r + 1 : r - 1;
    for (const df of [-1, 1]) {
      const ff = f + df;
      if (onBoard(pr, ff)) {
        const p = board[pr * 8 + ff];
        if (p && p.c === by && p.t === 'p') return true;
      }
    }
    for (const [dr, df] of KNIGHT) {
      const rr = r + dr, ff = f + df;
      if (onBoard(rr, ff)) {
        const p = board[rr * 8 + ff];
        if (p && p.c === by && p.t === 'n') return true;
      }
    }
    for (const [dr, df] of KING) {
      const rr = r + dr, ff = f + df;
      if (onBoard(rr, ff)) {
        const p = board[rr * 8 + ff];
        if (p && p.c === by && p.t === 'k') return true;
      }
    }
    const slide = (dirs, a, b2) => {
      for (const [dr, df] of dirs) {
        let rr = r + dr, ff = f + df;
        while (onBoard(rr, ff)) {
          const p = board[rr * 8 + ff];
          if (p) {
            if (p.c === by && (p.t === a || p.t === b2)) return true;
            break;
          }
          rr += dr; ff += df;
        }
      }
      return false;
    };
    return slide(DIAG, 'b', 'q') || slide(ORTHO, 'r', 'q');
  }

  function applyMove(board, m) {
    const b = board.slice();
    const p = b[m.from];
    b[m.from] = null;
    if (m.epCapture != null) b[m.epCapture] = null;
    b[m.to] = m.promo ? { t: m.promo, c: p.c } : p;
    if (m.castle) {
      const base = m.from & ~7;
      if (m.castle === 'K') { b[base + 5] = b[base + 7]; b[base + 7] = null; }
      else { b[base + 3] = b[base]; b[base] = null; }
    }
    return b;
  }

  function insufficientMaterial(b) {
    const minors = [];
    for (let i = 0; i < 64; i++) {
      const p = b[i];
      if (!p || p.t === 'k') continue;
      if (p.t === 'n' || p.t === 'b') minors.push({ t: p.t, sq: i });
      else return false;
    }
    if (minors.length <= 1) return true;
    if (minors.every((m) => m.t === 'b')) {
      const shade = (m) => ((m.sq >> 3) + (m.sq & 7)) % 2;
      return minors.every((m) => shade(m) === shade(minors[0]));
    }
    return false;
  }

  class Game {
    constructor(opts = {}) {
      this.movesPerTurn = opts.movesPerTurn || 2;
      this.reset(opts.fen);
    }

    reset(fen) {
      this.board = initialBoard();
      this.turn = 'w';
      this.movesLeft = this.movesPerTurn;
      this.castling = { wK: true, wQ: true, bK: true, bQ: true };
      this.ep = [];         // en passant chances created by the opponent's last turn
      this.pendingEp = [];  // double steps made by the side to move this turn
      this.halfmove = 0;    // single moves since last capture / pawn move
      this.turnNumber = 1;
      this.history = [];
      this.result = null;
      this.notice = null;
      this.positions = {};
      this.undoStack = [];
      if (fen) this.loadFEN(fen);
      this._legal = null;
      this.positions[this.positionKey()] = 1;
    }

    loadFEN(fen) {
      const [placement, side, cast = '-', ep = '-'] = fen.trim().split(/\s+/);
      this.board = new Array(64).fill(null);
      let i = 0;
      for (const ch of placement) {
        if (ch === '/') continue;
        if (/\d/.test(ch)) { i += +ch; continue; }
        const c = ch === ch.toUpperCase() ? 'w' : 'b';
        this.board[i++] = { t: ch.toLowerCase(), c };
      }
      this.turn = side === 'b' ? 'b' : 'w';
      this.castling = {
        wK: cast.includes('K'), wQ: cast.includes('Q'),
        bK: cast.includes('k'), bQ: cast.includes('q'),
      };
      this.ep = [];
      if (ep !== '-') {
        const t = (8 - +ep[1]) * 8 + FILES.indexOf(ep[0]);
        this.ep.push({ target: t, pawn: this.turn === 'w' ? t + 8 : t - 8 });
      }
    }

    /**
     * Standard FEN for the current position with the side about to move as the
     * side to move. Used to talk to Stockfish, which only knows one-move turns.
     * The halfmove clock is zeroed so Stockfish never applies its own 50-move rule.
     */
    toFEN() {
      let s = '';
      for (let r = 0; r < 8; r++) {
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const p = this.board[r * 8 + f];
          if (!p) { empty++; continue; }
          if (empty) { s += empty; empty = 0; }
          s += p.c === 'w' ? p.t.toUpperCase() : p.t;
        }
        if (empty) s += empty;
        if (r < 7) s += '/';
      }
      const c = this.castling;
      const cast = (c.wK ? 'K' : '') + (c.wQ ? 'Q' : '') + (c.bK ? 'k' : '') + (c.bQ ? 'q' : '') || '-';
      // FEN holds one en passant square: pick one that is actually capturable now.
      const ep = this.legalMoves().find((m) => m.epCapture != null);
      return `${s} ${this.turn} ${cast} ${ep ? sqName(ep.to) : '-'} 0 ${this.turnNumber}`;
    }

    /** Copy of the game as it stood after the first n single moves. */
    at(n) {
      if (n >= this.history.length) return this.clone();
      const g = new Game({ movesPerTurn: this.movesPerTurn });
      Object.assign(g, JSON.parse(this.undoStack[Math.max(0, n)]));
      g.undoStack = [];
      g._legal = null;
      return g;
    }

    /** Independent copy of the game state (without undo history). */
    clone() {
      const g = new Game({ movesPerTurn: this.movesPerTurn });
      Object.assign(g, JSON.parse(this.snapshot()));
      g.undoStack = [];
      g._legal = null;
      return g;
    }

    positionKey() {
      let s = '';
      for (const p of this.board) s += p ? (p.c === 'w' ? p.t.toUpperCase() : p.t) : '.';
      const c = this.castling;
      return s + this.turn + this.movesLeft +
        (c.wK ? 'K' : '') + (c.wQ ? 'Q' : '') + (c.bK ? 'k' : '') + (c.bQ ? 'q' : '') +
        this.ep.map((e) => e.target).join(',');
    }

    inCheck(c = this.turn) {
      return isAttacked(this.board, findKing(this.board, c), opp(c));
    }

    pseudoMoves(c) {
      const b = this.board;
      const out = [];
      const enemy = opp(c);
      for (let s = 0; s < 64; s++) {
        const p = b[s];
        if (!p || p.c !== c) continue;
        const r = s >> 3, f = s & 7;

        if (p.t === 'p') {
          const dir = c === 'w' ? -1 : 1;
          const startR = c === 'w' ? 6 : 1;
          const promoR = c === 'w' ? 0 : 7;
          const add = (to, extra) => {
            if ((to >> 3) === promoR) {
              for (const pr of 'qrbn') out.push({ from: s, to, promo: pr, ...extra });
            } else out.push({ from: s, to, ...extra });
          };
          const r1 = r + dir;
          if (onBoard(r1, f) && !b[r1 * 8 + f]) {
            add(r1 * 8 + f, {});
            const r2 = r + 2 * dir;
            if (r === startR && !b[r2 * 8 + f]) out.push({ from: s, to: r2 * 8 + f, double: true });
          }
          for (const df of [-1, 1]) {
            const ff = f + df;
            if (!onBoard(r1, ff)) continue;
            const t = r1 * 8 + ff;
            const tp = b[t];
            if (tp && tp.c === enemy) add(t, { capture: true });
            else if (!tp) {
              for (const e of this.ep) {
                const ep = b[e.pawn];
                if (e.target === t && ep && ep.t === 'p' && ep.c === enemy) {
                  out.push({ from: s, to: t, capture: true, epCapture: e.pawn });
                }
              }
            }
          }
          continue;
        }

        if (p.t === 'n' || p.t === 'k') {
          for (const [dr, df] of p.t === 'n' ? KNIGHT : KING) {
            const rr = r + dr, ff = f + df;
            if (!onBoard(rr, ff)) continue;
            const t = rr * 8 + ff;
            const tp = b[t];
            if (!tp) out.push({ from: s, to: t });
            else if (tp.c === enemy) out.push({ from: s, to: t, capture: true });
          }
          if (p.t === 'k') {
            const home = c === 'w' ? 60 : 4;
            if (s === home && !isAttacked(b, s, enemy)) {
              const rook = (sq) => b[sq] && b[sq].t === 'r' && b[sq].c === c;
              if (this.castling[c + 'K'] && !b[s + 1] && !b[s + 2] && rook(s + 3) &&
                  !isAttacked(b, s + 1, enemy) && !isAttacked(b, s + 2, enemy)) {
                out.push({ from: s, to: s + 2, castle: 'K' });
              }
              if (this.castling[c + 'Q'] && !b[s - 1] && !b[s - 2] && !b[s - 3] && rook(s - 4) &&
                  !isAttacked(b, s - 1, enemy) && !isAttacked(b, s - 2, enemy)) {
                out.push({ from: s, to: s - 2, castle: 'Q' });
              }
            }
          }
          continue;
        }

        const dirs = p.t === 'b' ? DIAG : p.t === 'r' ? ORTHO : DIAG.concat(ORTHO);
        for (const [dr, df] of dirs) {
          let rr = r + dr, ff = f + df;
          while (onBoard(rr, ff)) {
            const t = rr * 8 + ff;
            const tp = b[t];
            if (!tp) out.push({ from: s, to: t });
            else {
              if (tp.c === enemy) out.push({ from: s, to: t, capture: true });
              break;
            }
            rr += dr; ff += df;
          }
        }
      }
      return out;
    }

    computeLegal(c) {
      return this.pseudoMoves(c).filter((m) => {
        const nb = applyMove(this.board, m);
        return !isAttacked(nb, findKing(nb, c), opp(c));
      });
    }

    legalMoves() {
      if (this.result) return [];
      if (!this._legal) this._legal = this.computeLegal(this.turn);
      return this._legal;
    }

    /** 1-based index of the move the side to move is about to make within its turn. */
    get moveIndex() {
      return this.movesPerTurn - this.movesLeft + 1;
    }

    san(m, legal) {
      if (m.castle) return m.castle === 'K' ? 'O-O' : 'O-O-O';
      const p = this.board[m.from];
      if (p.t === 'p') {
        let s = m.capture ? FILES[m.from & 7] + 'x' : '';
        s += sqName(m.to);
        if (m.promo) s += '=' + m.promo.toUpperCase();
        return s;
      }
      let s = p.t.toUpperCase();
      const rivals = legal.filter((o) => o.to === m.to && o.from !== m.from && this.board[o.from].t === p.t);
      if (rivals.length) {
        const sameFile = rivals.some((o) => (o.from & 7) === (m.from & 7));
        const sameRank = rivals.some((o) => (o.from >> 3) === (m.from >> 3));
        if (!sameFile) s += FILES[m.from & 7];
        else if (!sameRank) s += 8 - (m.from >> 3);
        else s += sqName(m.from);
      }
      if (m.capture) s += 'x';
      return s + sqName(m.to);
    }

    /** Make a move ({from, to, promo?}). Returns the history entry, or null if illegal. */
    move(req) {
      const legal = this.legalMoves();
      const m = legal.find((x) => x.from === req.from && x.to === req.to &&
        (x.promo || null) === (req.promo || null));
      if (!m) return null;

      this.undoStack.push(this.snapshot());
      const c = this.turn;
      const piece = this.board[m.from];
      const captured = m.epCapture != null ? this.board[m.epCapture] : this.board[m.to];
      const san = this.san(m, legal);
      const index = this.moveIndex;

      this.board = applyMove(this.board, m);

      if (piece.t === 'k') { this.castling[c + 'K'] = false; this.castling[c + 'Q'] = false; }
      for (const s of [m.from, m.to]) {
        if (s === 56) this.castling.wQ = false;
        if (s === 63) this.castling.wK = false;
        if (s === 0) this.castling.bQ = false;
        if (s === 7) this.castling.bK = false;
      }

      this.halfmove = piece.t === 'p' || captured ? 0 : this.halfmove + 1;
      this.pendingEp = this.pendingEp.filter((e) => e.pawn !== m.from);
      if (m.double) this.pendingEp.push({ target: (m.from + m.to) / 2, pawn: m.to });

      const givesCheck = isAttacked(this.board, findKing(this.board, opp(c)), c);
      const entry = {
        color: c, turn: this.turnNumber, index, from: m.from, to: m.to, promo: m.promo || null, san,
        captured: captured ? { t: captured.t, c: captured.c } : null, check: givesCheck,
      };
      this.history.push(entry);
      this.notice = null;
      this._legal = null;

      let endTurn = this.movesLeft <= 1;
      if (!endTurn && givesCheck) {
        endTurn = true;
        this.notice = { type: 'check', color: c };
      }
      if (!endTurn) {
        this.movesLeft--;
        if (this.computeLegal(c).length === 0) {
          endTurn = true;
          this.notice = { type: 'pass', color: c };
        }
      }
      if (endTurn) this.endTurn();

      if (!this.result) {
        if (insufficientMaterial(this.board)) this.result = { winner: null, reason: 'insufficient material' };
        else if (this.halfmove >= 100 * this.movesPerTurn) this.result = { winner: null, reason: '50-move rule' };
      }

      if (this.result && this.result.reason === 'checkmate') entry.san += '#';
      else if (givesCheck) entry.san += '+';
      return entry;
    }

    endTurn() {
      const c = this.turn;
      this.turn = opp(c);
      this.movesLeft = this.movesPerTurn;
      this.ep = this.pendingEp.filter((e) => {
        const p = this.board[e.pawn];
        return p && p.t === 'p' && p.c === c && !this.board[e.target];
      });
      this.pendingEp = [];
      if (this.turn === 'w') this.turnNumber++;
      this._legal = null;

      const key = this.positionKey();
      this.positions[key] = (this.positions[key] || 0) + 1;

      if (this.legalMoves().length === 0) {
        this.result = this.inCheck(this.turn)
          ? { winner: c, reason: 'checkmate' }
          : { winner: null, reason: 'stalemate' };
      } else if (this.positions[key] >= 3) {
        this.result = { winner: null, reason: 'threefold repetition' };
      }
    }

    snapshot() {
      return JSON.stringify({
        board: this.board, turn: this.turn, movesLeft: this.movesLeft, castling: this.castling,
        ep: this.ep, pendingEp: this.pendingEp, halfmove: this.halfmove, turnNumber: this.turnNumber,
        history: this.history, result: this.result, notice: this.notice, positions: this.positions,
      });
    }

    undo() {
      const s = this.undoStack.pop();
      if (!s) return false;
      Object.assign(this, JSON.parse(s));
      this._legal = null;
      return true;
    }
  }

  const api = { Game, sqName, findKing, isAttacked, applyMove };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TwoMoveChess = api;
})(typeof window !== 'undefined' ? window : globalThis);
