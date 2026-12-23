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
// King: any of the 26 neighbouring cells.
export const KING_V: V3[] = [];
for (const dx of [-1,0,1]) for (const dy of [-1,0,1]) for (const dz of [-1,0,1])
  if (dx || dy || dz) KING_V.push([dx, dy, dz]);
const nonZero = (v: V3) => v.filter(c => c !== 0).length;
// Bishop: the 12 diagonals with exactly two non-zero components. These keep the
// square colour ((x+y+z) % 2): 4 flat ones + (0,±1,±1) + (±1,0,±1).
export const BISHOP_V: V3[] = KING_V.filter(v => nonZero(v) === 2);
// Corner diagonals (±1,±1,±1): only the queen (and king, one step) uses these.
export const CORNER_V: V3[] = KING_V.filter(v => nonZero(v) === 3);
// Queen: slides in all 26 directions.
export const QUEEN_V: V3[] = KING_V;
// Knight: every permutation of (±2, ±1, 0) → 24 jumps.
export const KNIGHT_V: V3[] = [];
for (const a of [-2, 2]) for (const b of [-1, 1]) {
  KNIGHT_V.push([a,b,0],[b,a,0],[a,0,b],[b,0,a],[0,a,b],[0,b,a]);
}
export const FILE_NAMES = 'abcdefghij';
export const MAX_LAYERS = 8;

/** Index of the layer labelled 0: the middle one (lower-middle for even counts). */
export const zeroIndex = (L: number) => Math.floor((L - 1) / 2);
/** Human label of layer index z: "0", "+1", "-1", ... */
export function levelLabel(z: number, L: number) {
  const n = z - zeroIndex(L);
  return n > 0 ? '+' + n : String(n);
}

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
  readonly dKnight: number[]; readonly dCorner: number[];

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
    this.dCorner = CORNER_V.map(off);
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
    // corner rays (±1,±1,±1): queen only, or king one step away
    for (const d of this.dCorner) {
      let i = sq + d, first = true;
      while (b[i] === EMPTY) { i += d; first = false; }
      const p = b[i];
      if (p !== OFF && (p & BLACK_BIT) === cbit) {
        const t = p & TYPE_MASK;
        if (t === QUEEN || (first && t === KING)) return true;
      }
    }
    // knights
    for (const d of this.dKnight) {
      const p = b[sq + d];
      if (p !== OFF && p !== EMPTY && (p & BLACK_BIT) === cbit && (p & TYPE_MASK) === KNIGHT) return true;
    }
    // pawns: a pawn of `by` attacks forward ±1 file on its own layer,
    // or straight forward one layer up/down
    const back = by === WHITE ? -this.PW : this.PW;
    for (const d of [1, -1, this.PA, -this.PA]) {
      const p = b[sq + back + d];
      if (p !== OFF && p !== EMPTY && (p & BLACK_BIT) === cbit && (p & TYPE_MASK) === PAWN) return true;
    }
    return false;
  }

  /** Every square the piece on `s` attacks (including squares of its own pieces it defends). */
  attacksFrom(s: number): number[] {
    const b = this.board, p = b[s];
    if (!isPiece(p)) return [];
    const out: number[] = [];
    const ray = (dirs: number[]) => {
      for (const d of dirs) for (let i = s + d; b[i] !== OFF; i += d) { out.push(i); if (b[i] !== EMPTY) break; }
    };
    const step = (dirs: number[]) => { for (const d of dirs) if (b[s + d] !== OFF) out.push(s + d); };
    switch (p & TYPE_MASK) {
      case PAWN: {
        const fwd = colorOf(p) === WHITE ? this.PW : -this.PW;
        step([1, -1, this.PA, -this.PA].map(d => d + fwd));
        break;
      }
      case KNIGHT: step(this.dKnight); break;
      case BISHOP: ray(this.dBishop); break;
      case ROOK: ray(this.dRook); break;
      case QUEEN: ray(this.dRook); ray(this.dBishop); ray(this.dCorner); break;
      case KING: step(this.dKing); break;
    }
    return out;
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
          // captures: forward-diagonal on its own layer, or straight forward one layer up/down
          for (const d of [1, -1, this.PA, -this.PA]) {
            const t = s + fwd + d;
            const q = b[t];
            if (q !== OFF && q !== EMPTY && (q & BLACK_BIT) !== cbit) pawnTo(s, t, true);
            else if (t === this.ep && q === EMPTY) add(s, t, FLAG_EP, true);
          }
          break;
        }
        case KNIGHT: step(s, this.dKnight); break;
        case BISHOP: slide(s, this.dBishop); break;
        case ROOK: slide(s, this.dRook); break;
        case QUEEN: slide(s, this.dRook); slide(s, this.dBishop); slide(s, this.dCorner); break;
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
    if (!this.kings[this.turn].length) return { kind: 'checkmate', winner: (this.turn ^ 1) as Color };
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

  levelLabel(z: number) { return levelLabel(z, this.cfg.L); }

  /** e.g. "e4" on a single layer, "e4(+1)" with several layers. */
  squareName(i: number) {
    const sq = FILE_NAMES[this.X[i]] + (this.Y[i] + 1);
    return this.cfg.L > 1 ? `${sq}(${this.levelLabel(this.Z[i])})` : sq;
  }

  /** Human-readable move, e.g. "Nb1(0)-c3(+1)", "e7xd8=Q". Call before playing it. */
  moveText(m: Move): string {
    const p = this.board[m.from];
    if (m.flags & FLAG_CASTLE) {
      const side = m.to > m.from ? 'O-O' : 'O-O-O';
      return this.cfg.L > 1 ? `${side} (${this.levelLabel(this.Z[m.from])})` : side;
    }
    const letter = ' PNBRQK'[typeOf(p)].replace('P', '');
    let s = letter + this.squareName(m.from) + (m.capture ? 'x' : '-') + this.squareName(m.to);
    if (m.promo) s += '=' + ' PNBRQK'[m.promo];
    if (m.flags & FLAG_EP) s += ' e.p.';
    return s;
  }

  /** Call after placing pieces by hand so repetition counting starts here. */
  markStart() {
    this.undos = []; this.history = []; this.repKeys = [this.positionKey()];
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

// ==================================================================== setups

export const BOARD_W = 8, BOARD_H = 8;

/** A starting position: layer count plus pieces as [x, y, z, type, color], z = layer index from the bottom. */
export interface Setup {
  layers: number;
  pieces: [number, number, number, number, Color][];
}

const BACK_RANK = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK];

/** Pieces of a full standard army on layer index z. */
export function armyOn(z: number): Setup['pieces'] {
  const out: Setup['pieces'] = [];
  for (let x = 0; x < 8; x++) {
    out.push([x, 0, z, BACK_RANK[x], WHITE], [x, 1, z, PAWN, WHITE],
             [x, 6, z, PAWN, BLACK], [x, 7, z, BACK_RANK[x], BLACK]);
  }
  return out;
}

/** Standard army on the given layer labels (0 = middle layer). */
export function standardSetup(layers = 1, armyLabels: number[] = [0]): Setup {
  const z0 = zeroIndex(layers);
  return { layers, pieces: armyLabels.flatMap(l => armyOn(z0 + l)) };
}

export const PRESETS: { name: string; setup: Setup }[] = [
  { name: 'Standard (1 layer)', setup: standardSetup(1) },
  { name: 'Twin boards (2 layers)', setup: standardSetup(2, [0, 1]) },
  { name: 'Tri-level classic (7 layers)', setup: standardSetup(7, [-1, 0, 1]) },
];

export function gameFromSetup(s: Setup): Game {
  const g = new Game({ W: BOARD_W, H: BOARD_H, L: s.layers });
  g.clear();
  for (const [x, y, z, t, c] of s.pieces) g.put(x, y, z, t, c);
  g.markStart();
  return g;
}

export function setupFromGame(g: Game): Setup {
  const pieces: Setup['pieces'] = [];
  for (const i of g.cells) {
    const p = g.board[i];
    if (isPiece(p)) pieces.push([g.X[i], g.Y[i], g.Z[i], typeOf(p), colorOf(p)]);
  }
  return { layers: g.cfg.L, pieces };
}

/** Change the layer count, keeping every piece on the same layer label. */
export function relayer(s: Setup, layers: number): { setup: Setup; dropped: number } {
  const shift = zeroIndex(layers) - zeroIndex(s.layers);
  const pieces = s.pieces
    .map(([x, y, z, t, c]) => [x, y, z + shift, t, c] as Setup['pieces'][number])
    .filter(p => p[2] >= 0 && p[2] < layers);
  return { setup: { layers, pieces }, dropped: s.pieces.length - pieces.length };
}

/** Problems that stop a setup from being played (empty list = fine). */
export function validateSetup(s: Setup): string[] {
  const errs: string[] = [];
  const kings = [0, 0];
  for (const [, y, , t, c] of s.pieces) {
    if (t === KING) kings[c]++;
    if (t === PAWN && y === (c === WHITE ? BOARD_H - 1 : 0)) {
      errs.push(`A ${c === WHITE ? 'white' : 'black'} pawn is standing on its promotion rank.`);
      break;
    }
  }
  if (!kings[WHITE]) errs.push('White needs at least one king.');
  if (!kings[BLACK]) errs.push('Black needs at least one king.');
  if (!errs.length && kings[BLACK] === 1) {
    const g = gameFromSetup(s);
    if (g.isAttacked(g.kings[BLACK][0], WHITE)) errs.push("Black's only king is already attacked, but it's White's move.");
  }
  return errs;
}

const isSetupLike = (v: unknown): v is Setup => {
  const s = v as Setup;
  return !!s && Number.isInteger(s.layers) && s.layers >= 1 && s.layers <= MAX_LAYERS && Array.isArray(s.pieces) &&
    s.pieces.every(p => Array.isArray(p) && p.length === 5 &&
      p[0] >= 0 && p[0] < BOARD_W && p[1] >= 0 && p[1] < BOARD_H && p[2] >= 0 && p[2] < s.layers &&
      p[3] >= PAWN && p[3] <= KING && (p[4] === 0 || p[4] === 1));
};

/** Compact shareable text code for a setup. */
export function encodeSetup(s: Setup): string {
  // one char per piece field keeps the code short: layers, then 5 digits per piece
  return 'T1.' + s.layers + '.' + s.pieces.map(p => p.join('')).join('');
}

export function decodeSetup(code: string): Setup | null {
  const m = /^T1\.(\d)\.(\d*)$/.exec(code.trim());
  if (!m || m[2].length % 5) return null;
  const pieces: Setup['pieces'] = [];
  for (let i = 0; i < m[2].length; i += 5) {
    const d = [...m[2].slice(i, i + 5)].map(Number);
    pieces.push([d[0], d[1], d[2], d[3], d[4] as Color]);
  }
  const s = { layers: +m[1], pieces };
  return isSetupLike(s) ? s : null;
}

export function parseSetup(v: unknown): Setup | null {
  return isSetupLike(v) ? { layers: v.layers, pieces: v.pieces.map(p => [...p] as Setup['pieces'][number]) } : null;
}

export function newGame(): Game {
  return gameFromSetup(standardSetup(1));
}
