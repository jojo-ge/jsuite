import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { environmentEnv, environmentProject } from '../app.js'
import { checkoutStackContext, MAIN_ENVIRONMENT } from '../docker.js'
import { acquireHostLock, slotLockFor } from '../host-lock.js'

/**
 * Which environment of the port block a checkout is is said in one place:
 * `checkoutStackContext` (docker.ts), on the StackContext's `environment`,
 * from the checkout's path: `<main>/.worktrees/slot-<n>` is slot n, any other
 * checkout the main stack. The E2E database, the Playwright config and the
 * verify locks read it from there. A second place that decided it on its own
 * would still run and fail nothing: a slot's run would reset the main stack's
 * E2E database or queue on slot 0's lock. This spec holds the rule.
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const app = { name: 'brain', portBase: 21000 }

describe('checkoutStackContext', () => {
  it('is the main environment in the main checkout, set once', () => {
    expect(MAIN_ENVIRONMENT).toBe(0)
    expect(checkoutStackContext('/code/brain', app, '', {}).environment).toBe(MAIN_ENVIRONMENT)
  })

  it('names the compose project of its environment', () => {
    const ctx = checkoutStackContext('/code/brain', app, '', {})
    expect(ctx.projectName).toBe(environmentProject(app.name, ctx.environment))
    expect(ctx.compose).toEqual(['compose', '-p', 'brain', '-f', '/code/brain/docker-compose.yml', '--project-directory', '/code/brain'])
  })

  it('carries the host test database URL of its environment, as compose\'s environment holds it', () => {
    const ctx = checkoutStackContext('/code/brain', app, 'POSTGRES_TEST_PASSWORD=s3cret\n', { DATABASE_URL_TEST: 'postgresql://stale@localhost:1/x' })
    expect(ctx.testDatabaseUrl).toBe(environmentEnv(app, ctx.environment, { POSTGRES_TEST_PASSWORD: 's3cret' }).DATABASE_URL_TEST)
    expect(ctx.testDatabaseUrl).toBe('postgresql://brain_test:s3cret@localhost:21002/brain_test')
    expect(ctx.env.DATABASE_URL_TEST).toBe(ctx.testDatabaseUrl)
  })

  it('is slot n inside the slot\'s checkout, on the slot\'s compose file, project and ports', () => {
    const ctx = checkoutStackContext('/code/brain/.worktrees/slot-2', app, '', {})
    expect(ctx.environment).toBe(2)
    expect(ctx.projectName).toBe('brain-slot-2')
    expect(ctx.compose).toEqual(['compose', '-p', 'brain-slot-2', '-f', '/code/brain/.worktrees/slot-2/docker-compose.slot.yml', '--project-directory', '/code/brain/.worktrees/slot-2'])
    expect(ctx.testDatabaseUrl).toBe('postgresql://brain_test:brain_test@localhost:21022/brain_test')
    expect(ctx.env.PORT_DB).toBe('21021')
  })

  it('is the main stack in a directory that only looks like a slot', () => {
    for (const root of ['/code/brain/.worktrees/slot-5', '/code/brain/worktrees/slot-1'])
      expect(checkoutStackContext(root, app, '', {}), root).toMatchObject({ environment: MAIN_ENVIRONMENT, sandbox: null, projectName: 'brain' })
  })

  it('is a sandbox inside <home>/.worktrees/<slug>: its own project and compose file, its home\'s environment', () => {
    const ctx = checkoutStackContext('/code/brain/.worktrees/slot-2/.worktrees/tick-12', app, 'POSTGRES_TEST_PASSWORD=s3cret\n', { DATABASE_URL_TEST: 'postgresql://x@localhost:21002/x' })
    expect(ctx.environment).toBe(2)
    expect(ctx.sandbox).toEqual({ slug: 'tick-12', home: '/code/brain/.worktrees/slot-2' })
    expect(ctx.projectName).toBe('brain-wt-tick-12')
    expect(ctx.compose).toEqual(['compose', '-p', 'brain-wt-tick-12', '-f', '/code/brain/.worktrees/slot-2/.worktrees/tick-12/docker-compose.wt.yml', '--project-directory', '/code/brain/.worktrees/slot-2/.worktrees/tick-12'])
    // Its own test database, in its compose network: never its home's, on a published port.
    expect(ctx.testDatabaseUrl).toBe('postgresql://brain_test:s3cret@db-test:5432/brain_test')
    expect([ctx.env.DATABASE_URL_TEST, ctx.env.DATABASE_URL]).toEqual([ctx.testDatabaseUrl, ctx.testDatabaseUrl])
    expect(checkoutStackContext('/code/brain/.worktrees/tick-12', app, '', {})).toMatchObject({ environment: MAIN_ENVIRONMENT, projectName: 'brain-wt-tick-12' })
  })

  it('hands compose every slot\'s upstream for the main stack\'s Caddy', () => {
    const { env } = checkoutStackContext('/code/brain', app, '', {})
    expect([env.SLOT_1_UPSTREAM, env.SLOT_4_UPSTREAM]).toEqual(['host.docker.internal:21010', 'host.docker.internal:21040'])
  })
})

describe('a run inside a slot', () => {
  it.each([['slot 3', ['slot-3']], ['a sandbox cut in slot 3', ['slot-3', '.worktrees', 'tick-9']]])('in %s takes that slot\'s lock', async (_, below) => {
    // An app name of its own, so the spec never queues behind a real run.
    const name = `lockspec${process.pid}x${Date.now()}`.replace(/\d/g, d => 'abcdefghij'[Number(d)]!)
    const main = path.join(fs.realpathSync(os.tmpdir()), name)
    const ctx = checkoutStackContext(path.join(main, '.worktrees', ...below), { name, portBase: 21000 }, '', {})
    const file = slotLockFor(name, 3)
    expect(file).toBe(`/tmp/${name}-verify-slot-3.lock`)
    const release = await acquireHostLock(ctx, 'spec', { log: () => {}, env: {} })
    try {
      expect(JSON.parse(fs.readFileSync(`${file}.owner`, 'utf8')).cmd).toBe('spec')
      expect(fs.existsSync(`${slotLockFor(name, 0)}.owner`)).toBe(false)
    }
    finally {
      release()
      for (const f of [file, `${file}.owner`])
        fs.rmSync(f, { force: true })
    }
  })
})

/** The functions that take an environment number, and where in their arguments it stands. */
const TAKES_ENVIRONMENT: Record<string, number> = {
  environmentEnv: 1,
  environmentHost: 1,
  environmentProject: 1,
  environmentUrl: 1,
  portsFor: 1,
  portVars: 1,
  renderEnv: 2,
  slotLockFor: 1,
  stackEnv: 1,
}

/**
 * Pure. The top-level arguments of the call whose `(` stands at `open`, and
 * where the call ends: nested calls, arrays and objects are one argument each.
 */
function callArguments(source: string, open: number): { args: string[], end: number } {
  const args: string[] = []
  let depth = 0
  let start = open + 1
  for (let i = open; i < source.length; i++) {
    const c = source[i]!
    if ('([{'.includes(c)) {
      depth++
    }
    else if (')]}'.includes(c)) {
      depth--
      if (depth === 0) {
        args.push(source.slice(start, i).trim())
        return { args, end: i + 1 }
      }
    }
    else if (c === ',' && depth === 1) {
      args.push(source.slice(start, i).trim())
      start = i + 1
    }
  }
  return { args, end: source.length }
}

/** Pure. Each call in `source` that hands one of `TAKES_ENVIRONMENT` a literal environment number. */
function literalEnvironmentCalls(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(/\b([A-Za-z]\w*)\(/g)) {
    const at = TAKES_ENVIRONMENT[match[1]!]
    if (at === undefined)
      continue
    const open = match.index! + match[0].length - 1
    const { args, end } = callArguments(source, open)
    if (/^\d+$/.test(args[at] ?? ''))
      found.push(source.slice(match.index!, end))
  }
  return found
}

function scriptsUnder(dir: string): string[] {
  return fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name)
    if (entry.isDirectory())
      return entry.name === '__tests__' ? [] : scriptsUnder(rel)
    return /\.[cm]?ts$/.test(entry.name) ? [rel] : []
  })
}

describe('literalEnvironmentCalls', () => {
  it('names a call that pins an environment, and passes one that takes it from the context', () => {
    // The line e2e.ts once held: a nested call among the arguments.
    expect(literalEnvironmentCalls('const s = environmentEnv(appFile, 0, parseEnv(envText)).DATABASE_URL_TEST!')).toEqual(['environmentEnv(appFile, 0, parseEnv(envText))'])
    expect(literalEnvironmentCalls('environmentEnv(readAppFile(join(root, \'x\')), 0)')).toEqual(['environmentEnv(readAppFile(join(root, \'x\')), 0)'])
    expect(literalEnvironmentCalls('const e = environmentEnv(app, 0, current)')).toEqual(['environmentEnv(app, 0, current)'])
    expect(literalEnvironmentCalls('environmentProject(app.name, 0)')).toEqual(['environmentProject(app.name, 0)'])
    expect(literalEnvironmentCalls('environmentEnv(f(a, 0), n)')).toEqual([])
    expect(literalEnvironmentCalls('portsFor(s.app.portBase, 0).app')).toEqual(['portsFor(s.app.portBase, 0)'])
    expect(literalEnvironmentCalls('slotLockFor(APP, 0)')).toEqual(['slotLockFor(APP, 0)'])
    expect(literalEnvironmentCalls('renderEnv(text, app, 0)')).toEqual(['renderEnv(text, app, 0)'])
    expect(literalEnvironmentCalls('portsFor(s.app.portBase, s.environment).app')).toEqual([])
    expect(literalEnvironmentCalls('renderEnv(text, app, n)')).toEqual([])
  })
})

describe('the checkout\'s environment is decided in docker.ts alone', () => {
  const files = [...scriptsUnder('bin'), 'playwright.config.ts']

  it.each(files)('%s hands no environment function a literal environment', (file) => {
    expect(literalEnvironmentCalls(fs.readFileSync(path.join(repoRoot, file), 'utf8'))).toEqual([])
  })

  // The modules that once decided it on their own: they read app.json and
  // `.env` no more, and take the stack from their caller.
  it.each(['bin/lib/e2e.ts', 'bin/lib/host-lock.ts', 'playwright.config.ts'])('%s reads no app.json of its own', (file) => {
    const source = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(source).not.toMatch(/\breadAppFile\b|\benvironmentEnv\b/)
  })
})
