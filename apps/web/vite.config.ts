import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Same-origin in dev too, so cookies and CSRF behave exactly like production.
    proxy: { '/api': process.env.API_PROXY ?? 'http://localhost:4000' },
  },
});
