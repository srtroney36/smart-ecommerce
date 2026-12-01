import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the admin talks to the API through this proxy, so the session cookie is same-origin.
const api = process.env.API_URL ?? 'http://localhost:9000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/admin': api, '/store': api, '/uploads': api },
  },
});
