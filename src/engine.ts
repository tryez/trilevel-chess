// Pure rules engine for 3D chess. No rendering code in here, so it can also run
// on a server later to validate moves.
//
// Board: padded "mailbox" Uint8Array. Every real cell is surrounded by a 2-cell
// border of OFF cells, so sliding/jumping pieces never need bounds checks and
// every direction is a single integer offset.

export const EMPTY = 0;
export const OFF = 255;
export const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
export const TYPE_MASK = 7;
export const BLACK_BIT = 8;
export const MOVED_BIT = 16;

export const WHITE = 0, BLACK = 1;
export type Color = 0 | 1;

export const typeOf = (p: number) => p & TYPE_MASK;
export const colorOf = (p: number): Color => ((p & BLACK_BIT) ? 1 : 0);
export const isPiece = (p: number) => p !== EMPTY && p !== OFF;

export interface Config {
  W: number; // files (x)
  H: number; // ranks (y), white moves toward +y
  L: number; // levels (z)
}

export const FLAG_NORMAL = 0, FLAG_DOUBLE = 1, FLAG_EP = 2, FLAG_CASTLE = 4;

export interface Move {
  from: number;
  to: number;
  flags: number;
  promo: number;   // piece type to promote to, 0 if none
  capture: boolean;
}

interface Undo {
  m: Move;
  moved: number;      // original byte of moving piece
  captured: number;   // original byte of captured piece (0 if none)
  capSq: number;
  capKingIdx: number; // index in kings list where a captured king was, -1 if none
  rookFrom: number; rookTo: number; rookByte: number;
  ep: number; epVictim: number; halfmove: number;
}

export type Status =
  | { kind: 'playing' }
  | { kind: 'checkmate'; winner: Color }
  | { kind: 'stalemate' }
  | { kind: 'draw50' }
  | { kind: 'repetition' };

// Piece movement as data. Add a new piece type by adding its vectors here.
type V3 = [number, number, number];

export const ROOK_V: V3[] = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
// Bishop: 4 flat diagonals + 8 "corner" diagonals that also climb/descend.
export const BISHOP_V: V3[] = [];
for (const dx of [-1, 1]) for (const dy of [-1, 1]) for (const dz of [-1, 0, 1]) BISHOP_V.push([dx, dy, dz]);
// King: any of the 26 neighbouring cells.
export const KING_V: V3[] = [];
for (const dx of [-1,0,1]) for (const dy of [-1,0,1]) for (const dz of [-1,0,1])
  if (dx || dy || dz) KING_V.push([dx, dy, dz]);
// Knight: every permutation of (±2, ±1, 0) → 24 jumps.
export const KNIGHT_V: V3[] = [];
for (const a of [-2, 2]) for (const b of [-1, 1]) {
  KNIGHT_V.push([a,b,0],[b,a,0],[a,0,b],[b,0,a],[0,a,b],[0,b,a]);
}
// King offsets that are NOT covered by rook or bishop rays (edge diagonals like (1,0,1)).
const KING_ONLY_V: V3[] = KING_V.filter(([x, y, z]) => {
  const n = (x ? 1 : 0) + (y ? 1 : 0) + (z ? 1 : 0);
  const isRook = n === 1;
  const isBishop = x !== 0 && y !== 0; // matches BISHOP_V
  return !isRook && !isBishop;
});

export const LEVEL_NAMES = 'ABCDEFGHIJ';
export const FILE_NAMES = 'abcdefghij';

export class Game {
  readonly cfg: Config;
  readonly PW: number; // padded row width
  readonly PA: number; // padded layer area
  readonly size: number;
  board: Uint8Array;
  // coordinates of each padded index (-1 for border cells)
  readonly X: Int8Array; readonly Y: Int8Array; readonly Z: Int8Array;
  readonly cells: number[]; // all real squares
  turn: Color = WHITE;
  ep = -1;          // en-passant target square
  epVictim = -1;    // square of the pawn that can be captured en passant
  halfmove = 0;
  kings: [number[], number[]] = [[], []];
  private undos: Undo[] = [];
  history: Move[] = [];
  private repKeys: string[] = [];

  readonly dRook: number[]; readonly dBishop: number[]; readonly dKing: number[];
  readonly dKnight: number[]; readonly dKingOnly: number[];

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.PW = cfg.W + 4;
    this.PA = this.PW * (cfg.H + 4);
    this.size = this.PA * (cfg.L + 4);
    this.board = new Uint8Array(this.size).fill(OFF);
    this.X = new Int8Array(this.size).fill(-1);
    this.Y = new Int8Array(this.size).fill(-1);
    this.Z = new Int8Array(this.size).fill(-1);
    this.cells = [];
    for (let z = 0; z < cfg.L; z++) for (let y = 0; y < cfg.H; y++) for (let x = 0; x < cfg.W; x++) {
      const i = this.idx(x, y, z);
      this.board[i] = EMPTY;
      this.X[i] = x; this.Y[i] = y; this.Z[i] = z;
      this.cells.push(i);
    }
    const off = (v: V3) => v[0] + v[1] * this.PW + v[2] * this.PA;
    this.dRook = ROOK_V.map(off);
    this.dBishop = BISHOP_V.map(off);
    this.dKing = KING_V.map(off);
    this.dKnight = KNIGHT_V.map(off);
    this.dKingOnly = KING_ONLY_V.map(off);
  }

  idx(x: number, y: number, z: number) {
    return (x + 2) + (y + 2) * this.PW + (z + 2) * this.PA;
  }

  clear() {
    for (const i of this.cells) this.board[i] = EMPTY;
    this.kings = [[], []];
    this.turn = WHITE; this.ep = -1; this.epVictim = -1; this.halfmove = 0;
    this.undos = []; this.history = []; this.repKeys = [];
  }

  put(x: number, y: number, z: number, type: number, color: Color, moved = false) {
    const i = this.idx(x, y, z);
    this.board[i] = type | (color ? BLACK_BIT : 0) | (moved ? MOVED_BIT : 0);
    if (type === KING) this.kings[color].push(i);
  }

  /** Standard back rank + pawns on each of the given levels. */
  setupStandard(levels: number[]) {
    this.clear();
    const back = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK];
    for (const z of levels) for (let x = 0; x < 8; x++) {
      this.put(x, 0, z, back[x], WHITE);
      this.put(x, 1, z, PAWN, WHITE);
      this.put(x, 6, z, PAWN, BLACK);
      this.put(x, 7, z, back[x], BLACK);
    }
    this.repKeys = [this.positionKey()];
  }

  /** Load a standard 2D FEN onto level 0 (used for testing against known perft numbers). */
  loadFEN(fen: string) {
    this.clear();
    const [placement, side, castling, ep] = fen.split(' ');
    const map: Record<string, number> = { p: PAWN, n: KNIGHT, b: BISHOP, r: ROOK, q: QUEEN, k: KING };
    placement.split('/').forEach((row, r) => {
      let x = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) { x += +ch; continue; }
        const t = map[ch.toLowerCase()];
        const c: Color = ch === ch.toLowerCase() ? BLACK : WHITE;
        const y = 7 - r;
        let moved = true;
        if (t === PAWN) moved = false;
        if (t === KING && x === 4 && y === (c ? 7 : 0))
          moved = !(c ? /[kq]/.test(castling) : /[KQ]/.test(castling));
        if (t === ROOK && y === (c ? 7 : 0)) {
          if (x === 7) moved = !castling.includes(c ? 'k' : 'K');
          if (x === 0) moved = !castling.includes(c ? 'q' : 'Q');
        }
        this.put(x, y, 0, t, c, moved);
        x++;
      }
    });
    this.turn = side === 'b' ? BLACK : WHITE;
    if (ep && ep !== '-') {
      const x = ep.charCodeAt(0) - 97, y = +ep[1] - 1;
      this.ep = this.idx(x, y, 0);
      this.epVictim = this.idx(x, y === 2 ? 3 : 4, 0);
    }
    this.repKeys = [this.positionKey()];
  }

  // ---------------------------------------------------------------- attacks

  /** Is square `sq` attacked by any piece of color `by`? Works outward from the square. */
  isAttacked(sq: number, by: Color): boolean {
    const b = this.board;
    const cbit = by ? BLACK_BIT : 0;
    // rook-like rays
    for (const d of this.dRook) {
      let i = sq + d, first = true;
      while (b[i] === EMPTY) { i += d; first = false; }
      const p = b[i];
      if (p !== OFF && (p & BLACK_BIT) === cbit) {
        const t = p & TYPE_MASK;
        if (t === ROOK || t === QUEEN || (first && t === KING)) return true;
      }
    }
    // bishop-like rays
    for (const d of this.dBishop) {
      let i = sq + d, first = true;
      while (b[i] === EMPTY) { i += d; first = false; }
      const p = b[i];
      if (p !== OFF && (p & BLACK_BIT) === cbit) {
        const t = p & TYPE_MASK;
        if (t === BISHOP || t === QUEEN || (first && t === KING)) return true;
      }
    }
    // remaining king neighbours
    for (const d of this.dKingOnly) {
      const p = b[sq + d];
      if (p !== OFF && p !== EMPTY && (p & BLACK_BIT) === cbit && (p & TYPE_MASK) === KING) return true;
    }
    // knights
    for (const d of this.dKnight) {
      const p = b[sq + d];
      if (p !== OFF && p !== EMPTY && (p & BLACK_BIT) === cbit && (p & TYPE_MASK) === KNIGHT) return true;
    }
    // pawns: a pawn of `by` attacks forward (fwd) ±1 file, level -1/0/+1
    const back = by === WHITE ? -this.PW : this.PW;
    for (const dx of [-1, 1]) for (const dz of [-this.PA, 0, this.PA]) {
      const p = b[sq + back + dx + dz];
      if (p !== OFF && p !== EMPTY && (p & BLACK_BIT) === cbit && (p & TYPE_MASK) === PAWN) return true;
    }
    return false;
  }

  /** "Last king" rules apply to a side once it has exactly one king left. */
  isLastKingMode(c: Color) { return this.kings[c].length === 1; }

  inCheck(c: Color = this.turn): boolean {
    return this.isLastKingMode(c) && this.isAttacked(this.kings[c][0], (c ^ 1) as Color);
  }

  /** Kings of color c currently under attack (shown as a warning in multi-king mode). */
  attackedKings(c: Color): number[] {
    return this.kings[c].filter(k => this.isAttacked(k, (c ^ 1) as Color));
  }

  // ---------------------------------------------------------------- move gen

  pseudoMoves(c: Color = this.turn, onlyFrom = -1): Move[] {
    const out: Move[] = [];
    const b = this.board;
    const cbit = c ? BLACK_BIT : 0;
    const add = (from: number, to: number, flags = FLAG_NORMAL, capture = false, promo = 0) =>
      out.push({ from, to, flags, promo, capture });
    const slide = (s: number, dirs: number[]) => {
      for (const d of dirs) {
        let i = s + d;
        while (b[i] === EMPTY) { add(s, i); i += d; }
        const p = b[i];
        if (p !== OFF && (p & BLACK_BIT) !== cbit) add(s, i, FLAG_NORMAL, true);
      }
    };
    const step = (s: number, dirs: number[]) => {
      for (const d of dirs) {
        const p = b[s + d];
        if (p === EMPTY) add(s, s + d);
        else if (p !== OFF && (p & BLACK_BIT) !== cbit) add(s, s + d, FLAG_NORMAL, true);
      }
    };
    const fwd = c === WHITE ? this.PW : -this.PW;
    const lastRank = c === WHITE ? this.cfg.H - 1 : 0;
    const startRank = c === WHITE ? 1 : this.cfg.H - 2;
    const pawnTo = (s: number, t: number, capture: boolean, flags = FLAG_NORMAL) => {
      if (this.Y[t] === lastRank) for (const pr of [QUEEN, ROOK, BISHOP, KNIGHT]) add(s, t, flags, capture, pr);
      else add(s, t, flags, capture);
    };

    const list = onlyFrom >= 0 ? [onlyFrom] : this.cells;
    for (const s of list) {
      const p = b[s];
      if (p === EMPTY || p === OFF || (p & BLACK_BIT) !== cbit) continue;
      switch (p & TYPE_MASK) {
        case PAWN: {
          const one = s + fwd;
          if (b[one] === EMPTY) {
            pawnTo(s, one, false);
            if (this.Y[s] === startRank && b[one + fwd] === EMPTY) add(s, one + fwd, FLAG_DOUBLE);
          }
          // straight up / down without advancing
          for (const dz of [this.PA, -this.PA]) if (b[s + dz] === EMPTY) add(s, s + dz);
          for (const dx of [-1, 1]) for (const dz of [-this.PA, 0, this.PA]) {
            const t = s + fwd + dx + dz;
            const q = b[t];
            if (q !== OFF && q !== EMPTY && (q & BLACK_BIT) !== cbit) pawnTo(s, t, true);
            else if (t === this.ep && q === EMPTY) add(s, t, FLAG_EP, true);
          }
          break;
        }
        case KNIGHT: step(s, this.dKnight); break;
        case BISHOP: slide(s, this.dBishop); break;
        case ROOK: slide(s, this.dRook); break;
        case QUEEN: slide(s, this.dRook); slide(s, this.dBishop); break;
        case KING: {
          step(s, this.dKing);
          this.castlingMoves(s, c, add);
          break;
        }
      }
    }
    return out;
  }

  private castlingMoves(s: number, c: Color, add: (f: number, t: number, fl: number) => void) {
    const b = this.board;
    const k = b[s];
    if (k & MOVED_BIT) return;
    if (this.X[s] !== 4 || this.Y[s] !== (c === WHITE ? 0 : this.cfg.H - 1) || this.cfg.W !== 8) return;
    const strict = this.isLastKingMode(c); // check-related rules only for the last king
    const opp = (c ^ 1) as Color;
    if (strict && this.isAttacked(s, opp)) return;
    const rookOk = (r: number) => {
      const p = b[r];
      return p !== OFF && typeOf(p) === ROOK && colorOf(p) === c && !(p & MOVED_BIT);
    };
    // king side
    if (rookOk(s + 3) && b[s + 1] === EMPTY && b[s + 2] === EMPTY &&
        !(strict && this.isAttacked(s + 1, opp))) add(s, s + 2, FLAG_CASTLE);
    // queen side
    if (rookOk(s - 4) && b[s - 1] === EMPTY && b[s - 2] === EMPTY && b[s - 3] === EMPTY &&
        !(strict && this.isAttacked(s - 1, opp))) add(s, s - 2, FLAG_CASTLE);
  }

  legalMoves(c: Color = this.turn, onlyFrom = -1): Move[] {
    const pseudo = this.pseudoMoves(c, onlyFrom);
    if (!this.isLastKingMode(c)) return pseudo; // with 2+ kings, kings are just capturable pieces
    const opp = (c ^ 1) as Color;
    const out: Move[] = [];
    for (const m of pseudo) {
      this.make(m);
      if (!this.isAttacked(this.kings[c][0], opp)) out.push(m);
      this.unmake();
    }
    return out;
  }

  // ---------------------------------------------------------------- make / unmake

  make(m: Move) {
    const b = this.board;
    const moved = b[m.from];
    const c = colorOf(moved);
    const u: Undo = {
      m, moved, captured: 0, capSq: m.to, capKingIdx: -1,
      rookFrom: -1, rookTo: -1, rookByte: 0,
      ep: this.ep, epVictim: this.epVictim, halfmove: this.halfmove,
    };
    if (m.flags & FLAG_EP) u.capSq = this.epVictim;
    u.captured = b[u.capSq];
    if (u.captured !== EMPTY) {
      b[u.capSq] = EMPTY;
      if (typeOf(u.captured) === KING) {
        const list = this.kings[colorOf(u.captured)];
        u.capKingIdx = list.indexOf(u.capSq);
        list.splice(u.capKingIdx, 1);
      }
    }
    b[m.from] = EMPTY;
    b[m.to] = m.promo ? (m.promo | (c ? BLACK_BIT : 0) | MOVED_BIT) : (moved | MOVED_BIT);
    if (typeOf(moved) === KING) {
      const list = this.kings[c];
      list[list.indexOf(m.from)] = m.to;
    }
    if (m.flags & FLAG_CASTLE) {
      const kingSide = m.to > m.from;
      u.rookFrom = kingSide ? m.from + 3 : m.from - 4;
      u.rookTo = kingSide ? m.from + 1 : m.from - 1;
      u.rookByte = b[u.rookFrom];
      b[u.rookFrom] = EMPTY;
      b[u.rookTo] = u.rookByte | MOVED_BIT;
    }
    if (m.flags & FLAG_DOUBLE) {
      this.ep = (m.from + m.to) >> 1;
      this.epVictim = m.to;
    } else { this.ep = -1; this.epVictim = -1; }
    // 50-move counter: reset on capture or forward pawn move (vertical pawn steps don't count as progress)
    const pawnAdvance = typeOf(moved) === PAWN && this.Y[m.to] !== this.Y[m.from];
    this.halfmove = (u.captured !== EMPTY || pawnAdvance) ? 0 : this.halfmove + 1;
    this.turn = (this.turn ^ 1) as Color;
    this.undos.push(u);
  }

  unmake() {
    const u = this.undos.pop();
    if (!u) return;
    const b = this.board, m = u.m;
    const c = colorOf(u.moved);
    this.turn = c;
    b[m.from] = u.moved;
    b[m.to] = EMPTY;
    if (typeOf(u.moved) === KING) {
      const list = this.kings[c];
      list[list.indexOf(m.to)] = m.from;
    }
    if (u.captured !== EMPTY) {
      b[u.capSq] = u.captured;
      if (u.capKingIdx >= 0) this.kings[colorOf(u.captured)].splice(u.capKingIdx, 0, u.capSq);
    }
    if (u.rookFrom >= 0) { b[u.rookTo] = EMPTY; b[u.rookFrom] = u.rookByte; }
    this.ep = u.ep; this.epVictim = u.epVictim; this.halfmove = u.halfmove;
  }

  // ---------------------------------------------------------------- game-level API (UI)

  play(m: Move) {
    this.make(m);
    this.history.push(m);
    this.repKeys.push(this.positionKey());
  }

  undo() {
    if (!this.history.length) return;
    this.unmake();
    this.history.pop();
    this.repKeys.pop();
  }

  positionKey(): string {
    let s = String(this.turn) + ':' + this.ep + ':';
    for (const i of this.cells) s += String.fromCharCode(48 + this.board[i]);
    return s;
  }

  status(): Status {
    const moves = this.legalMoves();
    if (moves.length === 0) {
      if (this.inCheck()) return { kind: 'checkmate', winner: (this.turn ^ 1) as Color };
      return { kind: 'stalemate' };
    }
    if (this.halfmove >= 100) return { kind: 'draw50' };
    const key = this.repKeys[this.repKeys.length - 1];
    if (this.repKeys.filter(k => k === key).length >= 3) return { kind: 'repetition' };
    return { kind: 'playing' };
  }

  squareName(i: number) {
    return FILE_NAMES[this.X[i]] + (this.Y[i] + 1) + LEVEL_NAMES[this.Z[i]];
  }

  /** Human-readable move, e.g. "Nb1C-c3D", "e7Dxd8E=Q", "O-O (D)". Call before playing it. */
  moveText(m: Move): string {
    const p = this.board[m.from];
    if (m.flags & FLAG_CASTLE) return (m.to > m.from ? 'O-O' : 'O-O-O') + ' (' + LEVEL_NAMES[this.Z[m.from]] + ')';
    const letter = ' PNBRQK'[typeOf(p)].replace('P', '');
    let s = letter + this.squareName(m.from) + (m.capture ? 'x' : '-') + this.squareName(m.to);
    if (m.promo) s += '=' + ' PNBRQK'[m.promo];
    if (m.flags & FLAG_EP) s += ' e.p.';
    return s;
  }

  perft(depth: number): number {
    if (depth === 0) return 1;
    const moves = this.legalMoves();
    if (depth === 1) return moves.length;
    let n = 0;
    for (const m of moves) { this.make(m); n += this.perft(depth - 1); this.unmake(); }
    return n;
  }
}

/** The game mode: 8×8 boards, 7 levels, armies on levels 2–4 (C, D, E). */
export const GAME_CONFIG: Config = { W: 8, H: 8, L: 7 };
export const START_LEVELS = [2, 3, 4];

export function newGame(): Game {
  const g = new Game(GAME_CONFIG);
  g.setupStandard(START_LEVELS);
  return g;
}
