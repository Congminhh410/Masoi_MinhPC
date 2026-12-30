import { defineConfig } from 'vitest/config';

/** Tests against the Firebase emulators. `npm run test:rules` starts them; needs Java 21. */
export default defineConfig({
  // Never the keys of the developer: the emulators use a demo project.
  envDir: false,
  test: {
    include: ['tests/rules/**/*.test.ts'],
    // All files share one database.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
