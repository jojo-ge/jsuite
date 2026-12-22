import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checkLineRegister } from '../line-scan-guard.js'
import {
  assertNoServiceClock,
  collectServiceClock,
  findServiceClock,
  isServiceClockScanned,
  SERVICE_CLOCK_REGISTER,
} from '../service-clock-guard.js'
import { listRepoFiles, useFixtureRepo } from './line-scan-fixtures.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('findServiceClock', () => {
  it('finds a bare `new Date()`, however it is spaced', () => {
    const source = [
      `      .set({ readAt: new Date() })`,
      `    const now = new Date ( )`,
      `  const at = new  Date()`,
    ].join('\n')
    expect(findServiceClock(source)).toEqual([
      { line: 1, token: 'new Date()' },
      { line: 2, token: 'new Date ( )' },
      { line: 3, token: 'new  Date()' },
    ])
  })

  it('finds "now" minted through `Date.now()` and a `new Date` with no argument list', () => {
    expect(findServiceClock(`const a = new Date(Date.now())\nconst b = new Date;`)).toEqual([
      { line: 1, token: 'new Date(Date.now())' },
      { line: 2, token: 'new Date' },
    ])
  })

  it('finds one in a comment too, as the acceptance grep does', () => {
    expect(findServiceClock(` * never call \`new Date()\` here`)).toEqual([{ line: 1, token: 'new Date()' }])
  })

  it('leaves dates built from a value, epoch arithmetic and look-alikes alone', () => {
    const source = [
      `const cutoff = new Date(now.getTime() - MAX_AGE_MS)`,
      `const day = new Date(Date.UTC(y, m - 1, d))`,
      `const parsed = new Date(row.createdAt)`,
      `const later = new Date(Date.now() + 1000)`,
      `const waitedMs = Date.now() - latest.createdAt.getTime()`,
      `const t = new DateTimeFormat()`,
      `const s = renewDate()`,
    ].join('\n')
    expect(findServiceClock(source)).toEqual([])
  })
})

describe('isServiceClockScanned', () => {
  it('reads every .ts module under server/services/ and server/utils/', () => {
    expect(isServiceClockScanned('server/services/group-invite.service.ts')).toBe(true)
    expect(isServiceClockScanned('server/utils/devErrorSink.ts')).toBe(true)
    expect(isServiceClockScanned('server/utils/clock.ts')).toBe(true)
  })

  it('leaves specs, routes, tasks, plugins, the transcoder and scripts alone', () => {
    expect(isServiceClockScanned('server/services/group.service.test.ts')).toBe(false)
    expect(isServiceClockScanned('server/routes/api/groups/[id].patch.ts')).toBe(false)
    expect(isServiceClockScanned('server/tasks/transcode-sweep.ts')).toBe(false)
    expect(isServiceClockScanned('server/plugins/error-logger.ts')).toBe(false)
    expect(isServiceClockScanned('server/transcoder/index.ts')).toBe(false)
    expect(isServiceClockScanned('server/scripts/deploy.ts')).toBe(false)
    expect(isServiceClockScanned('test/server/services/group.service.test.ts')).toBe(false)
    expect(isServiceClockScanned('server/services/README.md')).toBe(false)
  })
})

describe('the service-clock register', () => {
  it('names only the clock module, with its reason', () => {
    expect(SERVICE_CLOCK_REGISTER.map(entry => entry.file)).toEqual(['server/utils/clock.ts'])
    for (const entry of SERVICE_CLOCK_REGISTER) {
      expect(entry.reason.length, entry.file).toBeGreaterThan(40)
      expect(isServiceClockScanned(entry.file), entry.file).toBe(true)
    }
  })
})

describe('assertNoServiceClock', () => {
  const repo = useFixtureRepo()

  it('throws on a failing fixture, naming the site by line and where now comes from', () => {
    repo.write('server/services/x.service.ts', `export const X = {\n  async touch(db) { await db.update(t).set({ updatedAt: new Date() }) },\n}`)
    expect(() => assertNoServiceClock(repo.dir(), ['server/services/x.service.ts'], []))
      .toThrow(/minted in server\/services\/ or server\/utils\/[\s\S]*server\/services\/x\.service\.ts:2 — new Date\(\)[\s\S]*now: Date/)
  })

  it('passes a registered file, and fails the entry once its file mints nothing', () => {
    const register = [{ file: 'server/utils/clock.ts', reason: 'the wall clock adapter' }]
    repo.write('server/utils/clock.ts', `export const systemClock = { now: () => new Date() }`)
    expect(() => assertNoServiceClock(repo.dir(), ['server/utils/clock.ts'], register)).not.toThrow()
    repo.write('server/utils/clock.ts', `export const systemClock = { now: () => wall() }`)
    expect(() => assertNoServiceClock(repo.dir(), ['server/utils/clock.ts'], register))
      .toThrow(/register entry[\s\S]*server\/utils\/clock\.ts/)
  })

  it('fails the note service once it mints its own now', () => {
    const file = 'server/services/note.service.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain('updatedAt: now })')
    repo.write(file, real.replace('updatedAt: now })', 'updatedAt: new Date() })'))
    expect(() => assertNoServiceClock(repo.dir(), [file])).toThrow(/note\.service\.ts:\d+ — new Date\(\)/)
  })

  it('passes a service that takes its now', () => {
    repo.write('server/services/x.service.ts', `export const X = {\n  async touch(db, now: Date) { await db.update(t).set({ updatedAt: now }) },\n}`)
    expect(() => assertNoServiceClock(repo.dir(), ['server/services/x.service.ts'], [])).not.toThrow()
  })

  it('finds only the clock module in the real tree, and the clock module still reads the wall clock', () => {
    const files = listRepoFiles(repoRoot, ['server/services', 'server/utils'])
    expect(files).toContain('server/services/note.service.ts')
    expect(checkLineRegister(collectServiceClock(repoRoot, files), SERVICE_CLOCK_REGISTER)).toEqual({ unregistered: [], stale: [] })
  })
})
