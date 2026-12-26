import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checkLineRegister } from '../line-scan-guard.js'
import {
  assertNoRouteInfra,
  collectRouteInfra,
  findRouteInfra,
  isRouteInfraScanned,
  ROUTE_INFRA_REGISTER,
} from '../route-infra-guard.js'
import { listRepoFiles, useFixtureRepo } from './line-scan-fixtures.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('findRouteInfra', () => {
  it('finds the database and the time, built in the route', () => {
    const source = [
      `    return NoteService.create(useDrizzle(), body, requestClock().now())`,
      `    const at = systemClock.now()`,
    ].join('\n')
    expect(findRouteInfra(source)).toEqual([
      { line: 1, token: 'useDrizzle(' },
      { line: 1, token: 'requestClock(' },
      { line: 2, token: 'systemClock.now(' },
    ])
  })

  it('finds a call that takes arguments, or has a space before its parenthesis', () => {
    expect(findRouteInfra(`const db = useDrizzle(url)\nconst clock = requestClock ()\nconst at = systemClock . now ()`)).toEqual([
      { line: 1, token: 'useDrizzle(' },
      { line: 2, token: 'requestClock (' },
      { line: 3, token: 'systemClock . now (' },
    ])
  })

  it('names only the database and the time: config and other builders are no context member here', () => {
    const source = [
      `const config = useRuntimeConfig(event)`,
      `const s3 = useS3()`,
      `const push = usePushSender()`,
    ].join('\n')
    expect(findRouteInfra(source)).toEqual([])
  })

  it('leaves the context members, imports and look-alikes alone', () => {
    const source = [
      `  async ({ params: { id }, body, db, clock }): Promise<UpdateNoteResponse> => {`,
      `    return NoteService.update(db, id, body, clock.now())`,
      `import { useDrizzle } from '../../../database'`,
      `import { requestClock, systemClock } from '../../../utils/clock'`,
      `const pool = myuseDrizzle()`,
      `const clock = fixedClock(at)`,
      `const now = systemClock`,
    ].join('\n')
    expect(findRouteInfra(source)).toEqual([])
  })
})

describe('isRouteInfraScanned', () => {
  it('reads every .ts route module', () => {
    expect(isRouteInfraScanned('server/routes/api/notes/index.post.ts')).toBe(true)
    expect(isRouteInfraScanned('server/routes/api/notes/[id].patch.ts')).toBe(true)
  })

  it('leaves the wrapper, the builders and everything outside the route folder alone', () => {
    expect(isRouteInfraScanned('server/utils/defineApiHandler.ts')).toBe(false)
    expect(isRouteInfraScanned('server/utils/clock.ts')).toBe(false)
    expect(isRouteInfraScanned('server/database/index.ts')).toBe(false)
    expect(isRouteInfraScanned('server/tasks/reminder.ts')).toBe(false)
    expect(isRouteInfraScanned('test/server/routes/notes.test.ts')).toBe(false)
    expect(isRouteInfraScanned('server/routes/README.md')).toBe(false)
  })
})

describe('the route-infra register', () => {
  it('starts empty: every note route takes the database and the time from its context', () => {
    expect(ROUTE_INFRA_REGISTER).toEqual([])
  })
})

describe('assertNoRouteInfra', () => {
  const repo = useFixtureRepo()

  it('throws on a failing fixture, naming the site by line and the context member to take', () => {
    repo.write('server/routes/api/x.post.ts', `export default defineApiHandler(\n  async () => Service.run(useDrizzle()),\n)`)
    expect(() => assertNoRouteInfra(repo.dir(), ['server/routes/api/x.post.ts'], []))
      .toThrow(/infrastructure built in a route[\s\S]*server\/routes\/api\/x\.post\.ts:2 — useDrizzle\([\s\S]*`db` for the database/)
  })

  it('passes a registered route, and fails the entry once its route builds nothing', () => {
    const register = [{ file: 'server/routes/api/dev.get.ts', reason: 'dev only' }]
    repo.write('server/routes/api/dev.get.ts', `const at = systemClock.now()`)
    expect(() => assertNoRouteInfra(repo.dir(), ['server/routes/api/dev.get.ts'], register)).not.toThrow()
    repo.write('server/routes/api/dev.get.ts', `export default defineApiHandler(async () => ({}))`)
    expect(() => assertNoRouteInfra(repo.dir(), ['server/routes/api/dev.get.ts'], register))
      .toThrow(/register entry[\s\S]*server\/routes\/api\/dev\.get\.ts/)
  })

  it('passes a route on the context members', () => {
    repo.write('server/routes/api/x.post.ts', `export default defineApiHandler(async ({ db, clock }) => Service.run(db, clock.now()))`)
    expect(() => assertNoRouteInfra(repo.dir(), ['server/routes/api/x.post.ts'], [])).not.toThrow()
  })

  it('fails the note\'s create route once it builds its own clock', () => {
    const file = 'server/routes/api/notes/index.post.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain('clock.now()')
    repo.write(file, real.replace('clock.now()', 'requestClock().now()'))
    expect(() => assertNoRouteInfra(repo.dir(), [file])).toThrow(/index\.post\.ts:\d+ — requestClock\(/)
  })

  it('reads the note routes the stub ships in the real tree, and finds nothing built in them', () => {
    const files = listRepoFiles(repoRoot, ['server/routes'])
    // By name, not by count: an app's own new note route is one more file read, not a red gate.
    const shipped = ['index.get.ts', 'index.post.ts', '[id].get.ts', '[id].patch.ts', '[id].delete.ts']
      .map(name => `server/routes/api/notes/${name}`)
    expect(files.filter(isRouteInfraScanned)).toEqual(expect.arrayContaining(shipped))
    expect(checkLineRegister(collectRouteInfra(repoRoot, files), ROUTE_INFRA_REGISTER)).toEqual({ unregistered: [], stale: [] })
  })
})
