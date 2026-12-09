import { defineConfig } from 'vite';

// Builds the internal ops service (server/ops/main.ts) into one bundled
// file, dist-server/ops.js, deployed as its own app on its own origin.
// Same approach as vite.server.config.ts: everything bundled, so the image
// needs no node_modules. Runs after build:server and must not wipe it.
export default defineConfig({
  publicDir: false,
  ssr: {
    noExternal: true,
    target: 'node',
  },
  // pg probes for the optional native binding; it is never installed here.
  resolve: { alias: { 'pg-native': '/dev/null' } },
  build: {
    ssr: 'server/ops/main.ts',
    outDir: 'dist-server',
    emptyOutDir: false,
    target: 'node22',
    sourcemap: true,
    minify: false,
    rollupOptions: {
      output: { entryFileNames: 'ops.js', chunkFileNames: 'chunks/ops-[name]-[hash].js', format: 'es' },
    },
  },
});
