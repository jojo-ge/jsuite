---
name: describe-api
description: describe/suite for grouping tests into logical blocks
---

# Describe API

## Basic Usage

```ts
import { describe, expect, test } from 'vitest'

describe('Math', () => {
  test('adds numbers', () => {
    expect(1 + 1).toBe(2)
  })
})
```

## Nested Suites

```ts
describe('User', () => {
  describe('when logged in', () => {
    test('shows dashboard', () => {})
    test('can update profile', () => {})
  })

  describe('when logged out', () => {
    test('shows login page', () => {})
  })
})
```

## Suite Options

```ts
describe('slow tests', { timeout: 30_000 }, () => {
  test('test 1', () => {}) // inherits 30s timeout
})
```

## Suite Modifiers

```ts
describe.skip('skipped suite', () => {})
describe.skipIf(process.env.CI)('not in CI', () => {})
describe.only('only this suite runs', () => {})
describe.todo('implement later')

describe.concurrent('parallel tests', () => {
  test('test 1', async ({ expect }) => {})
  test('test 2', async ({ expect }) => {})
})

describe.shuffle('random order', () => {
  test('test 1', () => {})
  test('test 2', () => {})
})
```

## Parameterized Suites

```ts
describe.each([
  { name: 'Chrome', version: 100 },
  { name: 'Firefox', version: 90 },
])('$name browser', ({ name, version }) => {
  test('has version', () => {
    expect(version).toBeGreaterThan(0)
  })
})
```

## Hooks in Suites

```ts
describe('Database', () => {
  let db

  beforeAll(async () => {
    db = await createDb()
  })

  afterAll(async () => {
    await db.close()
  })

  beforeEach(async () => {
    await db.clear()
  })

  test('insert works', async () => {
    await db.insert({ name: 'test' })
    expect(await db.count()).toBe(1)
  })
})
```

<!--
Source references:
- https://vitest.dev/api/#describe
-->
