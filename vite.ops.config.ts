import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// The ops UI (index.html) and the client portal (portal.html), built into
// dist-ops and served by the ops service on its own origin. In dev, Vite
// proxies /api to a local `ops:serve` (OPS_PORT, default 3100).
export default defineConfig({
  root: resolve(__dirname, 'ops-app'),
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'dist-ops'),
    emptyOutDir: true,
    rollupOptions: { input: { index: resolve(__dirname, 'ops-app/index.html'), portal: resolve(__dirname, 'ops-app/portal.html'), questionnaire: resolve(__dirname, 'ops-app/questionnaire.html') } },
  },
  server: { port: 5174, proxy: { '/api': { target: process.env.OPS_DEV_API || 'http://localhost:3100', changeOrigin: false } } },
});
