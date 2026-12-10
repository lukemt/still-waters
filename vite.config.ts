import { defineConfig } from 'vite';

// PORT: dev server port (default 3000).
// ALLOWED_HOSTS: extra hostnames for the dev server, comma-separated
// (needed when you open it through a proxy or a tunnel).
const extraHosts = (process.env.ALLOWED_HOSTS ?? '')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    port: Number(process.env.PORT ?? 3000),
    strictPort: true,
    allowedHosts: ['localhost', ...extraHosts],
  },
});
