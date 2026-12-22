import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Many of these tests drive headless Chromium, and whichever runs first starts it:
    // on CI that alone can pass vitest's default of 5 seconds.
    testTimeout: 30_000,
  },
});
