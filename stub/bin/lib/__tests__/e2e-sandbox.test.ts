import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkoutStackContext } from '../docker.js'
import { hostE2eDatabase } from '../e2e.js'
import { spawnSync } from 'node:child_process'
import { borrowHomeDeps, DB_RELAY_SERVICE, dbRelayOverride, hostBinDir, MIRROR_INSTALLED, mirrorNeedsInstall, openDbRelay, parseMappedPort, prepareHostMirror, relayedDatabaseUrl, withHostBinsOnPath } from '../e2e-sandbox.js'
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

describe('withHostBinsOnPath', () => {
  it('puts the home\'s binaries first, once', () => {
    const bin = hostBinDir('/code/brain')
    expect(withHostBinsOnPath(['/usr/bin', bin, '/bin'].join(path.delimiter), '/code/brain'))
      .toBe([bin, '/usr/bin', '/bin'].join(path.delimiter))
    expect(withHostBinsOnPath(undefined, '/code/brain')).toBe(bin)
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
      fs.mkdirSync(hostBinDir(home), { recursive: true })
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

  // pnpm writes its copy of the lockfile after every package is linked and built, and before the postinstall
  // `nuxt prepare`: the home's `node_modules` is whole, and its `.nuxt/` is not what a borrowing run reads.
  it('borrows a home whose install was cut short in its postinstall: the run takes its node_modules alone, and asks for no record the mirror keeps', () => {
    const { home, sandboxDir } = homeAndSandbox()
    expect(fs.existsSync(path.join(home, '.nuxt'))).toBe(false)
    expect(fs.existsSync(path.join(home, MIRROR_INSTALLED))).toBe(false)
    expect(borrowHomeDeps(sandboxDir, home)).toEqual({ ok: true })
    // The same directory as a mirror, which a run starts from, is not whole.
    expect(mirrorNeedsInstall(home)).toBe(true)
  })

  it('refuses a home with no host install', () => {
    const { home, sandboxDir } = homeAndSandbox({ bins: false })
    expect(borrowHomeDeps(sandboxDir, home)).toEqual({ ok: false, why: expect.stringMatching(/has no host install/) })
  })

  it('refuses a branch that moved the lockfile, which the home\'s tree is not', () => {
    const { home, sandboxDir } = homeAndSandbox({ mine: `${LOCK}# moved\n` })
    const borrow = borrowHomeDeps(sandboxDir, home)
    expect(borrow).toEqual({ ok: false, why: expect.stringMatching(/is not its home's/) })
    // The run goes on, on the host mirror: the reason prescribes no slot.
    expect(borrow).not.toEqual({ ok: false, why: expect.stringMatching(/in a slot/) })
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

describe('mirrorNeedsInstall', () => {
  const LOCK = 'lockfileVersion: \'9.0\'\n'

  function mirror({ bins = true, installed = LOCK as string | null, finished = LOCK as string | null } = {}) {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, LOCKFILE), LOCK)
    if (bins)
      fs.mkdirSync(hostBinDir(dir), { recursive: true })
    if (installed !== null) {
      fs.mkdirSync(path.dirname(path.join(dir, INSTALLED_LOCKFILE)), { recursive: true })
      fs.writeFileSync(path.join(dir, INSTALLED_LOCKFILE), installed)
    }
    if (finished !== null)
      fs.writeFileSync(path.join(dir, MIRROR_INSTALLED), finished)
    return dir
  }

  it('is false once the mirror\'s install is its lockfile\'s, and finished', () => {
    expect(mirrorNeedsInstall(mirror())).toBe(false)
  })

  // pnpm writes its copy of the lockfile before the postinstall `nuxt prepare` runs.
  it('is true for an install cut short, which pnpm\'s own copy alone would take for a whole one', () => {
    expect(mirrorNeedsInstall(mirror({ finished: null }))).toBe(true)
    expect(mirrorNeedsInstall(mirror({ finished: `${LOCK}# older\n` }))).toBe(true)
  })

  it('is true with no install, no record of one, or an older one', () => {
    expect(mirrorNeedsInstall(mirror({ bins: false }))).toBe(true)
    expect(mirrorNeedsInstall(mirror({ installed: null }))).toBe(true)
    expect(mirrorNeedsInstall(mirror({ installed: `${LOCK}# older\n` }))).toBe(true)
  })
})

describe('prepareHostMirror', () => {
  const LOCK = 'lockfileVersion: \'9.0\'\n# the branch moved it\n'

  /** A sandbox: a git checkout with a lockfile, an untracked file, an ignored `.env` and the container's `node_modules`. */
  function sandboxCheckout(): string {
    const dir = tempDir()
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], { cwd: dir })
    git('init', '-q')
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n.env\n')
    fs.writeFileSync(path.join(dir, LOCKFILE), LOCK)
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages: []\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'init')
    fs.writeFileSync(path.join(dir, 'untracked.ts'), 'new')
    fs.writeFileSync(path.join(dir, '.env'), 'SOME_KEY=kept\n')
    fs.mkdirSync(path.join(dir, 'node_modules', 'linux-only'), { recursive: true })
    return dir
  }

  /** An install that records its call and writes what pnpm would: the bins and its copy of the lockfile. */
  function fakeInstall(status = 0) {
    const calls: { dir: string, args: string[], env: NodeJS.ProcessEnv }[] = []
    const install = (dir: string, args: string[], env: NodeJS.ProcessEnv) => {
      calls.push({ dir, args, env })
      if (status === 0) {
        fs.mkdirSync(hostBinDir(dir), { recursive: true })
        fs.mkdirSync(path.dirname(path.join(dir, INSTALLED_LOCKFILE)), { recursive: true })
        fs.copyFileSync(path.join(dir, LOCKFILE), path.join(dir, INSTALLED_LOCKFILE))
      }
      return status
    }
    return { calls, install }
  }

  it('copies the working tree and its .env into the mirror, and installs the branch\'s own lockfile there', () => {
    const sandboxDir = sandboxCheckout()
    const mirror = path.join(tempDir(), '.host', 'tick-7')
    const { calls, install } = fakeInstall()
    expect(prepareHostMirror(sandboxDir, mirror, install, {})).toEqual({ copied: 5, removed: 0, installed: true })
    expect(fs.readFileSync(path.join(mirror, LOCKFILE), 'utf8')).toBe(LOCK)
    expect(fs.readFileSync(path.join(mirror, '.env'), 'utf8')).toBe('SOME_KEY=kept\n')
    expect(fs.existsSync(path.join(mirror, 'untracked.ts'))).toBe(true)
    // The container's install stays in the sandbox.
    expect(fs.existsSync(path.join(mirror, 'node_modules', 'linux-only'))).toBe(false)
    // Unattended, frozen, in the mirror; husky's `prepare` finds no `.git` there.
    expect(calls).toEqual([{ dir: mirror, args: ['install', '--frozen-lockfile', '--config.confirm-modules-purge=false'], env: { HUSKY: '0' } }])
    expect(fs.readFileSync(path.join(mirror, MIRROR_INSTALLED), 'utf8')).toBe(LOCK)
  })

  it('reuses the mirror\'s install while the lockfile holds, and installs again once it moves', () => {
    const sandboxDir = sandboxCheckout()
    const mirror = path.join(tempDir(), 'tick-7')
    const { calls, install } = fakeInstall()
    prepareHostMirror(sandboxDir, mirror, install, {})
    expect(prepareHostMirror(sandboxDir, mirror, install, {})).toEqual({ copied: 0, removed: 0, installed: false })
    fs.writeFileSync(path.join(sandboxDir, LOCKFILE), `${LOCK}# moved again\n`)
    expect(prepareHostMirror(sandboxDir, mirror, install, {})).toMatchObject({ copied: 1, installed: true })
    expect(calls).toHaveLength(2)
  })

  it('says why when the install fails', () => {
    const sandboxDir = sandboxCheckout()
    const mirror = path.join(tempDir(), 'tick-7')
    expect(prepareHostMirror(sandboxDir, mirror, fakeInstall(1).install, {})).toEqual({ problem: expect.stringMatching(/`pnpm install --frozen-lockfile.*` exited 1 in .*tick-7/) })
    // Nothing records it as installed, so the next run installs again.
    expect(fs.existsSync(path.join(mirror, MIRROR_INSTALLED))).toBe(false)
    expect(mirrorNeedsInstall(mirror)).toBe(true)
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
