import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.API_URL ?? 'http://127.0.0.1:3300';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': target, '/vp': target, '/img': target },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('shaka-player')) return 'shaka';
          if (id.includes('node_modules/react') || id.includes('react-router') || id.includes('@tanstack')) return 'vendor';
        },
      },
    },
  },
});
