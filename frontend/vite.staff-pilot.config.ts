/**
 * Production build for the staff-only `/lecturer/` pilot.
 *
 * One entry (`staff/lecturer.html`), one same-origin cookie client, and nothing
 * else: no dev server, no loopback target, no synthetic fixture page, and no
 * student entry. The output is mounted at `/lecturer/` and served by FastAPI
 * behind the staff `forward_auth` gate, so the base path is fixed and asset
 * names stay content-hashed.
 */
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: new URL('./staff', import.meta.url).pathname,
  base: '/lecturer/',
  plugins: [tailwindcss()],
  build: {
    outDir: 'dist-lecturer',
    emptyOutDir: true,
    rollupOptions: {
      input: { lecturer: new URL('./staff/lecturer.html', import.meta.url).pathname },
    },
  },
});
