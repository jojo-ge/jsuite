import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { environmentEnv, environmentProject } from '../app.js'
import { MAIN_ENVIRONMENT, mainStackContext } from '../docker.js'

/**
 * Which environment of the port block a checkout is — 0, the main stack, for
 * now — is said in one place: `mainStackContext` (docker.ts), on the
 * StackContext's `environment`. The E2E database, the Playwright config and
 * the verify locks read it from there. A second place that decides it on its
 * own still runs and fails nothing once slots come: a slot's run would reset
 * the main stack's E2E database or queue on slot 0's lock. This spec holds the
 * rule.
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const app = { name: 'brain', portBase: 21000 }

describe('mainStackContext', () => {
  it('is the main environment, set once', () => {
    expect(MAIN_ENVIRONMENT).toBe(0)
    expect(mainStackContext('/code/brain', app, '', {}).environment).toBe(MAIN_ENVIRONMENT)
  })

  it('names the compose project of its environment', () => {
    const ctx = mainStackContext('/code/brain', app, '', {})
    expect(ctx.projectName).toBe(environmentProject(app.name, ctx.environment))
    expect(ctx.compose.slice(0, 3)).toEqual(['compose', '-p', ctx.projectName])
  })

  it('carries the host test database URL of its environment, as compose\'s environment holds it', () => {
    const ctx = mainStackContext('/code/brain', app, 'POSTGRES_TEST_PASSWORD=s3cret\n', { DATABASE_URL_TEST: 'postgresql://stale@localhost:1/x' })
    expect(ctx.testDatabaseUrl).toBe(environmentEnv(app, ctx.environment, { POSTGRES_TEST_PASSWORD: 's3cret' }).DATABASE_URL_TEST)
    expect(ctx.testDatabaseUrl).toBe('postgresql://brain_test:s3cret@localhost:21002/brain_test')
    expect(ctx.env.DATABASE_URL_TEST).toBe(ctx.testDatabaseUrl)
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
