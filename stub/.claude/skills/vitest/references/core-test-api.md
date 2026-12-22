---
name: test-api
description: test/it function for defining tests with modifiers
---

# Test API

## Basic Test

```ts
import { expect, it, test } from 'vitest'

test('adds numbers', () => {
  expect(1 + 1).toBe(2)
})

it('works the same', () => {
  expect(true).toBe(true)
})
```

## Async Tests

```ts
test('async test', async () => {
  const result = await fetchData()
  expect(result).toBeDefined()
})
```

## Test Options

```ts
test('slow test', async () => {}, 10_000)

test('with options', { timeout: 10_000, retry: 2 }, async () => {})
```

## Test Modifiers

```ts
test.skip('skipped test', () => {})
test.skipIf(process.env.CI)('not in CI', () => {})
test.runIf(process.env.CI)('only in CI', () => {})

test.only('only this runs', () => {})

test.todo('implement later')

test.fails('expected to fail', () => {
  expect(1).toBe(2)
})

test.concurrent('parallel', async ({ expect }) => {
  expect(await fetch1()).toBe('result')
})
```

## Parameterized Tests

### test.each

```ts
test.each([
  [1, 1, 2],
  [1, 2, 3],
])('add(%i, %i) = %i', (a, b, expected) => {
  expect(a + b).toBe(expected)
})

test.each([
  { a: 1, b: 1, expected: 2 },
  { a: 1, b: 2, expected: 3 },
])('add($a, $b) = $expected', ({ a, b, expected }) => {
  expect(a + b).toBe(expected)
})
```

### test.for (preferred over .each)

```ts
test.for([
  [1, 1, 2],
  [1, 2, 3],
])('add(%i, %i) = %i', ([a, b, expected], { expect }) => {
  expect(a + b).toBe(expected)
})
```

## Custom Test with Fixtures

```ts
import { test as base } from 'vitest'

const test = base.extend({
  db: async ({}, use) => {
    const db = await createDb()
    await use(db)
    await db.close()
  },
})

test('query', async ({ db }) => {
  const users = await db.query('SELECT * FROM users')
  expect(users).toBeDefined()
})
```

## Tags

```ts
test('database test', { tags: ['db', 'slow'] }, async () => {})
// Run with: vitest --tags db
```

<!--
Source references:
- https://vitest.dev/api/#test
-->
