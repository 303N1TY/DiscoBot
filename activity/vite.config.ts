import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

// En dev, /.proxy/* est relayé vers le serveur du bot (comme le fait Discord en production).
export default defineConfig({
  plugins: [preact()],
  server: {
    port: 5173,
    proxy: {
      '/.proxy/ws': { target: 'ws://localhost:8787', ws: true },
      '/.proxy': { target: 'http://localhost:8787' },
    },
  },
  build: { target: 'es2022', assetsInlineLimit: 0 },
});
