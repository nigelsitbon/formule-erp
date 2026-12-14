import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Le front est servi par l'API (même domaine) : en local, Vite relaie les appels vers le serveur Fastify.
const api = ['/health', '/signup', '/login', '/me', '/products', '/parties', '/channels', '/channel-prices', '/locations',
  '/stock', '/boms', '/production-orders', '/import', '/settings'];
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { proxy: Object.fromEntries(api.map((p) => [p, 'http://localhost:3000'])) },
});
