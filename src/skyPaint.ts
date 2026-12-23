// Procedural sky painting (no three.js, no DOM) so it can run in a Web Worker.

export type SkyId = 'solid' | 'day' | 'cloudy' | 'sunset' | 'overcast' | 'night' | 'space';

/** Menu entries; `css` is a rough preview for the swatch button. */
export const SKIES: { id: SkyId; name: string; css: string }[] = [
  { id: 'solid', name: 'Solid colour', css: '' },
  { id: 'day', name: 'Clear day', css: 'radial-gradient(circle at 72% 30%,#fff8e0 0 7%,transparent 18%),linear-gradient(#2f6fd6,#bfe0ff)' },
  { id: 'cloudy', name: 'Clouds', css: 'radial-gradient(ellipse at 30% 45%,#fff 0 16%,transparent 30%),radial-gradient(ellipse at 70% 30%,#f2f5f8 0 14%,transparent 28%),linear-gradient(#4f86d6,#dde9f5)' },
  { id: 'sunset', name: 'Sunset', css: 'radial-gradient(circle at 60% 78%,#fff1c2 0 6%,#ff9a52 14%,transparent 40%),linear-gradient(#1d2a6b,#b24f7c 58%,#ffb26b)' },
  { id: 'overcast', name: 'Overcast', css: 'radial-gradient(ellipse at 40% 40%,#9aa3aa 0 20%,transparent 45%),linear-gradient(#6f7880,#c9cfd4)' },
  { id: 'night', name: 'Starry night', css: 'radial-gradient(circle at 75% 25%,#f4f1e6 0 6%,transparent 8%),radial-gradient(circle at 20% 30%,#fff 0 1.5%,transparent 2%),radial-gradient(circle at 45% 18%,#fff 0 1.2%,transparent 2%),radial-gradient(circle at 35% 55%,#fff 0 1%,transparent 2%),linear-gradient(#02040c,#13233f)' },
  { id: 'space', name: 'Deep space', css: 'radial-gradient(circle at 30% 40%,#7b2f9e,transparent 45%),radial-gradient(circle at 72% 62%,#1f7a8c,transparent 42%),radial-gradient(circle at 60% 20%,#fff 0 1.5%,transparent 2%),#05060a' },
];

// ------------------------------------------------------------------ noise

export const mulberry = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const hash3 = (x: number, y: number, z: number) => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const fade = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function noise3(x: number, y: number, z: number) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const u = fade(x - xi), v = fade(y - yi), w = fade(z - zi);
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v), w);
}
function fbm3(x: number, y: number, z: number, oct = 5) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) { s += a * noise3(x * f, y * f, z * f); n += a; a *= 0.5; f *= 2.03; }
  return s / n;
}
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const add = (a: RGB, b: RGB, k: number): RGB => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const norm = (x: number, y: number, z: number): RGB => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
const dot = (a: RGB, x: number, y: number, z: number) => a[0] * x + a[1] * y + a[2] * z;

/** Vertical gradient through colour stops [height, colour], height in -1..1. */
function gradient(stops: [number, string][], y: number): RGB {
  const s = stops.map(([h, c]) => [h, hex(c)] as [number, RGB]);
  if (y <= s[0][0]) return s[0][1];
  for (let i = 1; i < s.length; i++) if (y <= s[i][0]) return mix(s[i - 1][1], s[i][1], (y - s[i - 1][0]) / (s[i][0] - s[i - 1][0]));
  return s[s.length - 1][1];
}

/** Cloud layer: noise on a flat plane above the viewer, so clouds shrink towards the horizon. */
function clouds(x: number, y: number, z: number, coverage: number, scale = 1.6): number {
  if (y <= 0.01) return 0;
  const k = scale / (y + 0.12);
  const n = fbm3(x * k, z * k, 3.7, 6);
  return smooth(coverage, coverage + 0.22, n) * smooth(0.02, 0.18, y);
}

interface Painter { fog: string; pixel(x: number, y: number, z: number): RGB; stars?: { count: number; minY: number } }

function painter(id: Exclude<SkyId, 'solid'>): Painter {
  switch (id) {
    case 'day':
    case 'cloudy': {
      const sun = norm(0.55, 0.42, -0.6);
      const cov = id === 'day' ? 0.62 : 0.46;
      return {
        fog: id === 'day' ? '#bcdcf7' : '#d6e3ef',
        pixel(x, y, z) {
          let c = gradient(id === 'day'
            ? [[-1, '#3d5a73'], [-0.05, '#8fb1cc'], [0, '#c4e1fb'], [0.35, '#6fa6e8'], [1, '#2a62c9']]
            : [[-1, '#4d6275'], [-0.05, '#a3b9cb'], [0, '#e1ebf4'], [0.35, '#86afe0'], [1, '#3f74c8']], y);
          const d = Math.max(0, dot(sun, x, y, z));
          c = add(c, [255, 244, 214], d ** 900 * 1.2 + d ** 12 * 0.35);
          const cl = clouds(x, y, z, cov);
          if (cl > 0) {
            const shade = 0.78 + 0.22 * fbm3(x * 6, y * 6 + 1.3, z * 6, 3);
            c = mix(c, add([200 * shade, 206 * shade, 214 * shade], [255, 240, 220], d ** 6 * 0.15), cl * 0.95);
          }
          return c;
        },
      };
    }
    case 'overcast':
      return {
        fog: '#bcc3c8',
        pixel(x, y, z) {
          let c = gradient([[-1, '#4b5258'], [-0.05, '#9aa2a8'], [0, '#c4cacf'], [1, '#7b848b']], y);
          if (y > 0) {
            const n = fbm3(x * 2.2 / (y + 0.2), z * 2.2 / (y + 0.2), 1.1, 6);
            c = mix(c, n > 0.5 ? [205, 210, 214] : [112, 120, 127], Math.abs(n - 0.5) * 1.6 * smooth(0, 0.2, y));
          }
          return c;
        },
      };
    case 'sunset': {
      const sun = norm(0.2, 0.05, -1);
      return {
        fog: '#e8a07c',
        pixel(x, y, z) {
          let c = gradient([[-1, '#1b1630'], [-0.05, '#6a3f62'], [0, '#ffb070'], [0.12, '#e2717a'], [0.4, '#7b3f86'], [1, '#18235e']], y);
          const d = Math.max(0, dot(sun, x, y, z));
          c = add(c, [255, 214, 150], d ** 1500 * 1.4 + d ** 30 * 0.55 + d ** 4 * 0.18);
          const cl = clouds(x, y * 1.6, z, 0.55, 1.2);
          if (cl > 0) {
            const lit = d ** 3;
            c = mix(c, mix([92, 50, 92], [255, 150, 96], 0.25 + lit * 0.75), cl * 0.85);
          }
          return c;
        },
      };
    }
    case 'night': {
      const moon = norm(-0.5, 0.45, -0.75);
      const band = norm(0.3, 0.6, 0.74); // milky way plane normal
      return {
        fog: '#0f1c33',
        stars: { count: 2600, minY: -0.05 },
        pixel(x, y, z) {
          let c = gradient([[-1, '#020309'], [-0.05, '#0a1426'], [0, '#1a2b4a'], [0.3, '#0b1530'], [1, '#03060f']], y);
          const b = dot(band, x, y, z);
          c = add(c, [120, 130, 170], Math.exp(-b * b * 25) * fbm3(x * 5, y * 5, z * 5, 5) ** 2 * 0.45 * smooth(-0.05, 0.2, y));
          const d = dot(moon, x, y, z);
          if (d > 0.9993) c = mix([238, 234, 220], [190, 186, 176], fbm3(x * 400, y * 400, z * 400, 3) * 0.8);
          else c = add(c, [180, 190, 220], Math.max(0, d) ** 300 * 0.35 + Math.max(0, d) ** 20 * 0.06);
          return c;
        },
      };
    }
    case 'space':
      return {
        fog: '#06070c',
        stars: { count: 5200, minY: -1 },
        pixel(x, y, z) {
          const n1 = fbm3(x * 1.8 + 3, y * 1.8, z * 1.8, 6), n2 = fbm3(x * 2.1, y * 2.1 + 9, z * 2.1, 6);
          let c: RGB = [5, 6, 11];
          c = add(c, [150, 50, 190], smooth(0.45, 0.8, n1) ** 2 * 0.9);
          c = add(c, [30, 150, 170], smooth(0.5, 0.82, n2) ** 2 * 0.8);
          c = add(c, [255, 120, 90], smooth(0.62, 0.85, n1 * n2 * 1.6) * 0.35);
          return c;
        },
      };
  }
}

export interface Painted { data: Uint8ClampedArray; width: number; height: number; fog: string; stars?: { count: number; minY: number } }

/** Paint the sky's pixels (equirectangular, width × width/2). */
export function paintSky(id: Exclude<SkyId, 'solid'>, width: number): Painted {
  const W = width, H = width / 2;
  const data = new Uint8ClampedArray(W * H * 4);
  const p = painter(id);
  for (let j = 0; j < H; j++) {
    const lat = (0.5 - (j + 0.5) / H) * Math.PI, y = Math.sin(lat), r = Math.cos(lat);
    for (let i = 0; i < W; i++) {
      const lon = ((i + 0.5) / W) * 2 * Math.PI;
      const [cr, cg, cb] = p.pixel(r * Math.cos(lon), y, r * Math.sin(lon));
      const o = (j * W + i) * 4;
      data[o] = cr; data[o + 1] = cg; data[o + 2] = cb; data[o + 3] = 255;
    }
  }
  return { data, width: W, height: H, fog: p.fog, stars: p.stars };
}
