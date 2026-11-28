/** Compile Tailwind utilities alongside the existing React application styles. */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss()],
  // Mirrors the `@/*` path in tsconfig.json; copied registry components import it.
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
