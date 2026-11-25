import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  Game, Move, newGame, typeOf, colorOf, isPiece, Color, Status,
  PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, WHITE, BLACK,
  LEVEL_NAMES, FILE_NAMES, START_LEVELS, FLAG_CASTLE, FLAG_EP,
} from './engine';

// ------------------------------------------------------------------ state

let game: Game = newGame();
let selected = -1;
let targets = new Map<number, Move[]>(); // target square -> moves (several when promoting)
let focus = -1;                          // -1 = all levels visible
let spacing = 2.4;                       // vertical distance between levels
let over: Status | null = null;
const log: string[] = [];
const W = game.cfg.W, H = game.cfg.H, L = game.cfg.L;
const MID = (L - 1) / 2;
const isArmyLevel = (z: number) => START_LEVELS.includes(z);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ------------------------------------------------------------------ three.js setup

const canvas = $<HTMLCanvasElement>('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#0c1517');
scene.fog = new THREE.Fog('#0c1517', 40, 80);
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 5;
controls.maxDistance = 50;

function resetCamera() {
  const k = camera.aspect < 1 ? 1.7 : 1; // portrait screens need more distance
  camera.position.set(10 * k, 11 * k, 20 * k);
  controls.target.set(0, -0.6, 0);
  controls.update();
}
resetCamera();

scene.add(new THREE.HemisphereLight('#dff6ff', '#203033', 1.6));
const sun = new THREE.DirectionalLight('#fff3e0', 2.2);
sun.position.set(6, 20, 10);
scene.add(sun);
const rim = new THREE.DirectionalLight('#7fd6d0', 0.9);
rim.position.set(-10, 4, -12);
scene.add(rim);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
resetCamera();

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
  normal: [mat('#f2ead8'), mat('#23282b', { roughness: 0.25, metalness: 0.2 })],
  faded: [mat('#f2ead8', { transparent: true, opacity: 0.13, depthWrite: false }), mat('#23282b', { transparent: true, opacity: 0.13, depthWrite: false })],
  selected: [mat('#f2ead8', { emissive: '#2f7dff', emissiveIntensity: 0.55 }), mat('#23282b', { emissive: '#2f7dff', emissiveIntensity: 0.7 })],
};

// ------------------------------------------------------------------ board objects

const root = new THREE.Group();
scene.add(root);
const tileGeo = new THREE.BoxGeometry(0.96, 0.04, 0.96);
const tileMats: THREE.MeshStandardMaterial[] = [];
const tiles: THREE.InstancedMesh[] = [];
for (let z = 0; z < L; z++) {
  const m = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.4, depthWrite: false, roughness: 0.15, metalness: 0 });
  tileMats.push(m);
  const im = new THREE.InstancedMesh(tileGeo, m, W * H);
  im.userData.level = z;
  tiles.push(im);
  root.add(im);
}
const frames: THREE.LineSegments[] = [];
const frameGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(W + 0.12, 0.05, H + 0.12));
for (let z = 0; z < L; z++) {
  const f = new THREE.LineSegments(frameGeo, new THREE.LineBasicMaterial({ color: isArmyLevel(z) ? '#9fe3da' : '#6b8fb0', transparent: true, opacity: 0.6 }));
  frames.push(f);
  root.add(f);
}
const piecesGroup = new THREE.Group();
const markersGroup = new THREE.Group();
const labelsGroup = new THREE.Group();
root.add(piecesGroup, markersGroup, labelsGroup);

const labelCache = new Map<string, THREE.SpriteMaterial>();
function label(text: string, color = '#cfe6e2', size = 0.55) {
  const key = text + color;
  let m = labelCache.get(key);
  if (!m) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.font = '700 84px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.fillText(text, 64, 68);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    m = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    labelCache.set(key, m);
  }
  const s = new THREE.Sprite(m);
  s.scale.set(size, size, 1);
  return s;
}

const levelY = (z: number) => (z - MID) * spacing;
const posOf = (sq: number, lift = 0) =>
  new THREE.Vector3(game.X[sq] - (W - 1) / 2, levelY(game.Z[sq]) + 0.02 + lift, (H - 1) / 2 - game.Y[sq]);

const markerGeo = new THREE.SphereGeometry(0.13, 18, 12);
const ringGeo = new THREE.TorusGeometry(0.38, 0.045, 10, 36);
const hitGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.9, 12);
const markerMat = new THREE.MeshStandardMaterial({ color: '#7ef0a0', emissive: '#2fbf66', emissiveIntensity: 0.9 });
const markerMatFaded = new THREE.MeshStandardMaterial({ color: '#7ef0a0', emissive: '#2fbf66', emissiveIntensity: 0.6, transparent: true, opacity: 0.35, depthWrite: false });
const ringMat = new THREE.MeshStandardMaterial({ color: '#ff6b5a', emissive: '#ff3b2a', emissiveIntensity: 0.8 });
const warnMat = new THREE.MeshStandardMaterial({ color: '#ff6b5a', emissive: '#ff3b2a', emissiveIntensity: 1.2, transparent: true, opacity: 0.85 });
const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });

const COL = {
  armyL: new THREE.Color('#d6e8e4'), armyD: new THREE.Color('#5f8f89'),
  airL: new THREE.Color('#a8c2d6'), airD: new THREE.Color('#44627e'),
  last: new THREE.Color('#e2ec7a'), sel: new THREE.Color('#5ec8ff'),
  tgt: new THREE.Color('#8ff0b0'), warn: new THREE.Color('#ff6b5a'),
};

interface Anim { obj: THREE.Object3D; from: THREE.Vector3; to: THREE.Vector3; t0: number; }
let anims: Anim[] = [];
const dummy = new THREE.Object3D();

/** Rebuild the whole scene from the game state (cheap: 448 tiles + ≤96 pieces). */
function render3D(anim?: { move: Move; fromPos: THREE.Vector3; rook?: [THREE.Vector3, number] }) {
  const last = game.history[game.history.length - 1];
  const warnSet = new Set([...game.attackedKings(game.turn)]);

  for (let z = 0; z < L; z++) {
    const visible = focus < 0 || focus === z;
    tileMats[z].opacity = visible ? (isArmyLevel(z) ? 0.42 : 0.3) : 0.05;
    (frames[z].material as THREE.LineBasicMaterial).opacity = visible ? 0.65 : 0.12;
    frames[z].position.set(0, levelY(z), 0);
    const im = tiles[z];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = x + y * W;
      const sq = game.idx(x, y, z);
      dummy.position.set(x - (W - 1) / 2, levelY(z), (H - 1) / 2 - y);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
      const light = (x + y + z) % 2 === 1;
      let c = isArmyLevel(z) ? (light ? COL.armyL : COL.armyD) : (light ? COL.airL : COL.airD);
      if (last && (sq === last.from || sq === last.to)) c = COL.last;
      if (targets.has(sq)) c = COL.tgt;
      if (sq === selected) c = COL.sel;
      if (warnSet.has(sq)) c = COL.warn;
      im.setColorAt(i, c);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
  }

  // labels: level letters on every level, coordinates on the focused (or middle) level
  labelsGroup.clear();
  for (let z = 0; z < L; z++) {
    const s = label(LEVEL_NAMES[z], isArmyLevel(z) ? '#e8f3f1' : '#8fb0cc', 0.9);
    s.position.set(-(W / 2) - 0.9, levelY(z), H / 2 + 0.2);
    s.material.opacity = focus < 0 || focus === z ? 1 : 0.25;
    labelsGroup.add(s);
  }
  const cz = focus >= 0 ? focus : Math.round(MID);
  for (let x = 0; x < W; x++) {
    const s = label(FILE_NAMES[x], '#93aeab', 0.42);
    s.position.set(x - (W - 1) / 2, levelY(cz), H / 2 + 0.45);
    labelsGroup.add(s);
  }
  for (let y = 0; y < H; y++) {
    const s = label(String(y + 1), '#93aeab', 0.42);
    s.position.set(-(W / 2) - 0.4, levelY(cz), (H - 1) / 2 - y);
    labelsGroup.add(s);
  }

  // pieces
  piecesGroup.clear();
  anims = [];
  for (const sq of game.cells) {
    const p = game.board[sq];
    if (!isPiece(p)) continue;
    const c = colorOf(p);
    const z = game.Z[sq];
    const faded = focus >= 0 && focus !== z;
    const m = new THREE.Mesh(GEOS[typeOf(p)], (sq === selected ? PIECE_MAT.selected : faded ? PIECE_MAT.faded : PIECE_MAT.normal)[c]);
    m.position.copy(posOf(sq));
    if (typeOf(p) === KNIGHT) m.rotation.y = c === WHITE ? Math.PI / 2 : -Math.PI / 2;
    m.userData = { sq, piece: true };
    piecesGroup.add(m);
    if (anim && sq === anim.move.to) anims.push({ obj: m, from: anim.fromPos, to: m.position.clone(), t0: performance.now() });
    if (anim?.rook && sq === anim.rook[1]) anims.push({ obj: m, from: anim.rook[0], to: m.position.clone(), t0: performance.now() });
    if (warnSet.has(sq)) {
      const r = new THREE.Mesh(ringGeo, warnMat);
      r.rotation.x = Math.PI / 2;
      r.position.copy(posOf(sq, 0.04));
      piecesGroup.add(r);
    }
  }
  for (const a of anims) a.obj.position.copy(a.from);

  // move markers
  markersGroup.clear();
  for (const [sq, ms] of targets) {
    const faded = focus >= 0 && focus !== game.Z[sq];
    if (ms[0].capture) {
      const r = new THREE.Mesh(ringGeo, ringMat);
      r.rotation.x = Math.PI / 2;
      r.position.copy(posOf(ms[0].flags & FLAG_EP ? sq : sq, 0.05));
      markersGroup.add(r);
    } else {
      const d = new THREE.Mesh(markerGeo, faded ? markerMatFaded : markerMat);
      d.position.copy(posOf(sq, 0.2));
      markersGroup.add(d);
    }
    const hit = new THREE.Mesh(hitGeo, hitMat);
    hit.position.copy(posOf(sq, 0.45));
    hit.userData = { sq, marker: true };
    markersGroup.add(hit);
  }
}

// ------------------------------------------------------------------ picking

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function pickSquare(clientX: number, clientY: number): { sq: number; kind: 'marker' | 'piece' | 'tile' } | null {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  // explicit move markers win over anything in front of them
  const mh = raycaster.intersectObjects(markersGroup.children.filter(o => o.userData.marker), false);
  if (mh.length) return { sq: mh[0].object.userData.sq, kind: 'marker' };
  const hits = raycaster.intersectObjects([...piecesGroup.children.filter(o => o.userData.piece), ...tiles], false);
  for (const h of hits) {
    if (h.object.userData.piece) {
      const sq = h.object.userData.sq as number;
      if (focus >= 0 && game.Z[sq] !== focus) continue;
      return { sq, kind: 'piece' };
    }
    const z = h.object.userData.level as number;
    if (focus >= 0 && z !== focus) continue;
    const i = h.instanceId!;
    const sq = game.idx(i % W, Math.floor(i / W), z);
    if (targets.has(sq) || isPiece(game.board[sq])) return { sq, kind: 'tile' };
  }
  return null;
}

let downAt: [number, number] | null = null;
canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', e => {
  if (!downAt || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
  downAt = null;
  if (moved > 6) return; // that was a camera drag
  const hit = pickSquare(e.clientX, e.clientY);
  if (hit) clickSquare(hit.sq); else deselect();
});
let hoverPending = false;
canvas.addEventListener('pointermove', e => {
  if (hoverPending || e.buttons) return;
  hoverPending = true;
  requestAnimationFrame(() => {
    hoverPending = false;
    const hit = pickSquare(e.clientX, e.clientY);
    const own = hit && isPiece(game.board[hit.sq]) && colorOf(game.board[hit.sq]) === game.turn;
    canvas.style.cursor = hit && (hit.kind === 'marker' || targets.has(hit.sq) || own) ? 'pointer' : 'default';
  });
});

// ------------------------------------------------------------------ interaction

function clickSquare(sq: number) {
  if (over) return;
  if (selected >= 0 && targets.has(sq)) {
    const ms = targets.get(sq)!;
    if (ms.length > 1) askPromotion(ms); else doMove(ms[0]);
    return;
  }
  const p = game.board[sq];
  if (isPiece(p) && colorOf(p) === game.turn && sq !== selected) {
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

function deselect() {
  if (selected < 0) return;
  selected = -1;
  targets = new Map();
  refresh();
}

function doMove(m: Move) {
  const fromPos = posOf(m.from);
  let rook: [THREE.Vector3, number] | undefined;
  if (m.flags & FLAG_CASTLE) {
    const ks = m.to > m.from;
    rook = [posOf(ks ? m.from + 3 : m.from - 4), ks ? m.from + 1 : m.from - 1];
  }
  log.push(game.moveText(m));
  game.play(m);
  selected = -1;
  targets = new Map();
  const st = game.status();
  over = st.kind === 'playing' ? null : st;
  refresh({ move: m, fromPos, rook });
  save();
  if (over) setTimeout(showGameOver, 450);
}

function undo() {
  if (!game.history.length) return;
  game.undo();
  log.pop();
  over = null;
  selected = -1;
  targets = new Map();
  refresh();
  save();
}

function newGameClick() {
  game = newGame();
  log.length = 0;
  over = null;
  selected = -1;
  targets = new Map();
  refresh();
  save();
}

// ------------------------------------------------------------------ promotion dialog

const promoDlg = $('promoDlg');
function askPromotion(ms: Move[]) {
  const box = $('promoBtns');
  const names: Record<number, string> = { [QUEEN]: 'Queen', [ROOK]: 'Rook', [BISHOP]: 'Bishop', [KNIGHT]: 'Knight' };
  const glyph: Record<number, string> = { [QUEEN]: '♛', [ROOK]: '♜', [BISHOP]: '♝', [KNIGHT]: '♞' };
  box.innerHTML = '';
  for (const m of ms) {
    const b = document.createElement('button');
    b.innerHTML = `${glyph[m.promo]}<span>${names[m.promo]}</span>`;
    b.onclick = () => { promoDlg.classList.remove('open'); doMove(m); };
    box.appendChild(b);
  }
  promoDlg.classList.add('open');
  (box.firstChild as HTMLButtonElement).focus();
}

// ------------------------------------------------------------------ 2D level boards + HUD

const GLYPH = ' ♟♞♝♜♛♚';
const levelsEl = $('levels');
const focusbar = $('focusbar');

function renderPanels() {
  const last = game.history[game.history.length - 1];
  const warn = new Set(game.attackedKings(game.turn));
  let html = '';
  for (let z = L - 1; z >= 0; z--) {
    let count = 0, cells = '';
    for (let y = H - 1; y >= 0; y--) for (let x = 0; x < W; x++) {
      const sq = game.idx(x, y, z);
      const p = game.board[sq];
      const cls = ['c', (x + y + z) % 2 ? 'l' : 'd'];
      let g = '';
      if (isPiece(p)) { count++; g = GLYPH[typeOf(p)]; cls.push(colorOf(p) ? 'pb' : 'pw'); }
      if (last && (sq === last.from || sq === last.to)) cls.push('last');
      if (sq === selected) cls.push('sel');
      if (targets.has(sq)) cls.push(isPiece(p) || targets.get(sq)![0].capture ? 'cap' : 'tgt');
      if (warn.has(sq)) cls.push('warn');
      cells += `<div class="${cls.join(' ')}" data-sq="${sq}" title="${game.squareName(sq)}">${g}</div>`;
    }
    html += `<div class="lv ${isArmyLevel(z) ? '' : 'air'} ${focus === z ? 'focus' : ''}">
      <div class="lvh" data-level="${z}"><b>${LEVEL_NAMES[z]}</b><span>${count ? count + ' pieces' : 'empty'}</span></div>
      <div class="grid">${cells}</div></div>`;
  }
  levelsEl.innerHTML = html;

  focusbar.innerHTML = [`<button data-f="-1" class="army ${focus < 0 ? 'on' : ''}" title="Show all levels (0)">All</button>`,
    ...Array.from({ length: L }, (_, z) =>
      `<button data-f="${z}" class="${isArmyLevel(z) ? 'army' : ''} ${focus === z ? 'on' : ''}" title="Focus level ${LEVEL_NAMES[z]} (${z + 1})">${LEVEL_NAMES[z]}</button>`)].join('');

  // HUD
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
  else if (warn.size) {
    msg.textContent = `King${warn.size > 1 ? 's' : ''} under attack: ${[...warn].map(s => game.squareName(s)).join(', ')}`;
    msg.className = 'warn';
  } else msg.textContent = selected >= 0 ? `${game.squareName(selected)} selected · ${targets.size} target${targets.size === 1 ? '' : 's'}` : 'Click a piece to see where it can go.';
  $('lastmove').textContent = log.length ? `Last: ${log[log.length - 1]}` : '';
  $('log').innerHTML = log.map(s => `<li>${s}</li>`).join('');
}

levelsEl.addEventListener('click', e => {
  const t = e.target as HTMLElement;
  const cell = t.closest<HTMLElement>('[data-sq]');
  if (cell) { clickSquare(+cell.dataset.sq!); return; }
  const h = t.closest<HTMLElement>('[data-level]');
  if (h) setFocus(focus === +h.dataset.level! ? -1 : +h.dataset.level!);
});
focusbar.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-f]');
  if (b) setFocus(+b.dataset.f!);
});

function setFocus(z: number) { focus = z; refresh(); }

function statusText(s: Status) {
  switch (s.kind) {
    case 'checkmate': return `${s.winner === WHITE ? 'White' : 'Black'} wins: the last ${s.winner === WHITE ? 'black' : 'white'} king is checkmated.`;
    case 'stalemate': return 'Draw by stalemate: no legal moves, but not in check.';
    case 'draw50': return 'Draw: 50 moves without a capture or forward pawn move.';
    case 'repetition': return 'Draw by threefold repetition.';
    default: return '';
  }
}

function refresh(anim?: Parameters<typeof render3D>[0]) {
  render3D(anim);
  renderPanels();
}

// ------------------------------------------------------------------ menu & dialogs

const menu = $('menu');
const openMenu = () => { menu.classList.add('open'); $('mResume').focus(); };
const closeMenu = () => { menu.classList.remove('open'); disarmNew(); };
$('btnMenu').onclick = openMenu;
$('mResume').onclick = closeMenu;
menu.addEventListener('click', e => { if (e.target === menu) closeMenu(); });
const confirmNew = $('confirmNew');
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
  newGameClick();
  closeMenu();
};
$('mUndo').onclick = () => { undo(); };
$('mCam').onclick = () => { resetCamera(); closeMenu(); };
const spacingEl = $<HTMLInputElement>('spacing');
spacingEl.oninput = () => { spacing = +spacingEl.value; refresh(); };
const showLevels = $<HTMLInputElement>('showLevels');
const toggleLevels = (on = levelsEl.classList.contains('hidden')) => {
  levelsEl.classList.toggle('hidden', !on);
  showLevels.checked = on;
};
showLevels.onchange = () => toggleLevels(showLevels.checked);
$('btnLevels').onclick = () => toggleLevels();
if (innerWidth < 700) toggleLevels(false);

const overDlg = $('overDlg');
function showGameOver() {
  if (!over) return;
  $('overTitle').textContent = over.kind === 'checkmate' ? 'Checkmate' : 'Draw';
  $('overText').textContent = statusText(over);
  overDlg.classList.add('open');
}
$('overNew').onclick = () => { overDlg.classList.remove('open'); newGameClick(); };
$('overLook').onclick = () => overDlg.classList.remove('open');

addEventListener('keydown', e => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'Escape') {
    if (promoDlg.classList.contains('open')) promoDlg.classList.remove('open');
    else if (overDlg.classList.contains('open')) overDlg.classList.remove('open');
    else if (menu.classList.contains('open')) closeMenu();
    else if (selected >= 0) deselect();
    else openMenu();
    return;
  }
  if (menu.classList.contains('open') || promoDlg.classList.contains('open')) return;
  if (e.key >= '0' && e.key <= '9' && +e.key <= L) setFocus(+e.key - 1);
  else if (e.key === 'u' || e.key === 'U' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) undo();
  else if (e.key === 'l' || e.key === 'L') toggleLevels();
});

// ------------------------------------------------------------------ save / restore (this browser only)

const SAVE_KEY = 'trilevel-chess-v1';
function save() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(game.history.map(m => [m.from, m.to, m.promo]))); } catch { /* storage unavailable */ }
}
function restore() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return;
    for (const [from, to, promo] of JSON.parse(raw) as [number, number, number][]) {
      const m = game.legalMoves().find(x => x.from === from && x.to === to && x.promo === promo);
      if (!m) break;
      log.push(game.moveText(m));
      game.play(m);
    }
    const st = game.status();
    over = st.kind === 'playing' ? null : st;
  } catch { /* ignore broken save */ }
}

// ------------------------------------------------------------------ loop

restore();
refresh();
// open the level panel scrolled to the top army level
levelsEl.querySelector<HTMLElement>(`[data-level="${Math.max(...START_LEVELS)}"]`)?.parentElement?.scrollIntoView({ block: 'start' });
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

// expose for debugging in the console
Object.assign(window, {
  game: () => game,
  screenOf: (sq: number, lift = 0.2) => {
    const v = posOf(sq, lift).project(camera);
    return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight];
  },
  BLACK, KING,
});
export type { Color };
