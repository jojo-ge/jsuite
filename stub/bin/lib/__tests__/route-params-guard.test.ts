import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertNoRouteParamReads,
  collectRouteParamReads,
  findRouteParamReads,
} from '../route-params-guard.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('findRouteParamReads', () => {
  it('finds a read by hand, on its line', () => {
    expect(findRouteParamReads(`const a = 1\nconst id = getRouterParam(event, 'id')!\n`))
      .toEqual([{ line: 2, token: 'getRouterParam' }])
  })

  it('finds the plural, an import and an alias: each reads a param around the option', () => {
    expect(findRouteParamReads(`const all = getRouterParams(event)`))
      .toEqual([{ line: 1, token: 'getRouterParams' }])
    expect(findRouteParamReads(`import { getRouterParam as read } from 'h3'`))
      .toEqual([{ line: 1, token: 'getRouterParam' }])
  })

  it('finds the context the helpers read from', () => {
    expect(findRouteParamReads(`const id = event.context.params?.id`))
      .toEqual([{ line: 1, token: 'context.params' }])
  })

  it('passes a route that takes its params from the option', () => {
    expect(findRouteParamReads(`defineApiHandler(async ({ params: { id } }) => id, { params: idParamsSchema })`))
      .toEqual([])
  })

  it('does not mistake a longer name for the helper', () => {
    expect(findRouteParamReads(`const x = myGetRouterParam(event); const y = getRouterParamish()`)).toEqual([])
  })
})

describe('assertNoRouteParamReads', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-params-guard-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), body)
  }

  const HAND_READ = `export default defineApiHandler(async ({ event }) => getRouterParam(event, 'id')!)`

  it('reads only tracked files under server/routes/, and skips one that is not on disk', () => {
    write('server/routes/api/x/[id].get.ts', HAND_READ)
    write('server/utils/helper.ts', HAND_READ)
    expect(collectRouteParamReads(dir, [
      'server/routes/api/x/[id].get.ts',
      'server/routes/api/x/gone.get.ts',
      'server/utils/helper.ts',
    ])).toEqual([{ file: 'server/routes/api/x/[id].get.ts', line: 1, token: 'getRouterParam' }])
  })

  it('throws on a fixture that reads a param by hand, naming the site and the option to use', () => {
    write('server/routes/api/x/[id].get.ts', HAND_READ)
    expect(() => assertNoRouteParamReads(dir, ['server/routes/api/x/[id].get.ts']))
      .toThrow(/server\/routes\/api\/x\/\[id\]\.get\.ts:1 — getRouterParam[\s\S]*params/)
  })

  it('passes a tree that reads none', () => {
    write('server/routes/api/x/[id].get.ts', `export default defineApiHandler(async ({ params }) => params, { params: idParamsSchema })`)
    expect(() => assertNoRouteParamReads(dir, ['server/routes/api/x/[id].get.ts'])).not.toThrow()
  })

  it('finds no hand read in the real routes', () => {
    // No git in the container: the tracked list is every file under the routes.
    const files = fs.readdirSync(path.join(repoRoot, 'server/routes'), { recursive: true })
      .map(rel => `server/routes/${String(rel).split(path.sep).join('/')}`)
      .filter(rel => rel.endsWith('.ts'))
    expect(files).toContain('server/routes/api/notes/[id].get.ts')
    expect(collectRouteParamReads(repoRoot, files)).toEqual([])
  })

  it('fails the note\'s read route once it reads its id by hand', () => {
    const file = 'server/routes/api/notes/[id].get.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain('params: { id }')
    write(file, real.replace('params: { id }', 'event').replace('(db, id)', '(db, getRouterParam(event, \'id\')!)'))
    expect(() => assertNoRouteParamReads(dir, [file])).toThrow(/\[id\]\.get\.ts:\d+ — getRouterParam/)
  })
})
