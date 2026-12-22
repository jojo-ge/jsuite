import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  API_URL_PARAM_REGISTER,
  assertApiUrlParamsEncoded,
  collectRawApiParams,
  findRawApiParams,
  isApiUrlParamScanned,
  isOneApiParamCall,
} from '../api-url-param-guard.js'
import { listRepoFiles, useFixtureRepo } from './line-scan-fixtures.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

/** A template literal for a fixture source, built so this spec's own text holds none. */
const lit = (body: string) => `\`${body}\``

describe('isOneApiParamCall', () => {
  it.each([
    'apiParam(id)',
    ' apiParam(toValue(seasonId)) ',
    'apiParam(toValue(token) ?? \'\')',
    'apiParam(input.proofId)',
  ])('accepts %s', (expression) => {
    expect(isOneApiParamCall(expression)).toBe(true)
  })

  it.each([
    'id',
    'toValue(seasonId)',
    'encodeURIComponent(id)',
    'apiParam(a) + b',
    'apiParam(a)(b)',
    'apiParam(a',
    'apiParamX(a)',
    'x.apiParam(a)',
  ])('refuses %s', (expression) => {
    expect(isOneApiParamCall(expression)).toBe(false)
  })
})

describe('findRawApiParams', () => {
  it('finds each raw interpolation in an /api/ literal, by line, as its expression', () => {
    const source = [
      `url: () => ${lit('/api/seasons/${toValue(seasonId)}/checklist?date=${toValue(date)}')},`,
      `$fetch(${lit('/api/groups/${groupId}/members/${apiParam(userId)}')}, { method: 'DELETE' })`,
    ].join('\n')
    expect(findRawApiParams(source)).toEqual([
      { line: 1, token: '${toValue(seasonId)}' },
      { line: 1, token: '${toValue(date)}' },
      { line: 2, token: '${groupId}' },
    ])
  })

  it('refuses encodeURIComponent and a call with something after it', () => {
    const source = `${lit('/api/group-invites/${encodeURIComponent(token)}')} ${lit('/api/x/${apiParam(a) + b}')}`
    expect(findRawApiParams(source)).toEqual([
      { line: 1, token: '${encodeURIComponent(token)}' },
      { line: 1, token: '${apiParam(a) + b}' },
    ])
  })

  it('reads an expression with braces of its own whole', () => {
    expect(findRawApiParams(lit('/api/x/${pick({ id })}'))).toEqual([{ line: 1, token: '${pick({ id })}' }])
  })

  it('passes encoded interpolations, plain literals and non-API literals', () => {
    const source = [
      `url: () => ${lit('/api/seasons/${apiParam(toValue(seasonId))}/recap?scope=${apiParam(toValue(scope))}')},`,
      `const SESSION_URL = '/api/auth/get-session'`,
      `$fetch(${lit('/api/me')})`,
      `navigateTo(${lit('/groups/${id}')})`,
      `const label = ${lit('${count} proofs')}`,
    ].join('\n')
    expect(findRawApiParams(source)).toEqual([])
  })

  it('reads a second literal on the line after an escaped backtick in the first', () => {
    const source = `${lit('a \\` b')} ${lit('/api/x/${id}')}`
    expect(findRawApiParams(source)).toEqual([{ line: 1, token: '${id}' }])
  })
})

describe('isApiUrlParamScanned', () => {
  it('reads .ts and .vue under app/ and layers/', () => {
    expect(isApiUrlParamScanned('app/composables/groups/useFetchGroupDetail.ts')).toBe(true)
    expect(isApiUrlParamScanned('app/pages/groups/[id].vue')).toBe(true)
    expect(isApiUrlParamScanned('layers/ui/app/components/App/X/UIAppX.vue')).toBe(true)
  })

  it('leaves specs, stories, other roots and other file types alone', () => {
    expect(isApiUrlParamScanned('app/composables/groups/useFetchGroupDetail.test.ts')).toBe(false)
    expect(isApiUrlParamScanned('layers/ui/app/components/App/X/UIAppX.stories.ts')).toBe(false)
    expect(isApiUrlParamScanned('server/routes/api/groups/[id].get.ts')).toBe(false)
    expect(isApiUrlParamScanned('test/nuxt/x.test.ts')).toBe(false)
    expect(isApiUrlParamScanned('app/x.md')).toBe(false)
  })
})

describe('assertApiUrlParamsEncoded', () => {
  const repo = useFixtureRepo()

  it('throws on a raw param, naming the site and the helper', () => {
    repo.write('app/composables/x/useX.ts', `export const url = (id: string) => ${lit('/api/x/${id}')}\n`)
    expect(() => assertApiUrlParamsEncoded(repo.dir(), ['app/composables/x/useX.ts']))
      .toThrow(/does not go through apiParam[\s\S]*useX\.ts:1 — \$\{id\}[\s\S]*app\/utils\/api-param\.ts/)
  })

  it('passes an encoded tree', () => {
    repo.write('app/composables/x/useX.ts', `export const url = (id: string) => ${lit('/api/x/${apiParam(id)}')}\n`)
    expect(() => assertApiUrlParamsEncoded(repo.dir(), ['app/composables/x/useX.ts'])).not.toThrow()
  })

  it('fails a register entry whose site is gone', () => {
    repo.write('app/composables/x/useX.ts', `export const url = '/api/x'\n`)
    expect(() => assertApiUrlParamsEncoded(repo.dir(), ['app/composables/x/useX.ts'], [
      { file: 'app/composables/x/useX.ts', tokens: ['${id}'], reason: 'kept raw' },
    ])).toThrow(/no raw interpolation left[\s\S]*useX\.ts — \$\{id\}/)
  })

  it('keeps an empty register', () => {
    expect(API_URL_PARAM_REGISTER).toEqual([])
  })

  it('finds no raw param in the real tree', () => {
    const files = listRepoFiles(repoRoot, ['app', 'layers'])
    expect(files).toContain('app/utils/api-param.ts')
    expect(files.filter(isApiUrlParamScanned)).toContain('app/composables/notes/useUpdateNote.ts')
    expect(collectRawApiParams(repoRoot, files)).toEqual([])
  })

  it('fails the note\'s update once its id goes into the URL raw', () => {
    const file = 'app/composables/notes/useUpdateNote.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain('${apiParam(id)}')
    repo.write(file, real.replace('${apiParam(id)}', '${id}'))
    expect(() => assertApiUrlParamsEncoded(repo.dir(), [file])).toThrow(/useUpdateNote\.ts:\d+ — \$\{id\}/)
  })
})
