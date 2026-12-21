import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Renderer only. `base: './'` so dist/index.html loads over file:// in Electron.
//
// NODE_ENV is forced to "development": tldraw treats file:// + NODE_ENV=production as a
// production deployment and, without a licence key, hides the editor after 5 s
// (see docs/adr/0001-pen.md, "Ліцензія tldraw"). The spike has no key, so it runs as a
// development build (React dev build too; slightly slower, irrelevant for event rates).
export default defineConfig({
  base: './',
  plugins: [react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('development') },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 6000, minify: false },
});
