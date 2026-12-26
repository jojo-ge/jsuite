import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { environmentEnv } from '../app.js'
import { checkoutStackContext } from '../docker.js'
import { e2eDatabaseUrl, givenDatabase, hostE2eDatabase } from '../e2e.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('e2eDatabaseUrl', () => {
  it('names a database of its own in the same server, so E2E runs beside the backend suite', () => {
    expect(e2eDatabaseUrl('postgresql://brain_test:pw@localhost:23402/brain_test')).toEqual({
      url: 'postgresql://brain_test:pw@localhost:23402/brain_test_e2e',
      name: 'brain_test_e2e',
    })
  })

  it('keeps the query string', () => {
    expect(e2eDatabaseUrl('postgresql://u:p@localhost:5433/db?sslmode=disable').url).toBe('postgresql://u:p@localhost:5433/db_e2e?sslmode=disable')
  })
})

describe('hostE2eDatabase', () => {
  const main = (app: { name: string, portBase: number }, envText: string) => checkoutStackContext('/code/app', app, envText, {})

  // The test database server of the main stack, as a process on the host
  // reaches it: localhost on the block's dbTest port (base + 2), as the
  // `<app>_test` user, and the database named after the app.
  it('is the app\'s test database server on its block\'s port, under the app\'s database name', () => {
    expect(hostE2eDatabase(main({ name: 'brain', portBase: 23400 }, ''))).toEqual({
      server: 'postgresql://brain_test:brain_test@localhost:23402/brain_test',
      url: 'postgresql://brain_test:brain_test@localhost:23402/brain_test_e2e',
      name: 'brain_test_e2e',
    })
  })

  it('follows app.json, never a port or a name `.env` still holds', () => {
    const env = 'DATABASE_URL_TEST=postgresql://old:old@localhost:5433/old_test\nPOSTGRES_TEST_DB=old_test\n'
    expect(hostE2eDatabase(main({ name: 'ledger', portBase: 30100 }, env)).url).toBe('postgresql://ledger_test:ledger_test@localhost:30102/ledger_test_e2e')
  })

  it('takes the test password `.env` holds', () => {
    expect(hostE2eDatabase(main({ name: 'brain', portBase: 23400 }, 'POSTGRES_TEST_PASSWORD=s3cret\n')).url).toBe('postgresql://brain_test:s3cret@localhost:23402/brain_test_e2e')
  })

  // The environment is the context's, never 0 decided here: a slot's run must
  // reset and seed its own `<app>_test_e2e`, on its own dbTest port, not the
  // main stack's.
  it('is in the test database server of the stack\'s environment', () => {
    const app = { name: 'brain', portBase: 23400 }
    const slot2 = { testDatabaseUrl: environmentEnv(app, 2).DATABASE_URL_TEST! }
    expect(hostE2eDatabase(slot2)).toEqual({
      server: 'postgresql://brain_test:brain_test@localhost:23422/brain_test',
      url: 'postgresql://brain_test:brain_test@localhost:23422/brain_test_e2e',
      name: 'brain_test_e2e',
    })
  })
})

describe('givenDatabase', () => {
  it('is its own server, named as the URL names it', () => {
    expect(givenDatabase('postgresql://u:p@localhost:5433/my%20db')).toEqual({ server: 'postgresql://u:p@localhost:5433/my%20db', url: 'postgresql://u:p@localhost:5433/my%20db', name: 'my db' })
  })
})

// The runner, read as text: what it must and must not call.
describe('bin/test-e2e', () => {
  const runner = fs.readFileSync(path.join(repoRoot, 'bin/test-e2e.ts'), 'utf8')
  const code = runner.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n')

  // One browser on one worker against a database of its own: it queues behind
  // no full suite, and none queues behind it.
  it('takes no lock, the machine\'s or the slot\'s', () => {
    expect(code).not.toMatch(/host-lock|acquireSuiteLock|acquireHostLock|machineLockFor|slotLockFor/)
  })

  // Nor through a module it imports: the locks live in bin/lib/host-lock.ts
  // alone, and no module the runner reaches imports it.
  it('reaches the lock module through none of its imports', () => {
    const seen = new Set<string>()
    const queue = [path.join(repoRoot, 'bin/test-e2e.ts')]
    while (queue.length) {
      const file = queue.shift()!
      if (seen.has(file))
        continue
      seen.add(file)
      for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(/^import [^'"]*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
        const target = path.resolve(path.dirname(file), spec!.replace(/\.js$/, '.ts'))
        if (fs.existsSync(target))
          queue.push(target)
      }
    }
    expect([...seen].map(f => path.relative(repoRoot, f))).toContain('bin/lib/e2e-rerun.ts')
    expect([...seen].map(f => path.relative(repoRoot, f))).not.toContain('bin/lib/host-lock.ts')
  })

  it('checks the browsers before it touches the database', () => {
    const check = code.indexOf('checkBrowsers()\n')
    const reset = code.indexOf('await prepareE2eDatabase(')
    expect(check).toBeGreaterThan(-1)
    expect(reset).toBeGreaterThan(check)
  })

  it('points the run at the app\'s E2E database and goes through the judged run', () => {
    expect(code).toMatch(/hostE2eDatabase\(openTestDatabaseServer\(\)\)/)
    expect(code).toMatch(/if \(!ctx\.sandbox\)\n\s+return ctx\n/)
    expect(code).toMatch(/runPlaywrightSuite\(\{/)
    expect(code).toMatch(/PW_DATABASE_URL: own\.url/)
  })

  // A sandbox publishes no port and has no host install: the run borrows its
  // home's and reaches its test database through the relay (e2e-sandbox.ts),
  // never refusing for being a sandbox.
  it('runs in a sandbox on its home\'s install, through the relay to its test database', () => {
    expect(code).toMatch(/borrowHomeDeps\(ctx\.projectDir, home\)/)
    expect(code).toMatch(/withHostBinsOnPath\(process\.env\.PATH, home\)/)
    expect(code).toMatch(/openDbRelay\(ctx, runDocker\)/)
    expect(code).toMatch(/process\.on\('exit', relay\.close\)/)
    expect(code).not.toMatch(/publishes no port/)
  })

  // A branch that moved the lockfile runs on a host install of its own, in
  // the sandbox's mirror, and never stops for it.
  it('runs from the sandbox\'s host mirror when the home\'s install is not the branch\'s', () => {
    expect(code).toMatch(/prepareHostMirror\(ctx\.projectDir, mirror, /)
    expect(code).toMatch(/const mirror = hostMirrorDir\(home, slug\)/)
    expect(code).toMatch(/return \{ runDir: mirror, installDir: mirror \}/)
    expect(code).toMatch(/runPlaywrightSuite\(\{\n\s+runDir,/)
    expect(code).not.toMatch(/in a slot/)
  })
})

// The Playwright config, read as text: it takes its database from the
// checkout's StackContext, never from an app.json or `.env` read of its own.
describe('playwright.config.ts', () => {
  const config = fs.readFileSync(path.join(repoRoot, 'playwright.config.ts'), 'utf8')
  const code = config.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n')

  it('names its E2E database through stackContext', () => {
    expect(code).toMatch(/hostE2eDatabase\(stackContext\(/)
    expect(code).not.toMatch(/readAppFile|environmentEnv|\.env['"]|bin\/lib\/app\.js/)
  })

  // A raw `PW_PORT=<port> pnpm test:e2e` from a shell that exported `.env`:
  // its DATABASE_URL_TEST is the backend suite's database. The fixtures and
  // global setup read that variable, so the config sets it to the database it
  // hands the dev server, or the specs seed one database and read another.
  // The import loads @playwright/test cold, so it gets a longer allowance.
  it('names one database for the dev server, the fixtures and global setup, whatever the shell exported', async () => {
    const saved = { ...process.env }
    const shell = 'postgresql://shell:shell@localhost:1/the_backend_suites'
    try {
      process.env.PW_PORT = '4000'
      delete process.env.PW_DATABASE_URL
      process.env.DATABASE_URL_TEST = shell
      const { webServer } = (await import('../../../playwright.config')).default as { webServer: { env: Record<string, string> } }
      expect(webServer.env.DATABASE_URL).toMatch(/_test_e2e$/)
      expect(process.env.DATABASE_URL_TEST).toBe(webServer.env.DATABASE_URL)
      expect([webServer.env.NUXT_DATABASE_URL, webServer.env.DATABASE_URL_TEST]).toEqual([webServer.env.DATABASE_URL, webServer.env.DATABASE_URL])
    }
    finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in saved))
          delete process.env[key]
      }
      Object.assign(process.env, saved)
    }
  }, 30_000)
})
