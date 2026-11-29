/** Unit-test entry for the isolated staff preview. */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: new URL('./staff', import.meta.url).pathname,
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
