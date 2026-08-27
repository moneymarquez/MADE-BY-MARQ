import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    // In production one Worker serves both the site and /api/*, so the
    // frontend calls same-origin relative paths. In dev, Vite serves the
    // site and `npm run dev:api` (wrangler dev) serves the Worker on 8787 —
    // this proxy makes those look like one origin so the app code needs no
    // dev-only branch.
    proxy: {
      '/api': {
        target: process.env.DEV_API_TARGET || 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
})
