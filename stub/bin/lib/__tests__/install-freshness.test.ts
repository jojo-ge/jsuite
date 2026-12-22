import type { StackContext } from '../docker.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkoutStackContext } from '../docker.js'
import { assertInstallMatchesLockfile, INSTALLED_LOCKFILE, installRefusal, installVerdictMessage, judgeInstall, LOCKFILE, parseProbe, PROBE_SCRIPT, syncCommand } from '../install-freshness.js'
import { symbols } from '../ui.js'

// A dependency that needs no registry: a link to a directory inside the project.
const PACKAGE_JSON = JSON.stringify({ name: 'probe', private: true, dependencies: { 'local-dep': 'link:./local-dep' } })
const LOCKFILE_TEXT = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      local-dep:
        specifier: link:./local-dep
        version: link:local-dep
`

// The main stack of an app named `brain`, checked out at /code/brain.
const MAIN: StackContext = checkoutStackContext('/code/brain', { name: 'brain', portBase: 21000 }, '', {})

describe('the probe, run by node in a checkout', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-freshness-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  const probe = () => {
    const result = spawnSync('node', ['-e', PROBE_SCRIPT], { cwd: dir, encoding: 'utf8' })
    expect(result.status).toBe(0)
    const parsed = parseProbe(result.stdout)
    expect(parsed).not.toBeNull()
    return judgeInstall(parsed!)
  }

  it('matches when the installed copy is byte-identical to the lockfile', () => {
    write(LOCKFILE, LOCKFILE_TEXT)
    write(INSTALLED_LOCKFILE, LOCKFILE_TEXT)

    expect(probe()).toBe('match')
  })

  it('mismatches when the lockfile moved after the install', () => {
    write(LOCKFILE, LOCKFILE_TEXT.replace('autoInstallPeers: true', 'autoInstallPeers: false'))
    write(INSTALLED_LOCKFILE, LOCKFILE_TEXT)

    expect(probe()).toBe('mismatch')
  })

  it('finds no install when node_modules holds no installed copy', () => {
    write(LOCKFILE, LOCKFILE_TEXT)

    expect(probe()).toBe('no-install')
  })

  it('finds no lockfile when the checkout holds none', () => {
    write(INSTALLED_LOCKFILE, LOCKFILE_TEXT)

    expect(probe()).toBe('no-lockfile')
  })

  it('fails, rather than guessing, when a file cannot be read for another reason', () => {
    write(LOCKFILE, LOCKFILE_TEXT)
    fs.mkdirSync(path.join(dir, INSTALLED_LOCKFILE), { recursive: true })

    const result = spawnSync('node', ['-e', PROBE_SCRIPT], { cwd: dir, encoding: 'utf8' })
    expect(result.status).not.toBe(0)
  })

  // The real pnpm, so a pnpm bump that stops writing the copy, or writes it
  // differently, fails here and not as a runner that refuses every run.
  it('matches after a real pnpm install', () => {
    write('package.json', PACKAGE_JSON)
    write('local-dep/package.json', JSON.stringify({ name: 'local-dep', version: '1.0.0' }))
    write('pnpm-workspace.yaml', 'packages: []\n')
    write(LOCKFILE, LOCKFILE_TEXT)

    const install = spawnSync('pnpm', ['install', '--frozen-lockfile'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HUSKY: '0' } })
    expect(install.status, install.stderr).toBe(0)

    expect(probe()).toBe('match')
  })
})

describe('parseProbe', () => {
  it('reads the one JSON line the probe prints', () => {
    expect(parseProbe('{"lockfile":"a","installed":null}\n')).toEqual({ lockfile: 'a', installed: null })
  })

  it('refuses output that is not the probe\'s', () => {
    expect(parseProbe('')).toBeNull()
    expect(parseProbe('null')).toBeNull()
    expect(parseProbe('{"lockfile":1,"installed":"b"}')).toBeNull()
    expect(parseProbe('{"lockfile":"a"}')).toBeNull()
  })
})

describe('installVerdictMessage', () => {
  it('says nothing on a match', () => {
    expect(installVerdictMessage('match', MAIN)).toBeNull()
  })

  it('names the reinstall and the dev-server restart, in the app\'s own compose project, and says the run stopped without a sync', () => {
    const message = installVerdictMessage('mismatch', MAIN)!
    expect(message).toContain('`docker compose -p brain exec app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`')
    expect(message).toContain('`docker compose -p brain restart app`')
    expect(message).toContain('Stopped before the run; nothing was synced.')
  })

  it('names the sync command when nothing is installed', () => {
    expect(installVerdictMessage('no-install', MAIN)).toContain(syncCommand(MAIN))
  })

  it('names the missing lockfile', () => {
    expect(installVerdictMessage('no-lockfile', MAIN)).toContain(`no ${LOCKFILE}`)
  })
  it('names the slot\'s own sync inside a slot', () => {
    const slot = checkoutStackContext('/code/brain/.worktrees/slot-3', { name: 'brain', portBase: 21000 }, '', {})
    expect(syncCommand(slot)).toBe('`./brain slot sync 3`')
    expect(installVerdictMessage('mismatch', slot)).toContain('`./brain slot sync 3`')
    expect(syncCommand(MAIN)).toContain('docker compose -p brain exec app pnpm install')
  })

  it('names wt-sync, run inside the sandbox, in a sandbox: a slot\'s too, whose own sync is the slot\'s', () => {
    for (const dir of ['/code/brain/.worktrees/tick-4', '/code/brain/.worktrees/slot-3/.worktrees/tick-4']) {
      const sandbox = checkoutStackContext(dir, { name: 'brain', portBase: 21000 }, '', {})
      expect(syncCommand(sandbox), dir).toBe('`./brain wt-sync`, from inside the sandbox')
      expect(installVerdictMessage('mismatch', sandbox), dir).toContain('Stopped before the run; nothing was synced. Run `./brain wt-sync`')
    }
  })
})

describe('installRefusal, over a stubbed docker', () => {
  const answer = (status: number | null, stdout: string, stderr = '') => () => ({ status, stdout, stderr })

  it('execs the probe in the stack\'s app container, from its project directory', () => {
    let seen: { args: string[], cwd: string } | null = null
    installRefusal(MAIN, (args, cwd) => {
      seen = { args, cwd }
      return { status: 0, stdout: '{"lockfile":"a","installed":"a"}', stderr: '' }
    })
    expect(seen!.cwd).toBe('/code/brain')
    expect(seen!.args).toEqual(['compose', '-p', 'brain', '-f', '/code/brain/docker-compose.yml', '--project-directory', '/code/brain', 'exec', '-T', 'app', 'node', '-e', PROBE_SCRIPT])
  })

  it('lets the run start when the install matches', () => {
    expect(installRefusal(MAIN, answer(0, '{"lockfile":"a","installed":"a"}'))).toBeNull()
  })

  it('refuses a lagging install and names the sync', () => {
    const refusal = installRefusal(MAIN, answer(0, '{"lockfile":"new","installed":"old"}'))!
    expect(refusal.message).toBe(installVerdictMessage('mismatch', MAIN))
    expect(refusal.message).toContain(syncCommand(MAIN))
    expect(refusal.detail).toBeNull()
  })

  it('refuses a container with nothing installed', () => {
    expect(installRefusal(MAIN, answer(0, '{"lockfile":"a","installed":null}'))!.message).toBe(installVerdictMessage('no-install', MAIN))
  })

  it('refuses, with docker\'s stderr, when the probe cannot run', () => {
    const refusal = installRefusal(MAIN, answer(1, '', 'service "app" is not running\n'))!
    expect(refusal.message).toContain('docker exited 1')
    expect(refusal.detail).toBe('service "app" is not running')
  })

  it('refuses output that is not the probe\'s, even on exit 0', () => {
    const refusal = installRefusal(MAIN, answer(0, 'warning: something\n'))!
    expect(refusal.message).toContain('Could not read the app container\'s install')
    expect(refusal.detail).toBeNull()
  })
})

/**
 * Every runner prints a stale install's refusal through this one function, so
 * a change to it reaches all of them.
 */
describe('assertInstallMatchesLockfile, over a stubbed docker', () => {
  const answer = (status: number | null, stdout: string, stderr = '') => () => ({ status, stdout, stderr })
  // eslint-disable-next-line no-control-regex
  const plain = (s: string) => s.replace(/\x1B\[[0-9;]*m/g, '').trim()
  let printed: string[]
  let exits: number[]

  beforeEach(() => {
    printed = []
    exits = []
    vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      printed.push(plain(String(msg)))
    })
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exits.push(code ?? 0)
      throw new Error('process.exit')
    }) as typeof process.exit)
  })
  afterEach(() => vi.restoreAllMocks())

  it('passes a matching install with one success line', () => {
    assertInstallMatchesLockfile({ ctx: MAIN, run: answer(0, '{"lockfile":"a","installed":"a"}') })
    expect(exits).toEqual([])
    expect(printed).toEqual([`${symbols.tick} The app container's install matches ${LOCKFILE}.`])
  })

  it('exits 2 with the refusal message on a lagging install', () => {
    expect(() => assertInstallMatchesLockfile({ ctx: MAIN, run: answer(0, '{"lockfile":"new","installed":"old"}') })).toThrow('process.exit')
    expect(exits).toEqual([2])
    expect(printed).toHaveLength(1)
    expect(printed[0]).toContain(installVerdictMessage('mismatch', MAIN)!)
  })

  it('prints docker\'s stderr under the message when the probe cannot run', () => {
    expect(() => assertInstallMatchesLockfile({ ctx: MAIN, run: answer(1, '', 'service "app" is not running\n') })).toThrow('process.exit')
    expect(exits).toEqual([2])
    expect(printed[0]).toContain('docker exited 1')
    expect(printed.slice(1)).toEqual(['service "app" is not running'])
  })

  it('prints a call site\'s trailer last, after the shared refusal', () => {
    expect(() => assertInstallMatchesLockfile({ ctx: MAIN, trailer: 'No suite ran.', run: answer(1, '', 'boom') })).toThrow('process.exit')
    expect(exits).toEqual([2])
    expect(printed.slice(1)).toEqual(['boom', 'No suite ran.'])
  })

  it('prints no trailer on a match', () => {
    assertInstallMatchesLockfile({ ctx: MAIN, trailer: 'No suite ran.', run: answer(0, '{"lockfile":"a","installed":"a"}') })
    expect(printed).not.toContain('No suite ran.')
  })
})
