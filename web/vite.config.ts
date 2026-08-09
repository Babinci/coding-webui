import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev frontends proxy /api + /ws to the Fastify server on 4173.
// Prod: built into ../web/dist and served by the server itself.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:4173', changeOrigin: true },
      '/ws': { target: 'ws://127.0.0.1:4173', ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
