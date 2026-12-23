import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  Game, Move, Status, Setup, Color, typeOf, colorOf, isPiece,
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, WHITE, BLACK,
  FILE_NAMES, FLAG_CASTLE, MAX_LAYERS, PRESETS, BOARD_W, BOARD_H,
  standardSetup, gameFromSetup, relayer, validateSetup, encodeSetup, decodeSetup,
  parseSetup, armyOn, levelLabel, zeroIndex,
} from './engine';
import { SKIES, SkyId, makeSky, IMAGE_SKIES, loadImageSky, fileToSky, storeCustomSky, loadCustomSky, deleteCustomSky } from './sky';

type View = 'plates' | 'cubes';
type Tool = { kind: 'move' } | { kind: 'erase' } | { kind: 'place'; type: number; color: Color };

// ------------------------------------------------------------------ state

const W = BOARD_W, H = BOARD_H;
let setup: Setup = standardSetup(1);   // starting position of the current game
let game: Game = gameFromSetup(setup);
let editing = false;
let editSetup: Setup = setup;
let edit: Game = game;                  // preview board while editing
let tool: Tool = { kind: 'move' };
let selected = -1;
let targets = new Map<number, Move[]>(); // target square -> moves (several when promoting)
let focus = -1;                          // -1 = all layers
let view: View = 'plates';
// Empty space between layers and between neighbouring cells, per view.
const DEFAULT_GAPS: Record<View, { layer: number; cell: number }> = { plates: { layer: 2.36, cell: 0.04 }, cubes: { layer: 0, cell: 0 } };
const gaps: Record<View, { layer: number; cell: number }> = { plates: { ...DEFAULT_GAPS.plates }, cubes: { ...DEFAULT_GAPS.cubes } };
const GAP_RANGE: Record<View, { layer: [number, number]; cell: [number, number] }> = {
  plates: { layer: [0.5, 4], cell: [0, 1] },
  cubes: { layer: [0, 3], cell: [0, 1] },
};
const CELL_H: Record<View, number> = { plates: 0.04, cubes: 1 }; // cell thickness
const pitch = () => 1 + gaps[view].cell;                       // distance between cell centres
const layerPitch = () => CELL_H[view] + gaps[view].layer;      // distance between layer centres
let showEnemy = false;                   // overlay: squares the opponent attacks
let showMine = false;
// background: 'solid', a generated sky id, 'img:<file>' for a bundled photo, or 'custom' for the player's own image
let sky: string = 'solid';
let hasCustomSky = false;
let customThumb = '';
let skyColor = '#0c1517';                    // overlay: squares the side to move attacks
let inspected = -1;                      // enemy piece whose attacks are shown
let inspectSet = new Set<number>();
let over: Status | null = null;
const log: string[] = [];
const cur = () => (editing ? edit : game);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const clone = (s: Setup): Setup => ({ layers: s.layers, pieces: s.pieces.map(p => [...p] as Setup['pieces'][number]) });
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const NAMES: Record<number, string> = { [PAWN]: 'pawn', [KNIGHT]: 'knight', [BISHOP]: 'bishop', [ROOK]: 'rook', [QUEEN]: 'queen', [KING]: 'king' };
const GLYPH = ' ♟♞♝♜♛♚';

// ------------------------------------------------------------------ three.js setup

const canvas = $<HTMLCanvasElement>('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#0c1517');
const fog = new THREE.Fog('#0c1517', 45, 90);
scene.fog = fog;
type SkyTex = { texture: THREE.Texture; fog: string };
const skyCache = new Map<string, SkyTex>();
const skyPending = new Set<string>();
const PROCEDURAL = new Set<string>(SKIES.map(k => k.id).filter(id => id !== 'solid'));
const maxSkyWidth = () => Math.min(4096, renderer.capabilities.maxTextureSize);
function loadSky(id: string): Promise<SkyTex> {
  if (PROCEDURAL.has(id)) return makeSky(id as Exclude<SkyId, 'solid'>);
  if (id === 'custom') return loadCustomSky().then(b => { if (!b) throw new Error('no image'); return fileToSky(b, maxSkyWidth()); });
  const img = IMAGE_SKIES.find(k => k.id === id);
  if (!img) return Promise.reject(new Error('unknown sky'));
  return loadImageSky(img.url, maxSkyWidth());
}
function applySky() {
  if (sky === 'solid') {
    scene.background = new THREE.Color(skyColor);
    fog.color.set(skyColor);
    return;
  }
  const id = sky, cached = skyCache.get(id);
  if (cached) { scene.background = cached.texture; fog.color.set(cached.fog); return; }
  if (skyPending.has(id)) return;
  skyPending.add(id);
  if (menuReady) renderMenu();
  loadSky(id).then(r => {
    skyCache.set(id, r);
    if (sky === id) applySky();
  }).catch(() => {
    if (sky === id) { sky = 'solid'; applySky(); toast('That background couldn’t be loaded.'); savePrefs(); }
  }).finally(() => { skyPending.delete(id); if (menuReady) renderMenu(); });
}
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 4;
controls.maxDistance = 55;

scene.add(new THREE.HemisphereLight('#dff6ff', '#203033', 1.6));
const sun = new THREE.DirectionalLight('#fff3e0', 2.2);
sun.position.set(6, 20, 10);
scene.add(sun);
const rim = new THREE.DirectionalLight('#7fd6d0', 0.9);
rim.position.set(-10, 4, -12);
scene.add(rim);

function resetCamera() {
  const height = (cur().cfg.L - 1) * layerPitch();
  let k = Math.max(0.8, (Math.max(8, height) + 8) / 22.4);
  if (camera.aspect < 1) k *= 1.5;
  camera.position.set(10 * k, 11 * k, 20 * k);
  controls.target.set(0, 0, 0);
  controls.update();
}
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ piece geometry (simple lathe shapes)

const ni = (g: THREE.BufferGeometry) => (g.index ? g.toNonIndexed() : g);
const lathe = (pts: [number, number][]) =>
  ni(new THREE.LatheGeometry(pts.map(([r, h]) => new THREE.Vector2(r, h)), 32));
const ball = (r: number, y: number, sy = 1) => { const g = new THREE.SphereGeometry(r, 24, 16); g.scale(1, sy, 1); g.translate(0, y, 0); return ni(g); };
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return ni(g); };
const base: [number, number][] = [[0, 0], [0.34, 0], [0.34, 0.06], [0.29, 0.1], [0.23, 0.13]];

function knightHead() {
  const s = new THREE.Shape();
  s.moveTo(-0.18, 0.2); s.lineTo(0.17, 0.2); s.lineTo(0.12, 0.4); s.lineTo(0.31, 0.5);
  s.lineTo(0.31, 0.63); s.lineTo(0.12, 0.78); s.lineTo(0.03, 0.92); s.lineTo(-0.04, 0.82);
  s.lineTo(-0.17, 0.74); s.lineTo(-0.23, 0.48); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.16, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 2 });
  g.translate(0, 0, -0.08);
  return ni(g);
}

const GEOS: Record<number, THREE.BufferGeometry> = {
  [PAWN]: mergeGeometries([lathe([...base, [0.15, 0.3], [0.11, 0.42], [0.18, 0.45], [0.11, 0.49], [0, 0.5]]), ball(0.14, 0.6)])!,
  [ROOK]: mergeGeometries([
    lathe([...base, [0.2, 0.25], [0.19, 0.58], [0.26, 0.62], [0.26, 0.78], [0, 0.78]]),
    ...[0, 1, 2, 3].map(i => { const a = i * Math.PI / 2 + Math.PI / 4; return box(0.1, 0.1, 0.1, Math.cos(a) * 0.2, 0.83, Math.sin(a) * 0.2); }),
  ])!,
  [KNIGHT]: mergeGeometries([lathe([...base, [0.21, 0.2], [0.23, 0.24], [0, 0.24]]), knightHead()])!,
  [BISHOP]: mergeGeometries([lathe([...base, [0.15, 0.3], [0.12, 0.48], [0.2, 0.51], [0.12, 0.55], [0, 0.55]]), ball(0.15, 0.7, 1.35), ball(0.05, 0.93)])!,
  [QUEEN]: mergeGeometries([lathe([...base, [0.16, 0.32], [0.12, 0.62], [0.22, 0.66], [0.14, 0.7], [0.17, 0.78], [0.25, 0.92], [0, 0.87]]), ball(0.07, 0.96)])!,
  [KING]: mergeGeometries([lathe([...base, [0.17, 0.32], [0.13, 0.66], [0.23, 0.7], [0.15, 0.74], [0.2, 0.9], [0, 0.92]]), box(0.06, 0.24, 0.06, 0, 1.03, 0), box(0.18, 0.06, 0.06, 0, 1.06, 0)])!,
};
for (const g of Object.values(GEOS)) g.computeVertexNormals();

const mat = (color: string, opts: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.05, ...opts });
const PIECE_MAT = {
  normal: [mat('#f2ead8'), mat('#23282b', { roughness: 0.25, metalness: 0.2, emissive: '#1d3a40', emissiveIntensity: 0.6 })],
  faded: [mat('#f2ead8', { transparent: true, opacity: 0.13, depthWrite: false }), mat('#23282b', { transparent: true, opacity: 0.13, depthWrite: false })],
  selected: [mat('#f2ead8', { emissive: '#2f7dff', emissiveIntensity: 0.55 }), mat('#23282b', { emissive: '#2f7dff', emissiveIntensity: 0.7 })],
  inspected: [mat('#f2ead8', { emissive: '#ff2d55', emissiveIntensity: 0.5 }), mat('#23282b', { emissive: '#ff2d55', emissiveIntensity: 0.75 })],
};

// ------------------------------------------------------------------ board cells
// Every cell goes into exactly one "bucket" mesh per refresh. Buckets differ only
// in opacity, so we get per-cell opacity with a handful of instanced draws.

type Bucket = 'light' | 'dark' | 'faded' | 'soft' | 'strong';
const BUCKETS: Bucket[] = ['light', 'dark', 'faded', 'soft', 'strong'];
const OPACITY: Record<View, Record<Bucket, number>> = {
  plates: { light: 0.45, dark: 0.45, faded: 0.05, soft: 0.62, strong: 0.82 },
  cubes: { light: 0.02, dark: 0.09, faded: 0.008, soft: 0.16, strong: 0.45 },
};
const bucketMat = Object.fromEntries(BUCKETS.map(b => [b, new THREE.MeshStandardMaterial({
  transparent: true, depthWrite: false, roughness: 0.2, metalness: 0,
})])) as Record<Bucket, THREE.MeshStandardMaterial>;
const bucketIds: Record<Bucket, number[]> = { light: [], dark: [], faded: [], soft: [], strong: [] };
let meshes = {} as Record<Bucket, THREE.InstancedMesh>;
const cellMatrix = new Map<number, THREE.Matrix4>();

// Editable board colours, one palette per view.
interface Palette {
  light: string; lightOp: number; lightEdge: string; lightEdgeOp: number;
  dark: string; darkOp: number; darkEdge: string; darkEdgeOp: number;
}
const DEFAULT_PALETTE: Record<View, Palette> = {
  plates: { light: '#d6e8e4', lightOp: 0.45, lightEdge: '#9fe3da', lightEdgeOp: 0.3, dark: '#5f8f89', darkOp: 0.45, darkEdge: '#9fe3da', darkEdgeOp: 0.3 },
  cubes: { light: '#f2f0ea', lightOp: 0.27, lightEdge: '#d0d0d0', lightEdgeOp: 0, dark: '#4a2c1a', darkOp: 0, darkEdge: '#ffffff', darkEdgeOp: 0 },
};
const colors: Record<View, Palette> = { plates: { ...DEFAULT_PALETTE.plates }, cubes: { ...DEFAULT_PALETTE.cubes } };
const HEX = /^#[0-9a-f]{6}$/i;

const COL = {
  last: new THREE.Color('#e2ec7a'), threat: new THREE.Color('#ff4d6a'), mine: new THREE.Color('#3b82f6'), both: new THREE.Color('#a855f7'),
  insp: new THREE.Color('#ff4d6a'), inspSel: new THREE.Color('#ff2d95'),
  sel: new THREE.Color('#5ec8ff'), move: new THREE.Color('#4ade80'), risky: new THREE.Color('#f5b942'),
  cap: new THREE.Color('#ff8a4c'), warn: new THREE.Color('#ff3b3b'),
};

const root = new THREE.Group();
const boardGroup = new THREE.Group();
const piecesGroup = new THREE.Group();
const labelsGroup = new THREE.Group();
scene.add(root);
root.add(boardGroup, piecesGroup, labelsGroup);
let frames: THREE.LineSegments[] = [];
let layoutKey = '';

const Lc = () => cur().cfg.L;
const levelY = (z: number) => (z - (Lc() - 1) / 2) * layerPitch();
const cellPos = (sq: number) => {
  const g = cur();
  return new THREE.Vector3((g.X[sq] - (W - 1) / 2) * pitch(), levelY(g.Z[sq]), ((H - 1) / 2 - g.Y[sq]) * pitch());
};
const PIECE_SCALE: Record<View, number> = { plates: 1, cubes: 0.76 };
/** Where a piece's base sits for square sq. */
const piecePos = (sq: number) => {
  const p = cellPos(sq);
  p.y += view === 'plates' ? 0.02 : -0.5 + 0.06;
  return p;
};

/** Rebuild cell meshes and frames when the layer count, view or spacing changes. */
function buildLayout() {
  const g = cur(), L = g.cfg.L;
  const key = `${view}:${L}:${gaps[view].layer}:${gaps[view].cell}`;
  if (key === layoutKey) return;
  layoutKey = key;
  boardGroup.traverse(o => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose(); });
  boardGroup.clear();
  const cellGeo = new THREE.BoxGeometry(1, CELL_H[view], 1);
  meshes = {} as Record<Bucket, THREE.InstancedMesh>;
  for (const b of BUCKETS) {
    const im = new THREE.InstancedMesh(cellGeo, bucketMat[b], W * H * L);
    im.setColorAt(0, COL.move); // allocate instance colours
    im.count = 0;
    im.userData.bucket = b;
    im.renderOrder = b === 'strong' || b === 'soft' ? 2 : 1;
    meshes[b] = im;
    boardGroup.add(im);
  }
  cellMatrix.clear();
  for (const sq of g.cells) cellMatrix.set(sq, new THREE.Matrix4().makeTranslation(cellPos(sq)));

  // one outline mesh per layer and square colour, so light and dark edges get their own colour
  frames = [];
  const cellEdges = new THREE.EdgesGeometry(cellGeo);
  for (let z = 0; z < L; z++) for (const light of [true, false]) {
    const parts: THREE.BufferGeometry[] = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
      if (((x + y + z) % 2 === 1) === light) parts.push(cellEdges.clone().translate((x - (W - 1) / 2) * pitch(), 0, ((H - 1) / 2 - y) * pitch()));
    const f = new THREE.LineSegments(mergeGeometries(parts)!, new THREE.LineBasicMaterial({ transparent: true, depthWrite: false }));
    f.position.y = levelY(z);
    f.userData = { z, light };
    f.renderOrder = 3;
    frames.push(f);
    boardGroup.add(f);
  }
}

// labels
const labelCache = new Map<string, THREE.SpriteMaterial>();
function label(text: string, color = '#cfe6e2', size = 0.55) {
  const key = text + color;
  let m = labelCache.get(key);
  if (!m) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.font = '700 84px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'rgba(5,12,14,.6)';
    ctx.strokeText(text, 128, 68);
    ctx.fillStyle = color;
    ctx.fillText(text, 128, 68);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    m = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    labelCache.set(key, m);
  }
  const s = new THREE.Sprite(m);
  s.scale.set(size * 2, size, 1);
  return s;
}

const ringGeo = new THREE.TorusGeometry(0.38, 0.045, 10, 36);
const warnMat = new THREE.MeshStandardMaterial({ color: '#ff6b5a', emissive: '#ff3b2a', emissiveIntensity: 1.2, transparent: true, opacity: 0.85 });

interface Anim { obj: THREE.Object3D; from: THREE.Vector3; to: THREE.Vector3; t0: number; }
let anims: Anim[] = [];
interface AnimReq { move: Move; fromPos: THREE.Vector3; rook?: [THREE.Vector3, number] }
interface Ctx { threats: Set<number>; mine: Set<number>; warn: Set<number>; last?: Move }

function context(): Ctx {
  if (editing) return { threats: new Set(), mine: new Set(), warn: new Set() };
  const g = game;
  const threats = new Set<number>(), mine = new Set<number>();
  if (!over) for (const sq of g.cells) {
    if (showEnemy && g.isAttacked(sq, (g.turn ^ 1) as Color)) threats.add(sq);
    if (showMine && g.isAttacked(sq, g.turn)) mine.add(sq);
  }
  return { threats, mine, warn: new Set(g.attackedKings(g.turn)), last: g.history[g.history.length - 1] };
}

function render3D(ctx: Ctx, anim?: AnimReq) {
  buildLayout();
  const g = cur(), L = g.cfg.L;
  const pal = colors[view];
  const cL = new THREE.Color(pal.light), cD = new THREE.Color(pal.dark);
  for (const b of BUCKETS) bucketMat[b].opacity = OPACITY[view][b];
  bucketMat.light.opacity = pal.lightOp;
  bucketMat.dark.opacity = pal.darkOp;
  bucketMat.faded.opacity = Math.min(OPACITY[view].faded, pal.darkOp * 0.2);

  for (const b of BUCKETS) bucketIds[b].length = 0;
  for (const sq of g.cells) {
    const z = g.Z[sq];
    const onFocus = focus < 0 || focus === z;
    const light = (g.X[sq] + g.Y[sq] + z) % 2 === 1;
    let b: Bucket = light ? 'light' : 'dark', c = light ? cL : cD;
    if (sq === selected) { b = 'strong'; c = COL.sel; }
    else if (sq === inspected) { b = 'strong'; c = COL.inspSel; }
    else if (inspectSet.has(sq)) { b = 'strong'; c = COL.insp; }
    else if (targets.has(sq)) {
      b = 'strong';
      c = targets.get(sq)![0].capture ? COL.cap : ctx.threats.has(sq) ? COL.risky : COL.move;
    }
    else if (ctx.warn.has(sq)) { b = 'strong'; c = COL.warn; }
    else if (!onFocus) b = 'faded';
    else if (ctx.threats.has(sq) && ctx.mine.has(sq)) { b = 'soft'; c = COL.both; }
    else if (ctx.threats.has(sq)) { b = 'soft'; c = COL.threat; }
    else if (ctx.mine.has(sq)) { b = 'soft'; c = COL.mine; }
    else if (ctx.last && (sq === ctx.last.from || sq === ctx.last.to)) { b = 'soft'; c = COL.last; }
    const i = bucketIds[b].length;
    bucketIds[b].push(sq);
    meshes[b].setMatrixAt(i, cellMatrix.get(sq)!);
    meshes[b].setColorAt(i, c);
  }
  for (const b of BUCKETS) {
    const im = meshes[b];
    im.count = bucketIds[b].length;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
  }
  for (const f of frames) {
    const { z, light } = f.userData as { z: number; light: boolean };
    const m = f.material as THREE.LineBasicMaterial;
    const op = light ? pal.lightEdgeOp : pal.darkEdgeOp;
    m.color.set(light ? pal.lightEdge : pal.darkEdge);
    m.opacity = (focus < 0 || focus === z ? 1 : 0.15) * op;
    f.visible = op > 0;
  }


  // labels: layer numbers beside each layer, file/rank letters on the focused (or 0) layer
  labelsGroup.clear();
  if (L > 1) for (let z = 0; z < L; z++) {
    const s = label(levelLabel(z, L), z === zeroIndex(L) ? '#7ef0a0' : '#e8f3f1', 0.9);
    s.position.set(-(W / 2) * pitch() - 1.2, levelY(z), (H / 2) * pitch() + 0.2);
    s.material.opacity = focus < 0 || focus === z ? 1 : 0.25;
    labelsGroup.add(s);
  }
  const cz = focus >= 0 ? focus : zeroIndex(L);
  const ly = levelY(cz) - CELL_H[view] / 2;
  for (let x = 0; x < W; x++) {
    const s = label(FILE_NAMES[x], '#93aeab', 0.42);
    s.position.set((x - (W - 1) / 2) * pitch(), ly, (H / 2) * pitch() + 0.45);
    labelsGroup.add(s);
  }
  for (let y = 0; y < H; y++) {
    const s = label(String(y + 1), '#93aeab', 0.42);
    s.position.set(-(W / 2) * pitch() - 0.45, ly, ((H - 1) / 2 - y) * pitch());
    labelsGroup.add(s);
  }

  // pieces
  piecesGroup.clear();
  anims = [];
  const scale = PIECE_SCALE[view];
  for (const sq of g.cells) {
    const p = g.board[sq];
    if (!isPiece(p)) continue;
    const c = colorOf(p);
    const faded = focus >= 0 && focus !== g.Z[sq] && !targets.has(sq);
    const m = new THREE.Mesh(GEOS[typeOf(p)], (sq === selected ? PIECE_MAT.selected : sq === inspected ? PIECE_MAT.inspected : faded && !inspectSet.has(sq) ? PIECE_MAT.faded : PIECE_MAT.normal)[c]);
    m.position.copy(piecePos(sq));
    m.scale.setScalar(scale);
    if (typeOf(p) === KNIGHT) m.rotation.y = c === WHITE ? Math.PI / 2 : -Math.PI / 2;
    m.userData = { sq, piece: true };
    piecesGroup.add(m);
    if (anim && sq === anim.move.to) anims.push({ obj: m, from: anim.fromPos, to: m.position.clone(), t0: performance.now() });
    if (anim?.rook && sq === anim.rook[1]) anims.push({ obj: m, from: anim.rook[0], to: m.position.clone(), t0: performance.now() });
    if (ctx.warn.has(sq)) {
      const r = new THREE.Mesh(ringGeo, warnMat);
      r.rotation.x = Math.PI / 2;
      r.position.copy(piecePos(sq)).y += 0.04;
      piecesGroup.add(r);
    }
  }
  for (const a of anims) a.obj.position.copy(a.from);
}

// ------------------------------------------------------------------ picking

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function pickSquare(clientX: number, clientY: number): number | null {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const objs: THREE.Object3D[] = [...BUCKETS.map(b => meshes[b]), ...piecesGroup.children.filter(o => o.userData.piece)];
  const hits = raycaster.intersectObjects(objs, false);
  const g = cur();
  const sqOf = (h: THREE.Intersection) =>
    h.object.userData.piece ? h.object.userData.sq as number : bucketIds[h.object.userData.bucket as Bucket][h.instanceId!];
  // coloured move targets win over anything in front of them
  if (targets.size) for (const h of hits) { const sq = sqOf(h); if (targets.has(sq)) return sq; }
  for (const h of hits) {
    const sq = sqOf(h);
    if (sq === undefined) continue;
    if (focus >= 0 && g.Z[sq] !== focus) continue;
    if (editing || isPiece(g.board[sq])) return sq;
  }
  return null;
}

let downAt: [number, number, number] | null = null;
canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY, e.button]; });
canvas.addEventListener('pointerup', e => {
  if (!downAt || e.button !== downAt[2]) return;
  const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
  downAt = null;
  if (moved > 6) return; // that was a camera drag
  if (e.button !== 0 && !(editing && e.button === 2)) return;
  const sq = pickSquare(e.clientX, e.clientY);
  if (sq !== null) clickSquare(sq, e.button);
  else if (e.button === 0) deselect();
});
let hoverPending = false;
canvas.addEventListener('pointermove', e => {
  if (hoverPending || e.buttons) return;
  hoverPending = true;
  requestAnimationFrame(() => {
    hoverPending = false;
    const sq = pickSquare(e.clientX, e.clientY);
    const g = cur();
    const own = sq !== null && isPiece(g.board[sq]);
    canvas.style.cursor = sq !== null && (editing || targets.has(sq) || own) ? 'pointer' : 'default';
  });
});

// ------------------------------------------------------------------ play

function clickSquare(sq: number, button = 0) {
  if (editing) { editorClick(sq, button); return; }
  if (over) return;
  if (selected >= 0 && targets.has(sq)) {
    const ms = targets.get(sq)!;
    if (ms.length > 1) askPromotion(ms); else doMove(ms[0]);
    return;
  }
  const p = game.board[sq];
  if (isPiece(p) && colorOf(p) !== game.turn && sq !== inspected) {
    // enemy piece: show every square it attacks
    selected = -1;
    targets = new Map();
    inspected = sq;
    inspectSet = new Set(game.attacksFrom(sq));
    refresh();
    return;
  }
  if (isPiece(p) && colorOf(p) === game.turn && sq !== selected) {
    inspected = -1;
    inspectSet = new Set();
    selected = sq;
    targets = new Map();
    for (const m of game.legalMoves(game.turn, sq)) {
      if (!targets.has(m.to)) targets.set(m.to, []);
      targets.get(m.to)!.push(m);
    }
    refresh();
    return;
  }
  deselect();
}

function clearInspect() { inspected = -1; inspectSet = new Set(); }

function deselect() {
  if (selected < 0 && inspected < 0) return;
  selected = -1;
  targets = new Map();
  clearInspect();
  refresh();
}

function doMove(m: Move) {
  const fromPos = piecePos(m.from);
  let rook: [THREE.Vector3, number] | undefined;
  if (m.flags & FLAG_CASTLE) {
    const ks = m.to > m.from;
    rook = [piecePos(ks ? m.from + 3 : m.from - 4), ks ? m.from + 1 : m.from - 1];
  }
  log.push(game.moveText(m));
  game.play(m);
  clearInspect();
  selected = -1;
  targets = new Map();
  const st = game.status();
  over = st.kind === 'playing' ? null : st;
  refresh({ move: m, fromPos, rook });
  save();
  if (over) setTimeout(showGameOver, 450);
}

function undo() {
  if (editing || !game.history.length) return;
  game.undo();
  log.pop();
  clearInspect();
  over = null;
  selected = -1;
  targets = new Map();
  refresh();
  save();
}

/** Start a fresh game from `s`, or open the editor if `s` can't be played as is. */
function startFromSetup(s: Setup, message?: string) {
  const errs = validateSetup(s);
  if (errs.length) {
    enterEditor(s);
    $('edErr').textContent = errs.join(' ');
    return;
  }
  setup = clone(s);
  game = gameFromSetup(setup);
  clearInspect();
  log.length = 0;
  over = null;
  selected = -1;
  targets = new Map();
  if (focus >= setup.layers) focus = -1;
  refresh();
  resetCamera();
  save();
  if (message) toast(message);
}

// ------------------------------------------------------------------ editor

function enterEditor(from: Setup = setup) {
  editing = true;
  clearInspect();
  editSetup = clone(from);
  edit = gameFromSetup(editSetup);
  selected = -1;
  targets = new Map();
  if (focus >= editSetup.layers) focus = -1;
  closeMenu();
  $('hud').hidden = true;
  $('editor').hidden = false;
  $('edErr').textContent = '';
  refresh();
  resetCamera();
}

function exitEditor(apply: boolean) {
  if (apply) {
    const errs = validateSetup(editSetup);
    if (errs.length) { $('edErr').textContent = errs.join(' '); return; }
  }
  editing = false;
  selected = -1;
  $('hud').hidden = false;
  $('editor').hidden = true;
  if (apply) startFromSetup(editSetup, 'New game started from your setup.');
  else { if (focus >= game.cfg.L) focus = -1; refresh(); resetCamera(); }
}

function setEditSetup(s: Setup) {
  const layersChanged = s.layers !== editSetup.layers;
  editSetup = s;
  edit = gameFromSetup(editSetup);
  if (focus >= s.layers) focus = -1;
  $('edErr').textContent = '';
  refresh();
  if (layersChanged) resetCamera();
}

function editPut(s: Setup, x: number, y: number, z: number, piece: [number, Color] | null): Setup {
  const pieces = s.pieces.filter(p => !(p[0] === x && p[1] === y && p[2] === z));
  if (piece) pieces.push([x, y, z, piece[0], piece[1]]);
  return { layers: s.layers, pieces };
}
const onPromoRank = (type: number, color: Color, y: number) => type === PAWN && y === (color === WHITE ? H - 1 : 0);

function editorClick(sq: number, button: number) {
  const g = edit, p = g.board[sq];
  const [x, y, z] = [g.X[sq], g.Y[sq], g.Z[sq]];
  if (button === 2 || tool.kind === 'erase') {
    selected = -1;
    if (isPiece(p)) setEditSetup(editPut(editSetup, x, y, z, null)); else refresh();
    return;
  }
  if (tool.kind === 'place') {
    if (isPiece(p) && typeOf(p) === tool.type && colorOf(p) === tool.color) setEditSetup(editPut(editSetup, x, y, z, null));
    else if (onPromoRank(tool.type, tool.color, y)) toast('A pawn can’t start on its promotion rank.');
    else setEditSetup(editPut(editSetup, x, y, z, [tool.type, tool.color]));
    return;
  }
  // move tool: pick up, then drop (replacing whatever is there)
  if (selected < 0) { if (isPiece(p)) { selected = sq; refresh(); } return; }
  if (sq === selected) { selected = -1; refresh(); return; }
  const mp = g.board[selected];
  if (onPromoRank(typeOf(mp), colorOf(mp), y)) { toast('A pawn can’t start on its promotion rank.'); return; }
  const from = selected;
  selected = -1;
  let s = editPut(editSetup, g.X[from], g.Y[from], g.Z[from], null);
  s = editPut(s, x, y, z, [typeOf(mp), colorOf(mp)]);
  setEditSetup(s);
}

const palette = $('palette');
palette.innerHTML = ([WHITE, BLACK] as Color[]).map(c =>
  [KING, QUEEN, ROOK, BISHOP, KNIGHT, PAWN].map(t =>
    `<button class="${c ? 'pb' : 'pw'}" data-t="${t}" data-c="${c}" title="Place ${c ? 'black' : 'white'} ${NAMES[t]}" aria-label="Place ${c ? 'black' : 'white'} ${NAMES[t]}">${GLYPH[t]}<small></small></button>`,
  ).join('')).join('');
palette.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-t]');
  if (!b) return;
  const t = +b.dataset.t!, c = +b.dataset.c! as Color;
  tool = tool.kind === 'place' && tool.type === t && tool.color === c ? { kind: 'move' } : { kind: 'place', type: t, color: c };
  selected = -1;
  refresh();
});
$('edTools').addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-tool]');
  if (!b) return;
  tool = { kind: b.dataset.tool as 'move' | 'erase' };
  selected = -1;
  refresh();
});
$('edLayersMinus').onclick = () => editLayers(editSetup.layers - 1);
$('edLayersPlus').onclick = () => editLayers(editSetup.layers + 1);
function editLayers(n: number) {
  n = Math.max(1, Math.min(MAX_LAYERS, n));
  if (n === editSetup.layers) return;
  const r = relayer(editSetup, n);
  setEditSetup(r.setup);
  if (r.dropped) toast(`Removed ${r.dropped} piece${r.dropped === 1 ? '' : 's'} from deleted layers.`);
}
const edLayerSel = $<HTMLSelectElement>('edLayer');
const pickedLayer = () => Math.min(+edLayerSel.value, editSetup.layers - 1);
$('edArmy').onclick = () => {
  const z = pickedLayer();
  setEditSetup({ layers: editSetup.layers, pieces: [...editSetup.pieces.filter(p => p[2] !== z), ...armyOn(z)] });
};
$('edClearLayer').onclick = () => {
  const z = pickedLayer();
  setEditSetup({ layers: editSetup.layers, pieces: editSetup.pieces.filter(p => p[2] !== z) });
};
$('edClearAll').onclick = () => setEditSetup({ layers: editSetup.layers, pieces: [] });
$('edReset').onclick = () => setEditSetup(standardSetup(editSetup.layers));
$('edCancel').onclick = () => exitEditor(false);
$('edStart').onclick = () => exitEditor(true);
$('edSave').onclick = () => saveSetupAs($<HTMLInputElement>('edName').value, editSetup);

function renderEditor() {
  if (!editing) return;
  const counts = new Map<string, number>();
  for (const p of editSetup.pieces) counts.set(p[3] + ':' + p[4], (counts.get(p[3] + ':' + p[4]) || 0) + 1);
  palette.querySelectorAll<HTMLElement>('[data-t]').forEach(b => {
    const k = b.dataset.t + ':' + b.dataset.c;
    b.querySelector('small')!.textContent = String(counts.get(k) || '');
    b.classList.toggle('on', tool.kind === 'place' && String(tool.type) === b.dataset.t && String(tool.color) === b.dataset.c);
  });
  $('edTools').querySelectorAll<HTMLElement>('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === tool.kind));
  const wk = counts.get(KING + ':0') || 0, bk = counts.get(KING + ':1') || 0;
  const wn = editSetup.pieces.filter(p => p[4] === WHITE).length, bn = editSetup.pieces.length - wn;
  $('edCount').textContent = `White ${wn} (${wk}♚) · Black ${bn} (${bk}♚)`;
  $('edHint').textContent =
    tool.kind === 'place' ? `Click squares to place a ${tool.color ? 'black' : 'white'} ${NAMES[tool.type]}. Click the same piece again to remove it.`
      : tool.kind === 'erase' ? 'Click pieces to remove them.'
        : selected >= 0 ? 'Now click where it should go (replaces anything there).'
          : 'Click a piece to pick it up, or choose a piece above to place. Right-click removes. Focus one layer (number keys) to reach inner squares.';
  $('edLayers').textContent = String(editSetup.layers);
  const prev = edLayerSel.value;
  const L = editSetup.layers;
  edLayerSel.innerHTML = Array.from({ length: L }, (_, z) => L - 1 - z)
    .map(z => `<option value="${z}">Layer ${levelLabel(z, L)}</option>`).join('');
  edLayerSel.value = focus >= 0 ? String(focus) : (prev !== '' && +prev < L ? prev : String(zeroIndex(L)));
}

// ------------------------------------------------------------------ promotion dialog

const promoDlg = $('promoDlg');
function askPromotion(ms: Move[]) {
  const boxEl = $('promoBtns');
  boxEl.innerHTML = '';
  for (const m of ms) {
    const b = document.createElement('button');
    b.innerHTML = `${GLYPH[m.promo]}<span>${NAMES[m.promo][0].toUpperCase() + NAMES[m.promo].slice(1)}</span>`;
    b.onclick = () => { promoDlg.classList.remove('open'); doMove(m); };
    boxEl.appendChild(b);
  }
  promoDlg.classList.add('open');
  (boxEl.firstChild as HTMLButtonElement).focus();
}

// ------------------------------------------------------------------ 2D layer boards + HUD

const levelsEl = $('levels');
const focusbar = $('focusbar');

function renderPanels(ctx: Ctx) {
  const g = cur(), L = g.cfg.L;
  let html = '';
  for (let z = L - 1; z >= 0; z--) {
    let count = 0, cells = '';
    for (let y = H - 1; y >= 0; y--) for (let x = 0; x < W; x++) {
      const sq = g.idx(x, y, z);
      const p = g.board[sq];
      const cls = ['c', (x + y + z) % 2 ? 'l' : 'd'];
      let gl = '';
      if (isPiece(p)) { count++; gl = GLYPH[typeOf(p)]; cls.push(colorOf(p) ? 'pb' : 'pw'); }
      if (ctx.last && (sq === ctx.last.from || sq === ctx.last.to)) cls.push('lastm');
      if (ctx.threats.has(sq) && ctx.mine.has(sq)) cls.push('both');
      else if (ctx.threats.has(sq)) cls.push('thr');
      else if (ctx.mine.has(sq)) cls.push('mine');
      if (inspectSet.has(sq)) cls.push('ins');
      if (sq === inspected) cls.push('inssel');
      if (targets.has(sq)) cls.push(targets.get(sq)![0].capture ? 'cap' : ctx.threats.has(sq) ? 'risky' : 'mv');
      if (sq === selected) cls.push('sel');
      if (ctx.warn.has(sq)) cls.push('warn');
      cells += `<div class="${cls.join(' ')}" data-sq="${sq}" title="${g.squareName(sq)}">${gl}</div>`;
    }
    html += `<div class="lv ${focus === z ? 'focus' : ''}">
      <div class="lvh" data-level="${z}"><b>${L > 1 ? 'Layer ' + levelLabel(z, L) : 'Board'}</b><span>${count ? count + ' pieces' : 'empty'}</span></div>
      <div class="grid">${cells}</div></div>`;
  }
  levelsEl.innerHTML = html;
  levelsEl.style.setProperty('--cl', colors[view].light);
  levelsEl.style.setProperty('--cd', colors[view].dark);

  focusbar.hidden = L === 1;
  focusbar.innerHTML = [`<button data-f="-1" class="${focus < 0 ? 'on' : ''}" title="Show all layers (0)">All</button>`,
    ...Array.from({ length: L }, (_, z) =>
      `<button data-f="${z}" class="${focus === z ? 'on' : ''}" title="Focus layer ${levelLabel(z, L)} (${z + 1})">${levelLabel(z, L)}</button>`)].join('');

  if (editing) { renderEditor(); return; }
  const t = game.turn;
  $('turnSw').className = 'sw ' + (t === WHITE ? 'w' : 'b');
  $('turnText').textContent = over ? 'Game over' : (t === WHITE ? 'White' : 'Black') + ' to move';
  const kingsHtml = (name: string, n: number) =>
    `${name} <b>${n}</b> ${n === 1 ? 'king<span class="last">LAST</span>' : 'kings'}`;
  $('kingsW').innerHTML = kingsHtml('White', game.kings[WHITE].length);
  $('kingsB').innerHTML = kingsHtml('Black', game.kings[BLACK].length);
  const msg = $('msg');
  msg.className = '';
  if (over) msg.textContent = statusText(over);
  else if (game.inCheck()) { msg.textContent = 'Check! Your last king must escape.'; msg.className = 'warn'; }
  else if (ctx.warn.size) {
    msg.textContent = `King${ctx.warn.size > 1 ? 's' : ''} under attack: ${[...ctx.warn].map(s => game.squareName(s)).join(', ')}`;
    msg.className = 'warn';
  } else if (inspected >= 0) {
    const ip = game.board[inspected];
    msg.textContent = `${colorOf(ip) ? 'Black' : 'White'} ${NAMES[typeOf(ip)]} on ${game.squareName(inspected)} attacks ${inspectSet.size} square${inspectSet.size === 1 ? '' : 's'}.`;
  } else msg.textContent = selected >= 0 ? `${game.squareName(selected)} selected · ${targets.size} target${targets.size === 1 ? '' : 's'}` : 'Click a piece to see where it can go.';
  $('lastmove').textContent = log.length ? `Last: ${log[log.length - 1]}` : '';
  $('log').innerHTML = log.map(s => `<li>${esc(s)}</li>`).join('');
  $('lgRisky').hidden = $('lgThreat').hidden = !showEnemy;
  $('lgMine').hidden = !showMine;
  $('lgBoth').hidden = !(showEnemy && showMine);
  $('lgInsp').hidden = inspected < 0;
}

levelsEl.addEventListener('click', e => {
  const t = e.target as HTMLElement;
  const cell = t.closest<HTMLElement>('[data-sq]');
  if (cell) { clickSquare(+cell.dataset.sq!); return; }
  const h = t.closest<HTMLElement>('[data-level]');
  if (h && cur().cfg.L > 1) setFocus(focus === +h.dataset.level! ? -1 : +h.dataset.level!);
});
levelsEl.addEventListener('contextmenu', e => {
  const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-sq]');
  if (cell && editing) { e.preventDefault(); clickSquare(+cell.dataset.sq!, 2); }
});
focusbar.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-f]');
  if (b) setFocus(+b.dataset.f!);
});

function setFocus(z: number) { focus = z < cur().cfg.L ? z : -1; refresh(); }

function statusText(s: Status) {
  switch (s.kind) {
    case 'checkmate': return `${s.winner === WHITE ? 'White' : 'Black'} wins: the last ${s.winner === WHITE ? 'black' : 'white'} king is checkmated.`;
    case 'stalemate': return 'Draw by stalemate: no legal moves, but not in check.';
    case 'draw50': return 'Draw: 50 moves without a capture or forward pawn move.';
    case 'repetition': return 'Draw by threefold repetition.';
    default: return '';
  }
}

function refresh(anim?: AnimReq) {
  const ctx = context();
  render3D(ctx, anim);
  renderPanels(ctx);
  renderMenu();
}

// ------------------------------------------------------------------ toast

let toastTimer = 0;
function toast(text: string) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 2600);
}

// ------------------------------------------------------------------ saved setups (this browser)

const SETUPS_KEY = 'trilevel-setups-v1';
function loadSaved(): Record<string, Setup> {
  try {
    const raw = JSON.parse(localStorage.getItem(SETUPS_KEY) || '{}') as Record<string, unknown>;
    const out: Record<string, Setup> = {};
    for (const [k, v] of Object.entries(raw)) { const s = parseSetup(v); if (s) out[k] = s; }
    return out;
  } catch { return {}; }
}
function storeSaved(o: Record<string, Setup>) {
  try { localStorage.setItem(SETUPS_KEY, JSON.stringify(o)); return true; } catch { return false; }
}
function saveSetupAs(name: string, s: Setup) {
  name = name.trim();
  if (!name) { toast('Give the setup a name first.'); return; }
  const all = loadSaved();
  const existed = name in all;
  all[name] = clone(s);
  if (!storeSaved(all)) { toast('This browser blocked saving.'); return; }
  toast(existed ? `Updated “${name}”.` : `Saved “${name}”.`);
  renderSetupList(`s:${name}`);
}
const setupList = $<HTMLSelectElement>('setupList');
function renderSetupList(selectValue?: string) {
  const saved = loadSaved();
  const prev = selectValue ?? setupList.value;
  setupList.innerHTML =
    `<optgroup label="Built-in">${PRESETS.map((p, i) => `<option value="p:${i}">${esc(p.name)}</option>`).join('')}</optgroup>` +
    (Object.keys(saved).length
      ? `<optgroup label="Saved in this browser">${Object.keys(saved).sort().map(n => `<option value="s:${esc(n)}">${esc(n)} (${saved[n].layers} layer${saved[n].layers > 1 ? 's' : ''})</option>`).join('')}</optgroup>`
      : '');
  if ([...setupList.options].some(o => o.value === prev)) setupList.value = prev;
  $<HTMLButtonElement>('setupDelete').disabled = !setupList.value.startsWith('s:');
}
function chosenSetup(): Setup | null {
  const v = setupList.value;
  if (v.startsWith('p:')) return PRESETS[+v.slice(2)]?.setup ?? null;
  if (v.startsWith('s:')) return loadSaved()[v.slice(2)] ?? null;
  return null;
}
setupList.onchange = () => renderSetupList();
$('setupLoad').onclick = () => {
  const s = chosenSetup();
  if (!s) return;
  const name = setupList.selectedOptions[0]?.textContent ?? 'setup';
  if (editing) { setEditSetup(clone(s)); closeMenu(); toast(`Loaded “${name}” into the editor.`); return; }
  closeMenu();
  startFromSetup(s, `Loaded “${name}”.`);
};
$('setupDelete').onclick = () => {
  const v = setupList.value;
  if (!v.startsWith('s:')) return;
  const btn = $<HTMLButtonElement>('setupDelete');
  if (!btn.classList.contains('armed')) {
    btn.classList.add('armed'); btn.textContent = 'Click again to delete';
    setTimeout(() => { btn.classList.remove('armed'); btn.textContent = 'Delete'; }, 3000);
    return;
  }
  btn.classList.remove('armed'); btn.textContent = 'Delete';
  const all = loadSaved();
  delete all[v.slice(2)];
  storeSaved(all);
  renderSetupList('p:0');
  toast('Setup deleted.');
};
$('saveBtn').onclick = () => saveSetupAs($<HTMLInputElement>('saveName').value, editing ? editSetup : setup);
const shareInput = $<HTMLInputElement>('shareCode');
$('copyCode').onclick = async () => {
  const code = encodeSetup(editing ? editSetup : setup);
  shareInput.value = code;
  try { await navigator.clipboard.writeText(code); toast('Setup code copied. Send it to a friend.'); }
  catch { shareInput.select(); toast('Copy the selected code with Ctrl+C.'); }
};
$('loadCode').onclick = () => {
  const s = decodeSetup(shareInput.value);
  if (!s) { toast('That setup code isn’t valid.'); return; }
  closeMenu();
  if (editing) { setEditSetup(s); toast('Code loaded into the editor.'); }
  else startFromSetup(s, 'Setup loaded from code.');
};

// ------------------------------------------------------------------ menu

const menu = $('menu');
const openMenu = () => { renderSetupList(); renderMenu(); menu.classList.add('open'); $('mResume').focus(); };
function closeMenu() { menu.classList.remove('open'); disarmNew(); $('layersConfirm').hidden = true; }
$('btnMenu').onclick = openMenu;
$('mResume').onclick = closeMenu;
menu.addEventListener('click', e => { if (e.target === menu) closeMenu(); });

const confirmNew = $<HTMLButtonElement>('confirmNew');
let armTimer = 0;
function disarmNew() { confirmNew.classList.remove('armed'); confirmNew.textContent = 'New game'; clearTimeout(armTimer); }
confirmNew.onclick = () => {
  if (!confirmNew.classList.contains('armed') && game.history.length) {
    confirmNew.classList.add('armed');
    confirmNew.textContent = 'Click again to restart';
    armTimer = window.setTimeout(disarmNew, 3000);
    return;
  }
  disarmNew();
  closeMenu();
  startFromSetup(setup);
};
$('mUndo').onclick = () => undo();
$('mCam').onclick = () => { resetCamera(); closeMenu(); };
$('mEdit').onclick = () => enterEditor(editing ? editSetup : setup);

// layer count from the menu
let pendingLayers = 0;
$('layersMinus').onclick = () => menuLayers(Lc() - 1);
$('layersPlus').onclick = () => menuLayers(Lc() + 1);
function menuLayers(n: number) {
  n = Math.max(1, Math.min(MAX_LAYERS, n));
  if (n === Lc()) return;
  if (editing) { editLayers(n); return; }
  const dropped = relayer(setup, n).dropped;
  if (game.history.length || dropped) {
    pendingLayers = n;
    $('layersConfirmText').textContent =
      `Restart the game with ${n} layer${n > 1 ? 's' : ''}?` + (dropped ? ` ${dropped} pieces on removed layers will be deleted.` : '');
    $('layersConfirm').hidden = false;
    return;
  }
  applyLayers(n);
}
function applyLayers(n: number) {
  $('layersConfirm').hidden = true;
  const r = relayer(setup, n);
  startFromSetup(r.setup, `${n} layer${n > 1 ? 's' : ''}.` + (r.dropped ? ` Removed ${r.dropped} pieces.` : ''));
}
$('layersApply').onclick = () => applyLayers(pendingLayers);
$('layersCancel').onclick = () => { $('layersConfirm').hidden = true; };

// view settings
const layerGapEl = $<HTMLInputElement>('layerGap');
const cellGapEl = $<HTMLInputElement>('cellGap');
layerGapEl.oninput = () => { gaps[view].layer = +layerGapEl.value; refresh(); };
cellGapEl.oninput = () => { gaps[view].cell = +cellGapEl.value; refresh(); };
layerGapEl.onchange = cellGapEl.onchange = () => savePrefs();
function setView(v: View) {
  if (v === view) return;
  view = v;
  refresh();
  resetCamera();
  savePrefs();
}
$('viewSeg').addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-view]');
  if (b) setView(b.dataset.view as View);
});
function setEnemy(on: boolean) { showEnemy = on; refresh(); savePrefs(); }
function setMine(on: boolean) { showMine = on; refresh(); savePrefs(); }
$('btnEnemy').onclick = () => setEnemy(!showEnemy);
$('btnMine').onclick = () => setMine(!showMine);
const optEnemy = $<HTMLInputElement>('optEnemy');
const optMine = $<HTMLInputElement>('optMine');
optEnemy.onchange = () => setEnemy(optEnemy.checked);
optMine.onchange = () => setMine(optMine.checked);
const showLevels = $<HTMLInputElement>('showLevels');
const toggleLevels = (on = levelsEl.classList.contains('hidden')) => {
  levelsEl.classList.toggle('hidden', !on);
  showLevels.checked = on;
  savePrefs();
};
showLevels.onchange = () => toggleLevels(showLevels.checked);
$('btnLevels').onclick = () => toggleLevels();

// background
let menuReady = false; // renderMenu needs every menu control, which are set up further down
const skyList = $('skyList');
function renderSkyList() {
  const tile = (id: string, name: string, bg: string) =>
    `<button data-sky="${esc(id)}" aria-pressed="false" title="${esc(name)}"><i style="${bg}"></i><span>${esc(name)}</span></button>`;
  skyList.innerHTML =
    SKIES.map(k => tile(k.id, k.name, k.id === 'solid' ? '' : 'background:' + k.css)).join('') +
    IMAGE_SKIES.map(k => tile(k.id, k.name, `background:url('${k.url}') center/cover`)).join('') +
    (hasCustomSky ? tile('custom', 'Your image', customThumb ? `background:url('${customThumb}') center/cover` : '') : '');
  if (menuReady) renderMenu();
}
skyList.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-sky]');
  if (!b || b.dataset.sky === sky) return;
  sky = b.dataset.sky!;
  applySky(); renderMenu(); savePrefs();
});
const skyFile = $<HTMLInputElement>('skyFile');
$('skyUpload').onclick = () => skyFile.click();
skyFile.onchange = async () => {
  const f = skyFile.files?.[0];
  skyFile.value = '';
  if (!f) return;
  try {
    toast('Loading your image…');
    const r = await fileToSky(f, maxSkyWidth());
    skyCache.get('custom')?.texture.dispose();
    skyCache.set('custom', r);
    try { await storeCustomSky(r.blob); } catch { toast('Shown now, but this browser won’t keep it for next time.'); }
    if (customThumb) URL.revokeObjectURL(customThumb);
    customThumb = URL.createObjectURL(r.blob);
    hasCustomSky = true;
    sky = 'custom';
    renderSkyList(); applySky(); savePrefs();
    toast(r.notPanorama
      ? 'Loaded. It isn’t 2:1, so it may look stretched: 360° panoramas work best.'
      : 'Your image is now the background.');
  } catch { toast('That file couldn’t be read as an image.'); }
};
$('skyRemove').onclick = async () => {
  try { await deleteCustomSky(); } catch { /* ignore */ }
  skyCache.get('custom')?.texture.dispose();
  skyCache.delete('custom');
  hasCustomSky = false;
  if (customThumb) { URL.revokeObjectURL(customThumb); customThumb = ''; }
  if (sky === 'custom') { sky = 'solid'; applySky(); }
  renderSkyList(); savePrefs();
};
renderSkyList();
const skyColorEl = $<HTMLInputElement>('skyColor');
skyColorEl.oninput = () => { skyColor = skyColorEl.value; sky = 'solid'; applySky(); renderMenu(); };
skyColorEl.onchange = () => savePrefs();

// colour editor (edits the palette of the current view)
const COLOR_FIELDS = [['light', 'lightOp'], ['lightEdge', 'lightEdgeOp'], ['dark', 'darkOp'], ['darkEdge', 'darkEdgeOp']] as const;
for (const [c, o] of COLOR_FIELDS) {
  const ci = $<HTMLInputElement>('pal_' + c), oi = $<HTMLInputElement>('pal_' + o);
  ci.oninput = () => { colors[view][c] = ci.value; refresh(); };
  oi.oninput = () => { colors[view][o] = +oi.value; refresh(); };
  ci.onchange = oi.onchange = () => savePrefs();
}
$('palReset').onclick = () => { colors[view] = { ...DEFAULT_PALETTE[view] }; refresh(); savePrefs(); };

function renderMenu() {
  skyList.querySelectorAll<HTMLElement>('[data-sky]').forEach(b => {
    b.setAttribute('aria-pressed', String(b.dataset.sky === sky));
    b.classList.toggle('busy', skyPending.has(b.dataset.sky!));
    if (b.dataset.sky === 'solid') (b.firstElementChild as HTMLElement).style.background = skyColor;
  });
  skyColorEl.value = skyColor;
  $('skyRemove').hidden = !hasCustomSky;
  const credit = $('skyCredit');
  const img = IMAGE_SKIES.find(k => k.id === sky);
  credit.textContent = '';
  if (img?.credit && (img.credit.author || img.credit.license)) {
    const c = img.credit;
    const label = `${img.name}${c.author ? ' by ' + c.author : ''}${c.license ? ' · ' + c.license : ''}`;
    if (c.url && /^https?:\/\//.test(c.url)) {
      const a = document.createElement('a');
      a.href = c.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = label;
      credit.append('Background: ', a);
    } else credit.textContent = 'Background: ' + label;
  }
  $('palTitle').textContent = `Colours (${view} view)`;
  for (const [c, o] of COLOR_FIELDS) {
    $<HTMLInputElement>('pal_' + c).value = colors[view][c];
    $<HTMLInputElement>('pal_' + o).value = String(colors[view][o]);
  }
  $('layersVal').textContent = String(Lc());
  $<HTMLButtonElement>('layersMinus').disabled = Lc() <= 1;
  $<HTMLButtonElement>('layersPlus').disabled = Lc() >= MAX_LAYERS;
  $<HTMLButtonElement>('edLayersMinus').disabled = editSetup.layers <= 1;
  $<HTMLButtonElement>('edLayersPlus').disabled = editSetup.layers >= MAX_LAYERS;
  confirmNew.disabled = editing;
  $<HTMLButtonElement>('mUndo').disabled = editing || !game.history.length;
  $('mEdit').textContent = editing ? 'Back to the editor' : 'Edit setup…';
  $('viewSeg').querySelectorAll<HTMLElement>('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  const gr = GAP_RANGE[view];
  layerGapEl.min = String(gr.layer[0]); layerGapEl.max = String(gr.layer[1]); layerGapEl.value = String(gaps[view].layer);
  cellGapEl.min = String(gr.cell[0]); cellGapEl.max = String(gr.cell[1]); cellGapEl.value = String(gaps[view].cell);
  $('cellGapLbl').textContent = view === 'cubes' ? 'Cube gap' : 'Square gap';
  optEnemy.checked = showEnemy;
  optMine.checked = showMine;
  $('btnEnemy').setAttribute('aria-pressed', String(showEnemy));
  $('btnMine').setAttribute('aria-pressed', String(showMine));
  $('attackBtns').hidden = editing;
}

const overDlg = $('overDlg');
function showGameOver() {
  if (!over) return;
  $('overTitle').textContent = over.kind === 'checkmate' ? 'Checkmate' : 'Draw';
  $('overText').textContent = statusText(over);
  overDlg.classList.add('open');
}
$('overNew').onclick = () => { overDlg.classList.remove('open'); startFromSetup(setup); };
$('overLook').onclick = () => overDlg.classList.remove('open');

addEventListener('keydown', e => {
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'SELECT') return;
  if (e.key === 'Escape') {
    if (promoDlg.classList.contains('open')) promoDlg.classList.remove('open');
    else if (overDlg.classList.contains('open')) overDlg.classList.remove('open');
    else if (menu.classList.contains('open')) closeMenu();
    else if (selected >= 0 || inspected >= 0) { selected = -1; targets = new Map(); clearInspect(); refresh(); }
    else openMenu();
    return;
  }
  if (menu.classList.contains('open') || promoDlg.classList.contains('open')) return;
  const k = e.key.toLowerCase();
  if (e.key >= '0' && e.key <= '9') { const n = +e.key; if (n <= Lc()) setFocus(n - 1); }
  else if (k === 'u' || (k === 'z' && (e.ctrlKey || e.metaKey))) undo();
  else if (k === 'l') toggleLevels();
  else if (k === 't' && !editing) setEnemy(!showEnemy);
  else if (k === 'm' && !editing) setMine(!showMine);
  else if (k === 'v') setView(view === 'plates' ? 'cubes' : 'plates');
});

// ------------------------------------------------------------------ save / restore (this browser only)

const STATE_KEY = 'trilevel-state-v2';
function save() {
  try {
    const prev = JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
    localStorage.setItem(STATE_KEY, JSON.stringify({ ...prev, setup, moves: game.history.map(m => [m.from, m.to, m.promo]) }));
  } catch { /* storage unavailable */ }
}
function savePrefs() {
  try {
    const prev = JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
    localStorage.setItem(STATE_KEY, JSON.stringify({
      ...prev, prefs: { view, gaps, colors, showEnemy, showMine, sky, skyColor, showLevels: !levelsEl.classList.contains('hidden') },
    }));
  } catch { /* storage unavailable */ }
}
function restore() {
  try {
    const st = JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
    const p = st.prefs;
    if (p) {
      if (p.view === 'plates' || p.view === 'cubes') view = p.view;
      for (const v of ['plates', 'cubes'] as View[]) {
        for (const k of ['layer', 'cell'] as const) {
          const n = p.gaps?.[v]?.[k];
          if (typeof n === 'number' && n >= GAP_RANGE[v][k][0] && n <= GAP_RANGE[v][k][1]) gaps[v][k] = n;
        }
      }
      showEnemy = !!(p.showEnemy ?? p.showThreats);
      showMine = !!p.showMine;
      if (typeof p.sky === 'string' && (SKIES.some(k => k.id === p.sky) || IMAGE_SKIES.some(k => k.id === p.sky) || p.sky === 'custom')) sky = p.sky;
      if (HEX.test(p.skyColor)) skyColor = p.skyColor;
      for (const v of ['plates', 'cubes'] as View[]) {
        const q = (p.colors ?? p.palette)?.[v];
        if (!q) continue;
        if (HEX.test(q.edge)) colors[v].lightEdge = colors[v].darkEdge = q.edge; // older single-edge saves
        for (const k of ['light', 'dark', 'lightEdge', 'darkEdge'] as const) if (HEX.test(q[k])) colors[v][k] = q[k];
        for (const k of ['lightOp', 'darkOp', 'lightEdgeOp', 'darkEdgeOp'] as const) if (q[k] >= 0 && q[k] <= 1) colors[v][k] = q[k];
      }
      if (p.showLevels === false) levelsEl.classList.add('hidden');
    }
    const s = parseSetup(st.setup);
    if (!s || validateSetup(s).length) return;
    setup = s;
    game = gameFromSetup(setup);
    for (const [from, to, promo] of (st.moves || []) as [number, number, number][]) {
      const m = game.legalMoves().find(x => x.from === from && x.to === to && x.promo === promo);
      if (!m) break;
      log.push(game.moveText(m));
      game.play(m);
    }
    const status = game.status();
    over = status.kind === 'playing' ? null : status;
  } catch { /* ignore broken save */ }
}

// ------------------------------------------------------------------ start

menuReady = true;
restore();
// find out whether a custom image is stored before showing it
loadCustomSky().then(b => {
  if (b) { hasCustomSky = true; customThumb = URL.createObjectURL(b); renderSkyList(); }
  else if (sky === 'custom') sky = 'solid';
}).catch(() => { if (sky === 'custom') sky = 'solid'; }).finally(applySky);
if (innerWidth < 700) levelsEl.classList.add('hidden');
showLevels.checked = !levelsEl.classList.contains('hidden');
editSetup = setup;
refresh();
resetCamera();
document.fonts?.ready.then(() => { labelCache.clear(); refresh(); });

const ANIM_MS = 260;
renderer.setAnimationLoop(() => {
  const now = performance.now();
  for (const a of anims) {
    const t = Math.min(1, (now - a.t0) / ANIM_MS);
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    a.obj.position.lerpVectors(a.from, a.to, e);
    a.obj.position.y += Math.sin(Math.PI * e) * 0.6;
  }
  anims = anims.filter(a => now - a.t0 < ANIM_MS);
  warnMat.emissiveIntensity = 0.8 + 0.5 * Math.sin(now / 180);
  controls.update();
  renderer.render(scene, camera);
});

// debugging helpers for the browser console
Object.assign(window, {
  game: () => cur(),
  screenOf: (sq: number) => {
    const v = cellPos(sq).project(camera);
    return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight];
  },
  BLACK, KING,
});
