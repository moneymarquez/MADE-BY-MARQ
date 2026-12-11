import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Builds the home-design preview (ops-app/preview, synthetic data only) into
// dist-preview as one self-contained folder with relative paths, for owner
// review on a phone. Not part of the ops build or any deploy.
export default defineConfig({
  root: resolve(__dirname, 'ops-app/preview'),
  base: './',
  plugins: [react()],
  build: { outDir: resolve(__dirname, 'dist-preview'), emptyOutDir: true, assetsInlineLimit: 100_000, rollupOptions: { input: resolve(__dirname, 'ops-app/preview/home.html') } },
});
