---
name: lifecycle-hooks
description: beforeEach, afterEach, beforeAll, afterAll, and around hooks
---

# Lifecycle Hooks

## Basic Hooks

```ts
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'

beforeAll(async () => {
  await setupDatabase()
})

afterAll(async () => {
  await teardownDatabase()
})

beforeEach(async () => {
  await clearTestData()
})

afterEach(async () => {
  await cleanupMocks()
})
```

## Cleanup Return Pattern

```ts
beforeAll(async () => {
  const server = await startServer()
  return async () => {
    await server.close() // Runs as afterAll
  }
})

beforeEach(async () => {
  const connection = await connect()
  return () => connection.close() // Runs as afterEach
})
```

## Scoped Hooks

```ts
describe('outer', () => {
  beforeEach(() => console.log('outer before'))

  describe('inner', () => {
    beforeEach(() => console.log('inner before'))
    test('test', () => {}) // outer before → inner before → test
  })
})
```

## Around Hooks

```ts
import { aroundEach } from 'vitest'

aroundEach(async (runTest) => {
  await db.beginTransaction()
  await runTest()
  await db.rollback()
})
```

## Test Hooks

```ts
import { onTestFailed, onTestFinished } from 'vitest'

test('with cleanup', () => {
  const db = connect()
  onTestFinished(() => db.close()) // Always runs
  onTestFailed(({ task }) => {
    console.log('Failed:', task.result?.errors)
  })
})
```

### Reusable Cleanup Pattern

```ts
function useTestDb() {
  const db = connect()
  onTestFinished(() => db.close())
  return db
}

test('query users', () => {
  const db = useTestDb()
  expect(db.query('SELECT * FROM users')).toBeDefined()
})
```

## Hook Execution Order

1. `beforeAll` (in order)
2. `beforeEach` (in order)
3. Test
4. `afterEach` (reverse order)
5. `afterAll` (reverse order)

<!--
Source references:
- https://vitest.dev/api/#beforeeach
-->
