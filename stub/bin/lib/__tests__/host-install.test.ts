import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostInstallArgs, WORKSPACE_FILE } from '../host-install.js'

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

describe('hostInstallArgs', () => {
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

  it('ignores the workspace in a checkout that holds no workspace file', () => {
    expect(hostInstallArgs(nested)).toEqual(['install', '--frozen-lockfile', '--ignore-workspace'])
  })

  it('keeps the workspace in a checkout that holds its own file, because the flag drops that file\'s settings', () => {
    fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')

    expect(hostInstallArgs(nested)).toEqual(['install', '--frozen-lockfile'])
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
      const run = pnpm(hostInstallArgs(nested))

      expect(run.status, run.stderr).toBe(0)
      expect(installed()).toBe(true)
    })

    it('an install with these arguments installs a nested checkout that holds its own file', { timeout: 60_000 }, () => {
      fs.writeFileSync(path.join(nested, WORKSPACE_FILE), 'minimumReleaseAge: 4320\n')

      const run = pnpm(hostInstallArgs(nested))

      expect(run.status, run.stderr).toBe(0)
      expect(installed()).toBe(true)
    })
  })
})
