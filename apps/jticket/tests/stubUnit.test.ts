import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { INSTALLED_LOCKFILE, installMatchesLockfile, LOCKFILE } from '../../../bin/lib/stub.mjs'

// `jsuite stub unit` (TICK-1866, bin/stub.mjs), run in a scratch checkout: the
// real bin/, a stub/ holding only a lockfile, and a fake `pnpm` first on PATH
// whose install writes what pnpm's does — the lockfile's copy, and here a fake
// vitest. Both log the folder they ran in and their arguments.

const ROOT = join(__dirname, '..', '..', '..')
const RUN = 'vitest run --config vitest.unit.config.ts'
const INSTALL = 'pnpm install --frozen-lockfile --config.confirm-modules-purge=false'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stub-unit-'))
  cpSync(join(ROOT, 'bin'), join(dir, 'bin'), { recursive: true })
  mkdirSync(join(dir, 'stub'))
  mkdirSync(join(dir, 'fakes'))
  writeFileSync(join(dir, 'stub', 'pnpm-lock.yaml'), 'lockfile 1\n')
  fake(join(dir, 'fakes', 'vitest'), 'vitest', 'exit "${VITEST_EXITS:-0}"')
  fake(join(dir, 'fakes', 'pnpm'), 'pnpm', [
    '[ -z "$PNPM_EXITS" ] || exit "$PNPM_EXITS"',
    'mkdir -p node_modules/.pnpm node_modules/.bin',
    'cp pnpm-lock.yaml node_modules/.pnpm/lock.yaml',
    'cp ../fakes/vitest node_modules/.bin/vitest',
  ].join('\n'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function fake(file: string, name: string, then: string) {
  writeFileSync(file, `#!/bin/sh\necho "\${PWD##*/}: ${name} $*" >> '${join(dir, 'log')}'\n${then}\n`)
  chmodSync(file, 0o755)
}

function unit(args: string[], env: Record<string, string> = {}) {
  const res = spawnSync('node', [join(dir, 'bin', 'stub.mjs'), 'unit', ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env, PATH: `${join(dir, 'fakes')}${delimiter}${process.env.PATH}` },
  })
  const log = join(dir, 'log')
  const ran = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  rmSync(log, { force: true })
  return { status: res.status, stderr: res.stderr.trim(), ran }
}

describe('installMatchesLockfile', () => {
  const stub = () => join(dir, 'stub')
  function installed(lockfile: string) {
    mkdirSync(dirname(join(stub(), INSTALLED_LOCKFILE)), { recursive: true })
    writeFileSync(join(stub(), INSTALLED_LOCKFILE), lockfile)
  }

  it('is true only while pnpm’s copy holds the lockfile’s own bytes', () => {
    expect(installMatchesLockfile(stub())).toBe(false)
    installed('lockfile 1\n')
    expect(installMatchesLockfile(stub())).toBe(true)
    installed('lockfile 1')
    expect(installMatchesLockfile(stub())).toBe(false)
  })

  it('throws for a folder with no lockfile, installed or not', () => {
    rmSync(join(stub(), LOCKFILE))
    expect(() => installMatchesLockfile(stub())).toThrow('ENOENT')
    installed('lockfile 1\n')
    expect(() => installMatchesLockfile(stub())).toThrow('ENOENT')
  })
})

describe('`jsuite stub unit`', () => {
  it('runs the named specs in stub/ on the unit config, a path from the repo’s root or from stub/ alike, the rest handed to vitest', () => {
    const { status, ran } = unit(['stub/test/unit/a.test.ts', './stub/bin/lib/__tests__/b.test.ts', 'test/unit/c.test.ts', '-t', 'stub/one'])
    expect(status).toBe(0)
    expect(ran.at(-1)).toBe(`stub: ${RUN} test/unit/a.test.ts bin/lib/__tests__/b.test.ts test/unit/c.test.ts -t stub/one`)
  })

  it('installs from the lockfile first when nothing is installed or the lockfile moved, and not otherwise', () => {
    const both = [`stub: ${INSTALL}`, `stub: ${RUN} a.test.ts`]
    expect(unit(['a.test.ts']).ran).toEqual(both)
    expect(unit(['a.test.ts']).ran).toEqual([both[1]])
    writeFileSync(join(dir, 'stub', 'pnpm-lock.yaml'), 'lockfile 2\n')
    expect(unit(['a.test.ts']).ran).toEqual(both)
  })

  it('exits with vitest’s status', () => {
    expect(unit(['a.test.ts'], { VITEST_EXITS: '3' }).status).toBe(3)
  })

  it('stops in one line when the install fails, and runs no spec', () => {
    const { status, stderr, ran } = unit(['a.test.ts'], { PNPM_EXITS: '7' })
    expect(status).toBe(1)
    expect(stderr).toBe('jsuite stub: the stub\'s install failed: pnpm exited 7.')
    expect(ran).toEqual([`stub: ${INSTALL}`])
  })

  it.each([[[]], [['-t', 'one']]])('refuses arguments that name no spec first, and runs nothing: %j', (args) => {
    const { status, stderr, ran } = unit(args)
    expect(status).toBe(1)
    expect(stderr).toMatch(/^jsuite stub: name the unit specs to run, first: jsuite stub unit <spec…>/)
    expect(ran).toEqual([])
  })
})
