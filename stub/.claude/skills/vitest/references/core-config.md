---
name: vitest-configuration
description: Configure Vitest with vite.config.ts or vitest.config.ts
---

# Configuration

Vitest reads configuration from `vitest.config.ts` or `vite.config.ts`.

## Basic Setup

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // test options
  },
})
```

## Common Options

```ts
defineConfig({
  test: {
    globals: true,
    environment: 'node', // 'node', 'jsdom', 'happy-dom'
    setupFiles: ['./tests/setup.ts'],
    include: ['**/*.{test,spec}.{js,ts,jsx,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 5000,
    hookTimeout: 10000,

    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
    },

    pool: 'threads',
    poolOptions: {
      threads: { maxThreads: 4, minThreads: 1 },
    },

    clearMocks: true,
    restoreMocks: true,
    retry: 0,
    bail: 0,
  },
})
```

## Projects (Multi-config)

Run different configurations in the same Vitest process:

```ts
defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'jsdom',
        },
      },
    ],
  },
})
```

## Key Points

- Vitest uses Vite's transformation pipeline — same `resolve.alias`, plugins work
- `vitest.config.ts` takes priority over `vite.config.ts`
- `process.env.VITEST` is set to `true` when running tests

<!--
Source references:
- https://vitest.dev/config/
-->
