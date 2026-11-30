/// <reference types="vitest/config" />
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'

export default defineConfig({
  build: {
    target: 'es2023',
    sourcemap: true,
    minify: false,
    emptyOutDir: true,
    lib: {
      entry: {
        index: resolve(import.meta.dirname, 'src/index.ts'),
        legacy: resolve(import.meta.dirname, 'src/legacy/index.ts'),
      },
      formats: ['es', 'cjs'],
      fileName: (format, entryName) => {
        const suffix = format === 'es' ? 'esm' : 'common'
        return entryName === 'index'
          ? `vait.${suffix}.js`
          : `vait.${entryName}.${suffix}.js`
      },
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'src/experimental/**'],
    testTimeout: 30_000,
    clearMocks: false,
    coverage: {
      enabled: true,
      provider: 'v8',
      reportsDirectory: 'coverage',
      reporter: ['text', 'lcov', 'json'],
      thresholds: {
        branches: 80,
        functions: 80,
        lines: 80,
        statements: -10,
      },
    },
  },
})
