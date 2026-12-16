import { defineConfig } from 'vite';

const apiUrl = process.env.API_URL ?? 'http://localhost:3001';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: Number(process.env.PORT ?? 5173),
    strictPort: true,
    proxy: {
      '/api': apiUrl,
      '/auth': apiUrl,
      '/health': apiUrl,
    },
  },
});
