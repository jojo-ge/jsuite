import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostInstallCommand, WORKSPACE_FILE } from '../host-install.js'

// A dependency that needs no registry: a link to a directory inside the project.
const LOCKFILE = `lockfileVersion: '9.0'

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

describe('hostInstallCommand', () => {
  let main: string
  let nested: string

  // The layout of an app: a main checkout, and a slot nested below it.
  beforeEach(() => {
    main = fs.mkdtempSync(path.join(os.tmpdir(), 'host-install-'))
    nested = path.join(main, '.worktrees', 'nested')
    fs.mkdirSync(path.join(nested, 'local-dep'), { recursive: true })
    fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'main', private: true }))
    fs.writeFileSync(path.join(nested, 'package.json'), JSON.stringify({ name: 'nested', private: true, dependencies: { 'local-dep': 'link:./local-dep' } }))
    fs.writeFileSync(path.join(nested, 'local-dep', 'package.json'), JSON.stringify({ name: 'local-dep', version: '1.0.0' }))
    fs.writeFileSync(path.join(nested, 'pnpm-lock.yaml'), LOCKFILE)
  })

  afterEach(() => {
    fs.rmSync(main, { recursive: true, force: true })
  })

  const pnpm = (args: string[]) => spawnSync('pnpm', args, { cwd: nested, encoding: 'utf8', env: { ...process.env, HUSKY: '0' } })
  const installed = () => fs.existsSync(path.join(nested, 'node_modules', 'local-dep'))

  const TERMINAL = { terminal: true }
  const NO_TERMINAL = { terminal: false }
  const args = (terminal: { terminal: boolean }) => hostInstallCommand(nested, terminal).args

  it('ignores the workspace in a checkout that holds no workspace file', () => {
    expect(args(TERMINAL)).toEqual(['install', '--frozen-lockfile', '--ignore-workspace'])
    expect(args(NO_TERMINAL)).toEqual(['install', '--frozen-lockfile', '--config.confirm-modules-purge=false', '--ignore-workspace'])
  })

  it('keeps the workspace in a checkout that holds its own file, because the flag drops that file\'s settings', () => {
    fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')

    expect(args(TERMINAL)).toEqual(['install', '--frozen-lockfile'])
  })

  it('hands a terminal on and leaves a modules purge to it when there is one', () => {
    fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')

    expect(hostInstallCommand(nested, TERMINAL)).toEqual({ args: ['install', '--frozen-lockfile'], unattended: false })
  })

  it('confirms a modules purge itself, and keeps stdin from pnpm, when there is no terminal', () => {
    fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')

    expect(hostInstallCommand(nested, NO_TERMINAL)).toEqual({ args: ['install', '--frozen-lockfile', '--config.confirm-modules-purge=false'], unattended: true })
  })

  // The caller passes no terminal: whether there is one is read here, off
  // this process's stdin, so `unattended` tells the caller what it did not know.
  it('finds for itself whether there is a terminal, from its own stdin, when it is not told', () => {
    fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')
    const isTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    try {
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
      expect(hostInstallCommand(nested)).toEqual(hostInstallCommand(nested, TERMINAL))
      Object.defineProperty(process.stdin, 'isTTY', { value: undefined, configurable: true })
      expect(hostInstallCommand(nested)).toEqual(hostInstallCommand(nested, NO_TERMINAL))
    }
    finally {
      if (isTTY)
        Object.defineProperty(process.stdin, 'isTTY', isTTY)
      else
        delete (process.stdin as { isTTY?: boolean }).isTTY
    }
  })

  // The three cases below run the real pnpm, so a pnpm bump that changes the
  // walk-up or the flag fails here and not in a slot.
  describe('below a main checkout that holds a workspace file', () => {
    beforeEach(() => {
      fs.writeFileSync(path.join(main, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')
    })

    it('a plain install does nothing in the nested checkout, and exits 0', { timeout: 60_000 }, () => {
      const run = pnpm(['install', '--frozen-lockfile'])

      expect(run.status, run.stderr).toBe(0)
      expect(installed()).toBe(false)
    })

    it('an install with these arguments installs the nested checkout', { timeout: 60_000 }, () => {
      const run = pnpm(args(TERMINAL))

      expect(run.status, run.stderr).toBe(0)
      expect(installed()).toBe(true)
    })

    it('an install with these arguments installs a nested checkout that holds its own file', { timeout: 60_000 }, () => {
      fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')

      const run = pnpm(args(TERMINAL))

      expect(run.status, run.stderr).toBe(0)
      expect(installed()).toBe(true)
    })
  })

  // Fleet runs `slot` with stdin closed. A store change makes pnpm purge
  // `node_modules` first, and it asks before it does: with no terminal, it
  // aborts (ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY) or waits on the
  // question for good, depending on the pnpm. The real pnpm again, on a
  // dependency that goes through the store.
  describe('with stdin closed, after a store change', () => {
    const storeDir = (name: string) => path.join(main, name)

    beforeEach(() => {
      fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')
      fs.writeFileSync(path.join(nested, 'package.json'), JSON.stringify({ name: 'nested', private: true, dependencies: { 'local-dep': 'file:./local-dep' } }))
      fs.rmSync(path.join(nested, 'pnpm-lock.yaml'))
      const first = pnpm(['install', '--store-dir', storeDir('store-a')])
      expect(first.status, first.stderr).toBe(0)
    })

    it('an install with the no-terminal arguments confirms the purge itself and installs from the new store', { timeout: 60_000 }, () => {
      const install = args(NO_TERMINAL)
      const run = spawnSync('pnpm', [...install, '--store-dir', storeDir('store-b')], {
        cwd: nested,
        encoding: 'utf8',
        env: { ...process.env, HUSKY: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
      })

      expect(install).toContain('--config.confirm-modules-purge=false')
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(0)
      expect(fs.readFileSync(path.join(nested, 'node_modules', '.modules.yaml'), 'utf8')).toContain(storeDir('store-b'))
    })
  })
})
