import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    // photo skies are megabytes each: keep them as separate files that load only when picked
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1200, // three.js alone is ~700 kB
  },
});
