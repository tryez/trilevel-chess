import { describe, it, expect } from 'vitest';
import {
  Game, newGame, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, WHITE, BLACK,
  BISHOP_V, KNIGHT_V, KING_V, ROOK_V, QUEEN_V, CORNER_V,
  standardSetup, gameFromSetup, setupFromGame, relayer, validateSetup,
  encodeSetup, decodeSetup, levelLabel, PRESETS, Setup,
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
    expect(CORNER_V.length).toBe(8);
    expect(QUEEN_V.length).toBe(26);
    expect(KNIGHT_V.length).toBe(24);
    expect(KING_V.length).toBe(26);
    expect(new Set(KNIGHT_V.map(String)).size).toBe(24);
  });
  it('bishop rays all keep the square colour', () => {
    for (const [x, y, z] of BISHOP_V) expect(Math.abs(x + y + z) % 2).toBe(0);
  });
});

const empty = (L = 7) => {
  const g = new Game({ W: 8, H: 8, L });
  return g;
};
const targetsOf = (g: Game, x: number, y: number, z: number) =>
  g.legalMoves(g.turn, g.idx(x, y, z)).map(m => [g.X[m.to], g.Y[m.to], g.Z[m.to]].join(','));

describe('3D movement', () => {
  it('rook: 6 lines', () => {
    const g = empty();
    g.put(0, 0, 0, KING, WHITE); g.put(7, 7, 6, KING, BLACK);
    g.put(3, 3, 3, ROOK, WHITE);
    expect(targetsOf(g, 3, 3, 3).length).toBe(7 + 7 + 6);
  });

  it('bishop stays on its colour and uses all 12 same-colour diagonals', () => {
    const g = empty();
    g.put(0, 7, 0, KING, WHITE); g.put(7, 0, 6, KING, BLACK);
    g.put(3, 3, 3, BISHOP, WHITE);
    const t = targetsOf(g, 3, 3, 3).map(s => s.split(',').map(Number));
    expect(t.every(([x, y, z]) => (x + y + z) % 2 === (3 + 3 + 3) % 2)).toBe(true);
    expect(t.some(([x, y, z]) => x === 3 && y === 4 && z === 4)).toBe(true); // (0,+1,+1)
    expect(t.some(([x, y, z]) => x === 4 && y === 3 && z === 2)).toBe(true); // (+1,0,-1)
    expect(t.some(([x, y, z]) => x === 4 && y === 4 && z === 4)).toBe(false); // corner: not allowed
  });

  it('queen slides in all 26 directions', () => {
    const g = empty();
    g.put(0, 7, 0, KING, WHITE); g.put(7, 0, 6, KING, BLACK);
    g.put(3, 3, 3, QUEEN, WHITE);
    const t = new Set(targetsOf(g, 3, 3, 3));
    for (const [dx, dy, dz] of KING_V) expect(t.has([3 + dx, 3 + dy, 3 + dz].join(','))).toBe(true);
    expect(t.has('6,6,6')).toBe(true); // long corner ray
  });

  it('pawn: moves forward or straight up/down; captures flat-diagonal or forward up/down only', () => {
    const g = empty(3);
    g.put(0, 0, 0, KING, WHITE); g.put(7, 7, 2, KING, BLACK);
    g.put(3, 3, 1, PAWN, WHITE);
    // enemies on every forward neighbour
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]]) g.put(3 + dx, 4, 1 + dz, KNIGHT, BLACK);
    const t = new Set(targetsOf(g, 3, 3, 1));
    expect(t).toEqual(new Set(['3,4,1', '2,4,1', '4,4,1', '3,4,2', '3,4,0', '3,3,2', '3,3,0']));
  });

  it('pawn attacks are detected the same way', () => {
    const g = empty(3);
    g.put(3, 3, 1, PAWN, WHITE);
    expect(g.isAttacked(g.idx(3, 4, 2), WHITE)).toBe(true);
    expect(g.isAttacked(g.idx(4, 4, 1), WHITE)).toBe(true);
    expect(g.isAttacked(g.idx(4, 4, 2), WHITE)).toBe(false);
    expect(g.isAttacked(g.idx(3, 4, 1), WHITE)).toBe(false);
  });

  it('knight from layer 0 reaches 2 layers up and down', () => {
    const g = gameFromSetup(standardSetup(5));
    const t = targetsOf(g, 1, 0, 2).map(s => +s.split(',')[2]);
    expect(t).toContain(0); expect(t).toContain(4);
  });
});

describe('kings', () => {
  it('with several kings a king can be captured; the last one obeys check', () => {
    const g = empty();
    g.put(4, 0, 2, KING, WHITE); g.put(4, 0, 3, KING, WHITE);
    g.put(0, 7, 3, KING, BLACK);
    g.put(4, 5, 2, ROOK, BLACK);
    g.markStart();
    g.turn = BLACK;
    const cap = g.legalMoves().find(m => m.to === g.idx(4, 0, 2));
    expect(cap).toBeTruthy();
    g.play(cap!);
    expect(g.kings[WHITE].length).toBe(1);
    expect(g.inCheck(WHITE)).toBe(true);
    g.undo();
    expect(g.kings[WHITE].length).toBe(2);
  });

  it('last king gets checkmated (back rank, 1 layer)', () => {
    const g = empty(1);
    g.put(6, 0, 0, KING, WHITE); g.put(5, 1, 0, PAWN, WHITE); g.put(6, 1, 0, PAWN, WHITE); g.put(7, 1, 0, PAWN, WHITE);
    g.put(0, 7, 0, ROOK, BLACK); g.put(4, 7, 0, KING, BLACK);
    g.markStart();
    g.turn = BLACK;
    g.play(g.legalMoves().find(m => m.to === g.idx(0, 0, 0))!);
    expect(g.status()).toEqual({ kind: 'checkmate', winner: BLACK });
  });
});

describe('setups', () => {
  it('layer labels: 0 in the middle, 0/+1 for two layers', () => {
    expect([0, 1, 2].map(z => levelLabel(z, 3))).toEqual(['-1', '0', '+1']);
    expect([0, 1].map(z => levelLabel(z, 2))).toEqual(['0', '+1']);
    expect([0].map(z => levelLabel(z, 1))).toEqual(['0']);
    expect([0, 7].map(z => levelLabel(z, 8))).toEqual(['-3', '+4']);
  });

  it('default game is one layer of normal chess', () => {
    const g = newGame();
    expect(g.cfg.L).toBe(1);
    expect(g.perft(3)).toBe(8902);
  });

  it('relayer keeps pieces on layer 0 and drops pieces on removed layers', () => {
    const tri = PRESETS[2].setup;
    const { setup, dropped } = relayer(tri, 1);
    expect(dropped).toBe(64);
    expect(setup.pieces.length).toBe(32);
    expect(setup.pieces.every(p => p[2] === 0)).toBe(true);
    const grown = relayer(standardSetup(1), 4).setup;
    expect(grown.pieces.every(p => levelLabel(p[2], 4) === '0')).toBe(true);
  });

  it('round-trips through the game and the share code', () => {
    const s = PRESETS[2].setup;
    const back = setupFromGame(gameFromSetup(s));
    expect(back.pieces.length).toBe(s.pieces.length);
    const code = encodeSetup(s);
    expect(decodeSetup(code)).toEqual(s);
    expect(decodeSetup('garbage')).toBeNull();
  });

  it('validation catches missing kings and pawns on the promotion rank', () => {
    const noBlackKing: Setup = { layers: 1, pieces: [[4, 0, 0, KING, WHITE]] };
    expect(validateSetup(noBlackKing)).toContain('Black needs at least one king.');
    const pawn: Setup = { layers: 1, pieces: [[4, 0, 0, KING, WHITE], [4, 7, 0, KING, BLACK], [0, 7, 0, PAWN, WHITE]] };
    expect(validateSetup(pawn).length).toBe(1);
    const fine: Setup = { layers: 2, pieces: [[4, 0, 0, KING, WHITE], [4, 0, 1, KING, WHITE], [4, 7, 0, KING, BLACK]] };
    expect(validateSetup(fine)).toEqual([]);
  });
});

describe('attack maps', () => {
  it('attacksFrom of all pieces matches isAttacked on every square', () => {
    for (const s of [PRESETS[2].setup, standardSetup(3, [0, 1])]) {
      const g = gameFromSetup(s);
      // play a few moves to open lines
      for (let i = 0; i < 6; i++) g.play(g.legalMoves()[(i * 7) % g.legalMoves().length]);
      for (const c of [WHITE, BLACK] as const) {
        const union = new Set<number>();
        for (const sq of g.cells) {
          const p = g.board[sq];
          if (p && p !== 255 && ((p & 8) ? 1 : 0) === c) for (const t of g.attacksFrom(sq)) union.add(t);
        }
        for (const sq of g.cells) expect(union.has(sq)).toBe(g.isAttacked(sq, c));
      }
    }
  });
});
