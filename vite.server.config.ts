import { defineConfig } from 'vite';

// Builds the Node.js server (server/main.ts) into one self-contained file,
// dist-server/server.js.
//
// Everything — including @anthropic-ai/sdk — is bundled in (noExternal), so
// the runtime Docker image needs no node_modules at all: smaller image,
// nothing to `npm install` in production, and no dependency drift between
// the build that was tested and the one that runs.
export default defineConfig({
  publicDir: false,
  ssr: {
    noExternal: true,
    target: 'node',
  },
  build: {
    ssr: 'server/main.ts',
    outDir: 'dist-server',
    emptyOutDir: true,
    target: 'node22',
    sourcemap: true,
    minify: false,
    rollupOptions: {
      output: { entryFileNames: 'server.js', chunkFileNames: 'chunks/[name]-[hash].js', format: 'es' },
    },
  },
});
