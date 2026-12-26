---
name: vi-utilities
description: vi helper for mocking, timers, utilities
---

# Vi Utilities

```ts
import { vi } from 'vitest'
```

## Mock Functions

```ts
const fn = vi.fn()
const fnWithImpl = vi.fn(x => x * 2)

vi.isMockFunction(fn) // true

fn.mockReturnValue(42)
fn.mockResolvedValue(data)
fn.mockRejectedValue(error)
fn.mockImplementation(() => 'result')
```

## Spying

```ts
const spy = vi.spyOn(obj, 'method')
vi.spyOn(obj, 'prop', 'get').mockReturnValue('value')
```

## Module Mocking

```ts
vi.mock('./module', () => ({ fn: vi.fn() }))

// Partial mock
vi.mock('./module', async importOriginal => ({
  ...(await importOriginal()),
  specificFn: vi.fn(),
}))

// Spy mode
vi.mock('./module', { spy: true })

// Import actual/mock
const actual = await vi.importActual('./module')
const mocked = await vi.importMock('./module')
```

## Fake Timers

```ts
vi.useFakeTimers()

vi.advanceTimersByTime(1000)
vi.advanceTimersByTimeAsync(1000)
vi.advanceTimersToNextTimer()
vi.runAllTimers()
vi.runAllTimersAsync()
vi.runOnlyPendingTimers()
vi.clearAllTimers()
vi.getTimerCount()
vi.isFakeTimers()
vi.useRealTimers()
```

## Mock Date/Time

```ts
vi.setSystemTime(new Date('2024-01-01'))
vi.getMockedSystemTime()
vi.getRealSystemTime()
```

## Global/Env Mocking

```ts
vi.stubGlobal('fetch', vi.fn())
vi.unstubAllGlobals()

vi.stubEnv('API_KEY', 'test')
vi.unstubAllEnvs()
```

## Hoisted Code

```ts
const mock = vi.hoisted(() => vi.fn())

vi.mock('./module', () => ({
  fn: mock,
}))
```

## Waiting Utilities

```ts
await vi.waitFor(async () => {
  const el = document.querySelector('.loaded')
  expect(el).toBeTruthy()
}, { timeout: 5000, interval: 100 })

const element = await vi.waitUntil(
  () => document.querySelector('.loaded'),
  { timeout: 5000 }
)
```

## vi.mocked Type Helper

```ts
import { myFn } from './module'

vi.mock('./module')

vi.mocked(myFn).mockReturnValue('typed')
vi.mocked(myModule, { deep: true })
```

## Reset Modules

```ts
vi.resetModules()
await vi.dynamicImportSettled()
```

## Global Mock Management

```ts
vi.clearAllMocks()
vi.resetAllMocks()
vi.restoreAllMocks()
```

<!--
Source references:
- https://vitest.dev/api/vi.html
-->
