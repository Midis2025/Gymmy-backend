import path from 'node:path';
import { defineConfig } from 'vitest/config';

const rootDir = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
    },
  },
  test: {
    clearMocks: true,
    restoreMocks: true,
    projects: [
      {
        resolve: {
          alias: {
            '@': path.resolve(rootDir, 'src'),
          },
        },
        test: {
          name: 'backend',
          environment: 'node',
          include: ['tests/**/*.test.ts'],
          clearMocks: true,
          restoreMocks: true,
          testTimeout: 30_000,
          hookTimeout: 120_000,
          // Mongo-backed suites each own an isolated in-memory server; running
          // files sequentially keeps memory predictable and makes ordering
          // dependencies impossible.
          fileParallelism: false,
        },
      },
      {
        resolve: {
          alias: {
            '@': path.resolve(rootDir, 'src'),
          },
        },
        test: {
          name: 'frontend',
          environment: 'jsdom',
          include: ['tests/**/*.test.tsx'],
          setupFiles: ['./tests/setup.ts'],
          clearMocks: true,
          restoreMocks: true,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
