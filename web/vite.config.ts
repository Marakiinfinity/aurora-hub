import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `npm run web:dev`: the page on :5173, everything else from the hub on :8080.
const hub = process.env.HUB_URL ?? 'http://localhost:8080';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    proxy: {
      '/api/ws': { target: hub, ws: true },
      '/api': hub,
      '/auth': hub,
      '/signin': hub,
    },
  },
});
