/** Vitest runs the unit specs under src/ only; Playwright specs live in tests/browser/. */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Same `@/*` alias as vite.config.ts so copied registry components resolve in specs.
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
  },
});
