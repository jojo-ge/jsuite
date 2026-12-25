import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkoutStackContext } from '../docker.js'
import { hostE2eDatabase } from '../e2e.js'
import { borrowHomeDeps, DB_RELAY_SERVICE, dbRelayOverride, homeBinDir, openDbRelay, parseMappedPort, relayedDatabaseUrl, withHomeBinsOnPath } from '../e2e-sandbox.js'
import { INSTALLED_LOCKFILE, LOCKFILE } from '../install-freshness.js'

const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-sandbox-')))
  scratch.push(dir)
  return dir
}

// A sandbox of the app `brain`, cut in the main checkout `/code/brain`.
const sandbox = checkoutStackContext('/code/brain/.worktrees/tick-7', { name: 'brain', portBase: 23400 }, '', {})

describe('a sandbox\'s stack, before the relay', () => {
  // What the fix is for: the sandbox's test database is reached only inside
  // its compose network, so the host E2E run cannot use the URL as it is.
  it('names its test database at db-test:5432, which no host process reaches', () => {
    expect(sandbox.sandbox).toEqual({ slug: 'tick-7', home: '/code/brain' })
    expect(new URL(sandbox.testDatabaseUrl).host).toBe('db-test:5432')
  })
})

describe('dbRelayOverride', () => {
  const override = dbRelayOverride('brain-wt-tick-7')

  it('adds the relay alone, and leaves db-test as the tracked compose file has it', () => {
    const services = override.split('\n').filter(line => /^ {2}\S/.test(line))
    expect(services).toEqual([`  ${DB_RELAY_SERVICE}:`])
  })

  it('runs from the image the sandbox\'s app service built, never pulling one', () => {
    expect(override).toContain('    image: brain-wt-tick-7-app\n')
    expect(override).toContain('    pull_policy: never\n')
  })

  // Its `node` is PID 1 and ignores SIGTERM: a stop must not wait docker's 10s.
  it('stops at once, holding no state', () => {
    expect(override).toContain('    stop_signal: SIGKILL\n')
  })

  it('publishes on loopback only, on a port the host picks', () => {
    expect(override).toContain('      - "127.0.0.1::5432"\n')
  })

  it('waits for db-test to be healthy, and is healthy once its port answers', () => {
    expect(override).toMatch(/depends_on:\n {6}db-test:\n {8}condition: service_healthy/)
    expect(override).toMatch(/healthcheck:\n {6}test: \["CMD","node","-e",/)
  })

  // Compose interpolates `$` in a compose file.
  it('carries no `$` for compose to interpolate', () => {
    expect(override).not.toContain('$')
  })
})

describe('parseMappedPort', () => {
  it('reads the host port of a mapping', () => {
    expect(parseMappedPort('127.0.0.1:32768\n')).toBe(32768)
  })

  it('takes the last line when docker prints more than one', () => {
    expect(parseMappedPort('0.0.0.0:32768\n[::]:32769\n')).toBe(32769)
  })

  it('is null for a service that publishes nothing, which docker answers with exit 0', () => {
    expect(parseMappedPort(':0\n')).toBeNull()
    expect(parseMappedPort('')).toBeNull()
  })
})

describe('relayedDatabaseUrl', () => {
  it('swaps db-test:5432 for the relay on 127.0.0.1, keeping the user, password and database', () => {
    expect(relayedDatabaseUrl('postgresql://brain_test:s3cret@db-test:5432/brain_test', 32768))
      .toBe('postgresql://brain_test:s3cret@127.0.0.1:32768/brain_test')
  })
})

describe('withHomeBinsOnPath', () => {
  it('puts the home\'s binaries first, once', () => {
    const bin = homeBinDir('/code/brain')
    expect(withHomeBinsOnPath(['/usr/bin', bin, '/bin'].join(path.delimiter), '/code/brain'))
      .toBe([bin, '/usr/bin', '/bin'].join(path.delimiter))
    expect(withHomeBinsOnPath(undefined, '/code/brain')).toBe(bin)
  })
})

describe('borrowHomeDeps', () => {
  const LOCK = 'lockfileVersion: \'9.0\'\n'

  function homeAndSandbox({ bins = true, installed = LOCK as string | null, mine = LOCK } = {}) {
    const home = tempDir()
    const sandboxDir = path.join(home, '.worktrees', 'tick-7')
    fs.mkdirSync(sandboxDir, { recursive: true })
    fs.writeFileSync(path.join(home, LOCKFILE), LOCK)
    fs.writeFileSync(path.join(sandboxDir, LOCKFILE), mine)
    if (bins)
      fs.mkdirSync(homeBinDir(home), { recursive: true })
    if (installed !== null) {
      fs.mkdirSync(path.dirname(path.join(home, INSTALLED_LOCKFILE)), { recursive: true })
      fs.writeFileSync(path.join(home, INSTALLED_LOCKFILE), installed)
    }
    return { home, sandboxDir }
  }

  it('borrows the home\'s install when it is the one the sandbox\'s lockfile describes', () => {
    const { home, sandboxDir } = homeAndSandbox()
    expect(borrowHomeDeps(sandboxDir, home)).toEqual({ ok: true })
  })

  it('refuses a home with no host install', () => {
    const { home, sandboxDir } = homeAndSandbox({ bins: false })
    expect(borrowHomeDeps(sandboxDir, home)).toEqual({ ok: false, why: expect.stringMatching(/has no host install/) })
  })

  it('refuses a branch that moved the lockfile, which the home\'s tree is not', () => {
    const { home, sandboxDir } = homeAndSandbox({ mine: `${LOCK}# moved\n` })
    expect(borrowHomeDeps(sandboxDir, home)).toEqual({ ok: false, why: expect.stringMatching(/is not its home's.*run E2E in a slot/) })
  })

  it('refuses a home install that is not its own lockfile\'s', () => {
    const { home, sandboxDir } = homeAndSandbox({ installed: `${LOCK}# older\n` })
    expect(borrowHomeDeps(sandboxDir, home)).toEqual({ ok: false, why: expect.stringMatching(/is not the one its pnpm-lock.yaml describes/) })
  })

  it('refuses a home install that cannot show which lockfile it came from', () => {
    const { home, sandboxDir } = homeAndSandbox({ installed: null })
    expect(borrowHomeDeps(sandboxDir, home)).toEqual({ ok: false, why: expect.stringMatching(/cannot be shown to match/) })
  })
})

describe('openDbRelay', () => {
  interface Answer { status?: number, stdout?: string, stderr?: string }

  /** A docker that logs each call, with the override it was handed read at the time, and answers by subcommand. */
  function fakeDocker(answers: Record<string, Answer> = {}) {
    const calls: { args: string[], cwd: string, env: NodeJS.ProcessEnv | undefined, override: string | null }[] = []
    const docker = (args: string[], cwd: string, env?: NodeJS.ProcessEnv) => {
      const file = args[args.lastIndexOf('-f') + 1]!
      calls.push({ args: [...args], cwd, env, override: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null })
      const sub = ['up', 'port', 'rm'].find(s => args.includes(s))!
      const answer = { status: 0, stdout: sub === 'port' ? '127.0.0.1:32768\n' : '', stderr: '', ...answers[sub] }
      return { status: answer.status, stdout: answer.stdout, stderr: answer.stderr }
    }
    return { calls, docker }
  }

  const tail = (args: string[]) => args.slice(args.lastIndexOf('-f') + 2)

  it('starts the relay on the sandbox\'s project, and hands the E2E run its host URL', () => {
    const { calls, docker } = fakeDocker()
    const relay = openDbRelay(sandbox, docker, tempDir())
    if ('problem' in relay)
      throw new Error(relay.problem)

    expect(calls.map(c => tail(c.args))).toEqual([
      ['up', '--detach', '--wait', DB_RELAY_SERVICE],
      ['port', DB_RELAY_SERVICE, '5432'],
    ])
    // On the sandbox's own project and compose file, with the relay's override after them.
    expect(calls[0]!.args.slice(0, sandbox.compose.length)).toEqual(sandbox.compose)
    expect(calls[0]!.override).toBe(dbRelayOverride(sandbox.projectName))
    // From the sandbox, with the stack's environment, as `wt-create` started it:
    // compose then reads db-test as unchanged and never recreates it.
    expect(calls.every(c => c.cwd === sandbox.projectDir && c.env === sandbox.env)).toBe(true)

    expect(relay.testDatabaseUrl).toBe('postgresql://brain_test:brain_test@127.0.0.1:32768/brain_test')
    // The E2E run's own database, beside the backend suite's, in the server the relay reaches.
    expect(hostE2eDatabase(relay).url).toBe('postgresql://brain_test:brain_test@127.0.0.1:32768/brain_test_e2e')
  })

  it('takes the relay and its override down on close, once', () => {
    const { calls, docker } = fakeDocker()
    const relay = openDbRelay(sandbox, docker, tempDir())
    if ('problem' in relay)
      throw new Error(relay.problem)
    const override = calls[0]!.args[calls[0]!.args.lastIndexOf('-f') + 1]!

    relay.close()
    relay.close()
    expect(calls.slice(2).map(c => tail(c.args))).toEqual([['rm', '--stop', '--force', DB_RELAY_SERVICE]])
    expect(fs.existsSync(override)).toBe(false)
  })

  it('takes down what it started when the relay does not come up, and says why', () => {
    const { calls, docker } = fakeDocker({ up: { status: 1, stderr: 'No such image: brain-wt-tick-7-app' } })
    expect(openDbRelay(sandbox, docker, tempDir())).toEqual({ problem: expect.stringMatching(/could not start e2e-db-relay.*No such image/) })
    expect(calls.map(c => tail(c.args)[0])).toEqual(['up', 'rm'])
  })

  it('takes the relay down when docker names no host port for it', () => {
    const { calls, docker } = fakeDocker({ port: { stdout: ':0\n' } })
    expect(openDbRelay(sandbox, docker, tempDir())).toEqual({ problem: expect.stringMatching(/names no host port/) })
    expect(calls.map(c => tail(c.args)[0])).toEqual(['up', 'port', 'rm'])
  })
})
