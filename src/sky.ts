// Skyboxes for the scene background: painted procedurally (no image downloads),
// in a Web Worker when possible, then turned into an equirectangular texture.
import * as THREE from 'three';
import { paintSky, mulberry, Painted, SkyId } from './skyPaint';
import SkyWorker from './skyWorker?worker&inline';

export { SKIES } from './skyPaint';
export type { SkyId } from './skyPaint';

const WIDTH = 1536;

function paintInWorker(id: Exclude<SkyId, 'solid'>): Promise<Painted> {
  return new Promise(resolve => {
    let w: Worker;
    try { w = new SkyWorker(); } catch { resolve(paintSky(id, WIDTH)); return; }
    w.onmessage = (e: MessageEvent<Painted>) => { w.terminate(); resolve(e.data); };
    w.onerror = () => { w.terminate(); resolve(paintSky(id, WIDTH)); };
    w.postMessage({ id, width: WIDTH });
  });
}

/** Build the sky texture; resolves once it's ready. */
export async function makeSky(id: Exclude<SkyId, 'solid'>): Promise<{ texture: THREE.Texture; fog: string }> {
  const p = await paintInWorker(id);
  const canvas = document.createElement('canvas');
  canvas.width = p.width; canvas.height = p.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(p.data), p.width, p.height), 0, 0);
  if (p.stars) {
    const W = p.width, H = p.height, rnd = mulberry(42);
    for (let k = 0; k < p.stars.count; k++) {
      const y = p.stars.minY + rnd() * (1 - p.stars.minY);
      const v = 0.5 - Math.asin(y) / Math.PI;
      const u = rnd();
      const big = rnd() > 0.97;
      const rad = big ? 1.3 + rnd() : 0.45 + rnd() * 0.6;
      const a = (0.35 + rnd() * 0.65) * Math.min(1, (y + 0.1) * 4 + (p.stars.minY < -0.5 ? 1 : 0));
      const tint = rnd();
      ctx.fillStyle = tint > 0.85 ? `rgba(255,215,180,${a})` : tint < 0.12 ? `rgba(180,205,255,${a})` : `rgba(255,255,255,${a})`;
      // stretch horizontally near the poles so stars stay round on the sphere
      const sx = rad / Math.max(0.15, Math.cos(Math.asin(y)));
      ctx.beginPath(); ctx.ellipse(u * W, v * H, sx, rad, 0, 0, Math.PI * 2); ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, fog: p.fog };
}

// ------------------------------------------------------------------ photo skies

export interface Credit { name?: string; author?: string; license?: string; url?: string }
export interface ImageSky { id: string; name: string; url: string; credit?: Credit }

// Every image dropped into src/skies/ becomes a preset (see src/skies/README.md).
const IMAGE_URLS = import.meta.glob('./skies/*.{jpg,jpeg,png,webp}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const CREDITS = (Object.values(import.meta.glob('./skies/credits.json', { eager: true, import: 'default' }))[0] ?? {}) as Record<string, Credit>;
const titleCase = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();

export const IMAGE_SKIES: ImageSky[] = Object.entries(IMAGE_URLS).map(([path, url]) => {
  const file = path.split('/').pop()!;
  const base = file.replace(/\.[^.]+$/, '');
  const credit = CREDITS[file] ?? CREDITS[base];
  return { id: 'img:' + base, name: credit?.name || titleCase(base), url, credit };
}).sort((a, b) => a.name.localeCompare(b.name));

/** Average colour of the horizon band, used for the fog so distant pieces blend in. */
function horizonColour(src: CanvasImageSource): string {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 32;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0, 64, 32);
  const d = ctx.getImageData(0, 14, 64, 4).data;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4, h = (v: number) => Math.round(v / n).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}

function canvasSky(canvas: HTMLCanvasElement) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, fog: horizonColour(canvas) };
}

/** Draw an image into a canvas no wider than maxWidth (big photos break on some GPUs). */
function fitCanvas(img: CanvasImageSource & { width: number; height: number }, maxWidth: number) {
  const s = Math.min(1, maxWidth / img.width);
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

export async function loadImageSky(url: string, maxWidth: number) {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  await img.decode();
  return canvasSky(fitCanvas(img, maxWidth));
}

/** Turn a picked file into a sky; also returns a resized JPEG to store for next time. */
export async function fileToSky(file: Blob, maxWidth: number) {
  const bmp = await createImageBitmap(file);
  const ratio = bmp.width / bmp.height;
  const canvas = fitCanvas(bmp, maxWidth);
  bmp.close();
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('encode failed'))), 'image/jpeg', 0.9));
  return { ...canvasSky(canvas), blob, notPanorama: Math.abs(ratio - 2) > 0.1 };
}

// ------------------------------------------------------------------ IndexedDB (one stored custom image)

const DB = 'trilevel-chess', STORE = 'files';
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => {
    const q = fn(d.transaction(STORE, mode).objectStore(STORE));
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
export const storeCustomSky = (b: Blob) => tx('readwrite', s => s.put(b, 'customSky'));
export const loadCustomSky = () => tx<Blob | undefined>('readonly', s => s.get('customSky') as IDBRequest<Blob | undefined>);
export const deleteCustomSky = () => tx('readwrite', s => s.delete('customSky'));
