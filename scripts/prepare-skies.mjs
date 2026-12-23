// Turns downloaded panoramas into web-sized sky images for the game.
//
//   npm run skies                      convert everything in skies-originals/
//   npm run skies -- --width 2048      smaller output (default 4096 wide)
//   npm run skies -- --exposure 1.5    brighter EXR/HDR conversions (default 1)
//   npm run skies -- --flip canyon     flip upside-down images whose file name contains "canyon"
//                                      (textures from 3D model downloads are often stored flipped)
//
// Input:  skies-originals/*.{exr,hdr,jpg,jpeg,png,webp,tif,tiff,avif}
// Output: src/skies/<name>.jpg   (2:1 equirectangular, picked up by the game automatically)
//
// EXR/HDR files hold more brightness than a screen can show, so they are tonemapped
// (auto exposure + ACES filmic curve), the same idea as Poly Haven's "Tonemapped JPG".
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { FloatType } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';

const SRC = 'skies-originals';
const OUT = 'src/skies';
const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const WIDTH = arg('width', 4096);
const EXPOSURE = arg('exposure', 1);
const flipIdx = process.argv.indexOf('--flip');
const FLIP = flipIdx > 0 ? (process.argv[flipIdx + 1] ?? '').toLowerCase() : '';

const aces = x => Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
const toSrgb = x => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

/** Float RGB(A) pixels -> 8-bit sRGB RGB, with auto exposure from the log-average luminance. */
function tonemap(data, w, h, flip) {
  const ch = data.length / (w * h);
  let sum = 0, n = 0;
  for (let i = 0; i < w * h; i += 7) {
    const o = i * ch;
    const l = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
    if (Number.isFinite(l)) { sum += Math.log(1e-4 + Math.max(0, l)); n++; }
  }
  const logAvg = Math.exp(sum / Math.max(1, n));
  const k = (0.5 / logAvg) * EXPOSURE; // 0.5 keeps a typical sky bright but not washed out
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const srcRow = flip ? h - 1 - y : y;
    for (let x = 0; x < w; x++) {
      const o = (srcRow * w + x) * ch, p = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const v = data[o + c];
        out[p + c] = Math.round(255 * toSrgb(aces(Number.isFinite(v) ? Math.max(0, v) * k : 0)));
      }
    }
  }
  return out;
}

function loadFloat(file, ext) {
  const buf = fs.readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  if (ext === '.exr') {
    const r = new EXRLoader().setDataType(FloatType).parse(ab);
    return { ...r, flip: true }; // EXRLoader stores rows bottom-up
  }
  const r = new HDRLoader().setDataType(FloatType).parse(ab);
  return { ...r, flip: false };
}

if (!fs.existsSync(SRC)) { console.log(`Put your panoramas in ./${SRC}/ first.`); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const files = fs.readdirSync(SRC).filter(f => /\.(exr|hdr|jpe?g|png|webp|tiff?|avif)$/i.test(f));
if (!files.length) { console.log(`No images found in ./${SRC}/`); process.exit(1); }

for (const f of files) {
  const ext = path.extname(f).toLowerCase();
  // "qwantani_moonrise_puresky_4k.exr" -> "qwantani_moonrise_puresky.jpg"
  const name = path.basename(f, path.extname(f)).replace(/[_-]\d+k$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  const outFile = path.join(OUT, name + '.jpg');
  const t0 = Date.now();
  try {
    let img;
    if (ext === '.exr' || ext === '.hdr') {
      const { width, height, data, flip } = loadFloat(path.join(SRC, f), ext);
      img = sharp(tonemap(data, width, height, flip), { raw: { width, height, channels: 3 } });
    } else {
      img = sharp(path.join(SRC, f), { limitInputPixels: false });
    }
    const flipThis = FLIP && f.toLowerCase().includes(FLIP);
    if (flipThis) img = img.flip(); // upside down -> right way up
    const meta = await img.metadata();
    const w = Math.min(WIDTH, meta.width ?? WIDTH);
    await img.resize({ width: w, height: Math.round(w / 2), fit: 'fill' })
      .jpeg({ quality: 85, mozjpeg: true })
      .toFile(outFile);
    const kb = Math.round(fs.statSync(outFile).size / 1024);
    const ratio = meta.width && meta.height ? meta.width / meta.height : 2;
    const warn = Math.abs(ratio - 2) > 0.05 ? `  (warning: input is ${meta.width}x${meta.height}, not 2:1, so it may look stretched)` : '';
    console.log(`✓ ${f} -> ${outFile}  ${w}x${Math.round(w / 2)}, ${kb} KB, ${Date.now() - t0} ms${flipThis ? ', flipped' : ''}${warn}`);
  } catch (e) {
    console.log(`✗ ${f}: ${e.message}`);
  }
}
console.log(`\nDone. Optional: add names/credits in ${OUT}/credits.json, then commit ${OUT}/.`);
