import { describe, it, expect } from 'vitest';
import {
  Game, newGame, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, WHITE, BLACK,
  BISHOP_V, KNIGHT_V, KING_V, ROOK_V,
} from '../src/engine';

// With a single level, the engine must behave exactly like normal chess.
const flat = () => new Game({ W: 8, H: 8, L: 1 });

const POSITIONS: [string, string, number[]][] = [
  ['start', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', [20, 400, 8902, 197281]],
  ['kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862]],
  ['pos3 (ep pins)', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238]],
  ['pos4 (promotions)', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467]],
  ['pos5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379]],
];

describe('2D perft matches standard chess', () => {
  for (const [name, fen, counts] of POSITIONS) {
    it(name, () => {
      const g = flat();
      g.loadFEN(fen);
      counts.forEach((n, i) => expect(g.perft(i + 1)).toBe(n));
    });
  }
});

describe('piece vectors', () => {
  it('have the agreed direction counts', () => {
    expect(ROOK_V.length).toBe(6);
    expect(BISHOP_V.length).toBe(12);
    expect(KNIGHT_V.length).toBe(24);
    expect(KING_V.length).toBe(26);
    expect(new Set(KNIGHT_V.map(String)).size).toBe(24);
  });
});

describe('3D game', () => {
  it('starting position: 3 kings each, sensible move count', () => {
    const g = newGame();
    expect(g.kings[WHITE].length).toBe(3);
    expect(g.kings[BLACK].length).toBe(3);
    // per level: 16 pawn forward moves + 4 knight in-level; plus vertical moves
    const moves = g.legalMoves();
    expect(moves.length).toBeGreaterThan(60);
    expect(g.status().kind).toBe('playing');
    expect(g.perft(2)).toBeGreaterThan(0);
  });

  it('lone rook moves on an empty 8x8x7 board', () => {
    const g = new Game({ W: 8, H: 8, L: 7 });
    g.put(0, 0, 0, KING, WHITE); g.put(7, 7, 6, KING, BLACK);
    g.put(3, 3, 3, ROOK, WHITE);
    expect(g.legalMoves(WHITE, g.idx(3, 3, 3)).length).toBe(7 + 7 + 6);
  });

  it('bishop from centre uses 12 rays', () => {
    const g = new Game({ W: 8, H: 8, L: 7 });
    g.put(0, 7, 0, KING, WHITE); g.put(7, 0, 6, KING, BLACK);
    g.put(3, 3, 3, BISHOP, WHITE);
    const ms = g.legalMoves(WHITE, g.idx(3, 3, 3));
    // flat diagonals from d4: 3+3+3+4=13; climbing ones limited by z (3 up, 3 down)
    const tos = new Set(ms.map(m => g.Z[m.to]));
    expect(tos.has(0) && tos.has(6)).toBe(true);
    expect(ms.every(m => g.X[m.to] !== 3 && g.Y[m.to] !== 3)).toBe(true);
  });

  it('knight from the middle level reaches the outer levels exactly', () => {
    const g = newGame();
    const ms = g.legalMoves(WHITE, g.idx(1, 0, 4)); // knight on top army level
    expect(ms.some(m => g.Z[m.to] === 6)).toBe(true);
    const ms2 = g.legalMoves(WHITE, g.idx(1, 0, 2)); // bottom army level
    expect(ms2.some(m => g.Z[m.to] === 0)).toBe(true);
  });

  it('pawns can step straight up and down', () => {
    const g = newGame();
    const ms = g.legalMoves(WHITE, g.idx(0, 1, 4));
    expect(ms.some(m => g.Z[m.to] === 5 && g.Y[m.to] === 1)).toBe(true);
  });

  it('with several kings a king can be captured and moved into attack', () => {
    const g = new Game({ W: 8, H: 8, L: 7 });
    g.put(4, 0, 2, KING, WHITE); g.put(4, 0, 3, KING, WHITE);
    g.put(0, 7, 3, KING, BLACK);
    g.put(4, 5, 2, ROOK, BLACK);
    g.turn = BLACK;
    const cap = g.legalMoves().find(m => m.to === g.idx(4, 0, 2));
    expect(cap).toBeTruthy();
    g.play(cap!);
    expect(g.kings[WHITE].length).toBe(1);
    // the last white king is now in check from the rook? (rook on e1C, king on e1D: adjacent vertically)
    expect(g.inCheck(WHITE)).toBe(true);
    g.undo();
    expect(g.kings[WHITE].length).toBe(2);
  });

  it('last king gets checkmated', () => {
    const g = new Game({ W: 8, H: 8, L: 1 });
    // back-rank mate in a single level
    g.put(6, 0, 0, KING, WHITE); g.put(5, 1, 0, PAWN, WHITE); g.put(6, 1, 0, PAWN, WHITE); g.put(7, 1, 0, PAWN, WHITE);
    g.put(0, 7, 0, ROOK, BLACK); g.put(4, 7, 0, KING, BLACK);
    g.turn = BLACK;
    const m = g.legalMoves().find(m => m.to === g.idx(0, 0, 0))!;
    g.play(m);
    expect(g.status()).toEqual({ kind: 'checkmate', winner: BLACK });
  });

  it('a 3D back-rank mate needs the levels above and below covered too', () => {
    const g = new Game({ W: 8, H: 8, L: 7 });
    g.put(6, 0, 3, KING, WHITE);
    for (const x of [5, 6, 7]) g.put(x, 1, 3, PAWN, WHITE);
    g.put(0, 7, 3, ROOK, BLACK); g.put(0, 7, 6, KING, BLACK);
    g.turn = BLACK;
    g.play(g.legalMoves().find(m => m.to === g.idx(0, 0, 3))!);
    expect(g.inCheck(WHITE)).toBe(true);
    expect(g.status().kind).toBe('playing'); // king escapes up or down
    void QUEEN; void KNIGHT;
  });
});
