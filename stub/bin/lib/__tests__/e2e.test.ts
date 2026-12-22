import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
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
  // The test database server of the main stack, as a process on the host
  // reaches it: localhost on the block's dbTest port (base + 2), as the
  // `<app>_test` user, and the database named after the app.
  it('is the app\'s test database server on its block\'s port, under the app\'s database name', () => {
    expect(hostE2eDatabase({ name: 'brain', portBase: 23400 }, '')).toEqual({
      server: 'postgresql://brain_test:brain_test@localhost:23402/brain_test',
      url: 'postgresql://brain_test:brain_test@localhost:23402/brain_test_e2e',
      name: 'brain_test_e2e',
    })
  })

  it('follows app.json, never a port or a name `.env` still holds', () => {
    const env = 'DATABASE_URL_TEST=postgresql://old:old@localhost:5433/old_test\nPOSTGRES_TEST_DB=old_test\n'
    expect(hostE2eDatabase({ name: 'ledger', portBase: 30100 }, env).url).toBe('postgresql://ledger_test:ledger_test@localhost:30102/ledger_test_e2e')
  })

  it('takes the test password `.env` holds', () => {
    expect(hostE2eDatabase({ name: 'brain', portBase: 23400 }, 'POSTGRES_TEST_PASSWORD=s3cret\n').url).toBe('postgresql://brain_test:s3cret@localhost:23402/brain_test_e2e')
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
    expect(code).not.toMatch(/host-lock|acquireSuiteLock|acquireHostLock|MACHINE_LOCK_FILE|machineLockFor|slotLockFor/)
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
    expect(code).toMatch(/checkoutE2eDatabase\(runDir\)/)
    expect(code).toMatch(/runPlaywrightSuite\(\{/)
    expect(code).toMatch(/PW_DATABASE_URL: own\.url/)
  })
})
