// Paints a sky off the main thread so the game never freezes.
import { paintSky, SkyId } from './skyPaint';

self.onmessage = (e: MessageEvent<{ id: Exclude<SkyId, 'solid'>; width: number }>) => {
  const out = paintSky(e.data.id, e.data.width);
  (self as unknown as Worker).postMessage(out, [out.data.buffer]);
};
