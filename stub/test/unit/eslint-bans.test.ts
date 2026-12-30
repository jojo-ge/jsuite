// The import bans in eslint.config.mjs, run through ESLint itself over the
// repo's own config: the UI layer imports nothing from the server or the
// app's composables (ADR-0004), and a route takes its database from the
// handler context, never from `useDrizzle()` (ADR-0005). Each fixture is
// linted as text at a path the ban covers, so no file is written.
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const eslint = new ESLint({ cwd: repoRoot })

/** The `ts/no-restricted-imports` messages ESLint gives `source` linted as `file`. */
async function restricted(file: string, source: string): Promise<string[]> {
  const [result] = await eslint.lintText(source, { filePath: file })
  return (result?.messages ?? [])
    .filter(message => message.ruleId === 'ts/no-restricted-imports')
    .map(message => message.message)
}

// ESLint loads eslint.config.mjs, with every plugin it names, on its first
// lint: seconds on a cold disk, which the first case used to pay. An empty file
// loads the same config, under a limit of its own.
beforeAll(async () => {
  await eslint.lintText('', { filePath: 'layers/ui/app/utils/fixture.ts' })
}, 30_000)

describe('the UI layer ban', () => {
  it('refuses a server import in the layer', async () => {
    const messages = await restricted('layers/ui/app/utils/fixture.ts', 'import type { ApiHandlerContext } from \'~~/server/types/api\'\n\nexport type Ctx = ApiHandlerContext\n')
    expect(messages).toEqual([expect.stringContaining('UI layer must not import server types (ADR-0004)')])
  })

  it('refuses an app composable in the layer', async () => {
    const messages = await restricted('layers/ui/app/utils/fixture.ts', 'import { notesListKey } from \'~/composables/notes/keys\'\n\nexport const key = notesListKey\n')
    expect(messages).toEqual([expect.stringContaining('UI layer must not import app composables (ADR-0004)')])
  })

  it('lets the app import the same module', async () => {
    expect(await restricted('app/utils/fixture.ts', 'import type { ApiHandlerContext } from \'~~/server/types/api\'\n\nexport type Ctx = ApiHandlerContext\n')).toEqual([])
  })
})

describe('the route ban', () => {
  const ROUTE = 'server/routes/api/notes/fixture.get.ts'

  it('refuses useDrizzle in a route', async () => {
    const messages = await restricted(ROUTE, 'import { useDrizzle } from \'../../../database\'\n\nexport default defineEventHandler(() => useDrizzle())\n')
    expect(messages).toEqual([expect.stringContaining('use `ctx.db` (ADR-0005)')])
  })

  it('lets a route import the database\'s types', async () => {
    expect(await restricted(ROUTE, 'import type { Db } from \'../../../database\'\n\nexport type Handle = Db\n')).toEqual([])
  })

  it('lets server code outside the routes call useDrizzle', async () => {
    expect(await restricted('server/utils/fixture.ts', 'import { useDrizzle } from \'../database\'\n\nexport const db = useDrizzle\n')).toEqual([])
  })
})

describe('no factory ban', () => {
  it('leaves a backend spec free to build its rows with any factory', async () => {
    const source = 'import { createNote } from \'../../factories/note.factory\'\n\nexport const make = createNote\n'
    expect(await restricted('test/server/services/fixture.test.ts', source)).toEqual([])
  })
})
