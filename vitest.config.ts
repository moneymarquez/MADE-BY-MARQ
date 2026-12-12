import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Many ops tests create a fresh database and apply every migration, some
    // inside the test itself. On a busy CI runner that can take longer than
    // vitest's defaults (5 s per test, 10 s per hook), which failed tests
    // that were otherwise fine. A genuinely stuck test still fails.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
