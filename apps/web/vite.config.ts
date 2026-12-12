import { defineConfig, defaultClientConditions } from 'vite';
import react from '@vitejs/plugin-react';

const DAEMON = `http://127.0.0.1:${process.env.CIC_PORT ?? '7777'}`;

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Use workspace packages' TypeScript sources directly.
    conditions: ['source', ...defaultClientConditions],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: DAEMON },
      '/ws': { target: DAEMON, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
