import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': path.resolve(import.meta.dirname, 'shared'),
      '@simulator': path.resolve(import.meta.dirname, 'simulator'),
    },
  },
  test: {
    root: import.meta.dirname,
    include: ['shared/**/*.test.ts', 'server/**/*.test.ts', 'client/**/*.test.ts', 'simulator/**/*.test.ts'],
  },
});
