---
name: nuxt-db-requests
description: Guides database access patterns in this Nuxt app--handler-context `db`, Db injection into services, and useTransaction() for multi-step operations. Use when writing Drizzle queries, composing service calls that must be atomic, or when the user asks about database access, transactions, or multi-step DB operations.
---

# Database requests & transactions (this repo)

## Core pattern: `Db` injection

Every service method that touches Postgres takes **`db: Db`** as its **first** parameter. Callers decide whether to pass a plain connection or a transaction--services don't care which.

```typescript
import type { Db } from '../database'

export const ThingService = {
  async create(db: Db, name: string) {
    const [row] = await db.insert(schema.thing).values({ name }).returning()
    return row
  },
}
```

### Where `Db` comes from

| Context | How to get it |
|---------|---------------|
| Route handler | destructure `db` from the handler context ([ADR-0005](../../../docs/adr/0005-the-handler-context-supplies-the-database-and-the-time.md); a route never calls `useDrizzle()`) |
| Inside a transaction | `tx` callback arg (see below) |
| Backend tests | `getTestDb()` from `test/server/setup.ts` |

## Single-query requests

For a handler that calls **one** service method, pass the context `db` directly.

**Canonical example** -- [server/routes/api/notes/[id].get.ts](server/routes/api/notes/[id].get.ts):

```typescript
import type { GetNoteResponse } from '../../../types/notes/get'
import { idParamsSchema } from '../../../schemas/params'
import { NoteService } from '../../../services/note.service'

export default defineApiHandler(
  async ({ params: { id }, db }): Promise<GetNoteResponse> => {
    return NoteService.get(db, id)
  },
  { params: idParamsSchema },
)
```

No transaction needed--Postgres already wraps single statements in an implicit transaction.

## Multi-step operations: `useTransaction`

**Rule: any handler or service that performs two or more writes (or a read-then-write that must be consistent) MUST use `useTransaction`.**

[server/utils/transaction.ts](server/utils/transaction.ts) exports:

- **`useTransaction(db, fn, opts?)`** -- runs `fn` inside a transaction on `db`, the handle the caller was given; auto-commits on return, auto-rolls-back on throw.
- **`Transaction`** type -- the `tx` object, which satisfies `Db` so it passes directly into any service method.

### Usage in a route handler

```typescript
import { AuditService } from '../../services/audit.service'
import { ThingService } from '../../services/thing.service'
import { useTransaction } from '../../utils/transaction'

export default defineApiHandler(
  async ({ body, db, clock }) => {
    return useTransaction(db, async (tx) => {
      const thing = await ThingService.create(tx, body.name)
      await AuditService.log(tx, 'thing.created', thing.id, clock.now())
      return thing
    })
  },
  { body: createThingBodySchema },
)
```

If `AuditService.log` throws, the `ThingService.create` insert is rolled back automatically.

### Usage inside a service (nested calls)

When a service method orchestrates other service calls that must be atomic, accept `db: Db` as usual and call `db.transaction()` directly:

```typescript
export const OrderService = {
  async placeOrder(db: Db, userId: string, items: CartItem[]) {
    return db.transaction(async (tx) => {
      const order = await OrderService.createRow(tx, userId)
      for (const item of items) {
        await OrderService.addLineItem(tx, order.id, item)
        await InventoryService.decrement(tx, item.productId, item.qty)
      }
      return order
    })
  },
}
```

This keeps the service testable--tests pass `getTestDb()` and the transaction runs against the test DB.

### Transaction options

```typescript
useTransaction(db, fn, {
  isolationLevel: 'serializable',
  accessMode: 'read write',
  deferrable: false, // only meaningful with serializable + read only
})
```

Options are forwarded to `db.transaction()` unchanged — omitted options fall back to Postgres defaults (`read committed`, `read write`). Use `serializable` only when you need strict ordering guarantees (e.g. balance checks).

The note list is the example: its page and its total are two statements, so `NoteReads.page` in [server/services/note.reads.ts](server/services/note.reads.ts) runs them in one `repeatable read`, `read only` transaction, and a note made between them cannot make the total disagree with the page.

## When to use a transaction (decision guide)

| Scenario | Transaction? |
|----------|-------------|
| Single `select` / `insert` / `update` / `delete` | No |
| Read then write based on the read result | **Yes** |
| Multiple inserts/updates that must all succeed or all fail | **Yes** |
| Composing 2+ service methods that each write | **Yes** |
| Read-only query joining multiple tables | No (single statement) |

## Anti-patterns

- **Wrapping a single query in a transaction** -- adds overhead with no benefit.
- **Calling `useDrizzle()` inside a service method** -- breaks testability and ignores the transaction boundary. Always accept `db: Db`.
- **Mixing `useDrizzle()` and `tx` in the same logical operation** -- the `useDrizzle()` call runs outside the transaction, defeating atomicity.
- **Catching errors inside the transaction callback to "continue"** -- the transaction only rolls back if the callback throws. Swallowing errors means partial writes commit.

## Testing transactions

Backend tests use `getTestDb()` which is a real Postgres connection. Transactions work identically in tests:

```typescript
import { getTestDb } from '../../setup'

it('rolls back both writes when second fails', async () => {
  const db = getTestDb()
  await expect(
    db.transaction(async (tx) => {
      await ThingService.create(tx, 'item-1')
      await ThingService.create(tx, 'item-1') // unique violation
    }),
  ).rejects.toThrow()

  const rows = await db.select().from(schema.thing)
  expect(rows).toHaveLength(0) // both rolled back
})
```

## Related skills

- **Endpoint structure & TDD:** [nuxt-api-endpoint](../nuxt-api-endpoint/SKILL.md)
- **Backend tests:** [nuxt-backend-unit-tests](../nuxt-backend-unit-tests/SKILL.md)
- **Schema & factories:** [nuxt-drizzle-model](../nuxt-drizzle-model/SKILL.md)
