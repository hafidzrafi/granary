import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@granary/shared': path.resolve(import.meta.dirname, 'shared/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['shared/tests/**/*.test.ts', 'api/tests/**/*.test.ts', 'web/tests/**/*.test.ts'],
    passWithNoTests: false,
  },
});
