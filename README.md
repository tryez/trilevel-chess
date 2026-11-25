# Tri-Level Chess

3D chess in the browser: an 8×8 board with 7 levels (A–G). Each side starts with three armies, on levels C, D and E.

## Run it

```bash
npm install
npm run dev        # local dev server with hot reload
npm test           # rules engine tests (perft vs. standard chess + 3D cases)
npm run build      # produces dist/index.html — one self-contained file
```

## Layout

- `src/engine.ts`: pure rules engine with no rendering code. It uses a padded "mailbox" board, data-driven piece directions, attack detection that works outward from a square, and make/unmake. It can run on a server later unchanged.
- `src/main.ts`: Three.js scene, picking, move highlights, level focus, 2D level boards, menu, and saving to localStorage.
- `test/engine.test.ts`: the 2D mode must reproduce known perft counts, so the move generator is verified against real chess.

## Rules in this version

- 3 kings per side. With 2 or more kings left, kings are ordinary pieces that can be captured. With 1 left, normal check and checkmate rules apply.
- Rook: 6 directions. Bishop: 4 flat diagonals + 8 corner diagonals that climb or descend. Queen: 18 directions. King: 26 neighbouring cells. Knight: 24 jumps.
- Pawn: forward (double step from its start rank), or straight up or down. Captures forward-diagonally on its level or one level up or down.
- Castling and en passant work within a level. Promotion happens on the far rank of any level. 50-move rule (vertical pawn steps don't reset the counter) and threefold repetition.

## Adding a piece

1. Add a type constant and its direction vectors in `engine.ts`.
2. Add a case in `pseudoMoves`.
3. Add the matching reverse check in `isAttacked`.
4. Add a geometry in `GEOS` in `main.ts`.
