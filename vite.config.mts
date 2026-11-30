/// <reference types="vitest/config" />
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'

const entries = {
  index: resolve(import.meta.dirname, 'src/index.ts'),
  legacy: resolve(import.meta.dirname, 'src/legacy/index.ts'),
}

export default defineConfig(({ mode }) => {
  const is_cjs = mode === 'cjs'
  const format: 'es' | 'cjs' = is_cjs ? 'cjs' : 'es'
  const suffix = is_cjs ? 'common.cjs' : 'esm.js'

  return {
    build: {
      target: 'es2023',
      sourcemap: true,
      minify: false,
      // ESM 先构建并清空 dist，CJS 随后追加 .cjs 产物。
      emptyOutDir: !is_cjs,
      lib: {
        entry: entries,
        formats: [format],
        fileName: (_format, entryName) =>
          entryName === 'index'
            ? `vait.${suffix}`
            : `vait.${entryName}.${suffix}`,
      },
      rollupOptions: {
        output: {
          chunkFileNames: is_cjs ? '[name]-[hash].cjs' : '[name]-[hash].js',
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
  }
})
