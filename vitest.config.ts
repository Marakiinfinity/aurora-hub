import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['test/helpers/global-db.ts'],
    // Vitest's default is one worker per CPU, less one: on the repository's
    // 2-CPU runners, a single worker. The database tests also wait, and 2
    // workers take about a quarter less time there; 3 are no faster, and
    // they push the slowest test towards its 5 s timeout.
    maxWorkers: Math.max(2, availableParallelism() - 1),
  },
});
