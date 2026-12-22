import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  assertNoErrorStatusBranches,
  collectErrorStatusBranches,
  ERROR_STATUS_BRANCH_REGISTER,
  findErrorStatusBranches,
  isErrorStatusBranchScanned,
} from '../error-status-branch-guard.js'
import { checkLineRegister } from '../line-scan-guard.js'
import { listRepoFiles, useFixtureRepo } from './line-scan-fixtures.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('findErrorStatusBranches', () => {
  it('finds each shape the rule names, by line', () => {
    const source = [
      `if (failureStatus(err) === 404)`,
      `return status === 403 || status === 404 ? A : B`,
      `if ((error as { statusCode?: number }).statusCode === 409)`,
      `if (ctx.response?.status === 401)`,
    ].join('\n')

    expect(findErrorStatusBranches(source)).toEqual([
      { line: 1, token: 'failureStatus(err) === 404' },
      { line: 2, token: 'status === 403' },
      { line: 2, token: 'status === 404' },
      { line: 3, token: 'statusCode === 409' },
      { line: 4, token: 'status === 401' },
    ])
  })

  it('finds the negated and loose comparisons too', () => {
    expect(findErrorStatusBranches(`if (failureStatus(error) !== 429)`)).toEqual([{ line: 1, token: 'failureStatus(error) !== 429' }])
    expect(findErrorStatusBranches(`if (statusCode == 500)`)).toEqual([{ line: 1, token: 'statusCode == 500' }])
    expect(findErrorStatusBranches(`if (res.status != 204)`)).toEqual([{ line: 1, token: 'status != 204' }])
  })

  // A page that ranged a status it held as `code` once slipped past both the
  // range and the name.
  it('finds a range check', () => {
    expect(findErrorStatusBranches(`if (status !== undefined && status >= 500)`)).toEqual([{ line: 1, token: 'status >= 500' }])
    expect(findErrorStatusBranches(`if (failureStatus(err) < 400)`)).toEqual([{ line: 1, token: 'failureStatus(err) < 400' }])
    expect(findErrorStatusBranches(`return err.statusCode > 499`)).toEqual([{ line: 1, token: 'statusCode > 499' }])
    expect(findErrorStatusBranches(`if (status<=399)`)).toEqual([{ line: 1, token: 'status<=399' }])
  })

  it('finds a status read under another name, from where it is bound', () => {
    const source = [
      `const code = failureStatus(error.value)`,
      `return code === undefined || code >= 500 || code === 429`,
      `let httpStatus = failure.statusCode`,
      `if (httpStatus === 404)`,
    ].join('\n')

    expect(findErrorStatusBranches(source)).toEqual([
      { line: 2, token: 'code >= 500' },
      { line: 2, token: 'code === 429' },
      { line: 4, token: 'httpStatus === 404' },
    ])
  })

  it('leaves a branch on the code, a status that is only logged, and other names alone', () => {
    const source = [
      `if (failure.code === ErrorCode.NOT_FOUND)`,
      `const status = failureStatus(cause)`,
      `const tag = status === undefined ? 'none' : String(status)`,
      `if (item.status === 'error')`,
      `const timeoutMs = 300`,
      `if (failureStatus(err) === undefined)`,
      `if (httpStatus === 404)`,
      `if (count >= 500)`,
      `const code = failure.code`,
      `if (code === 'x')`,
      `if (status => 500)`,
    ].join('\n')

    expect(findErrorStatusBranches(source)).toEqual([])
  })
})

describe('isErrorStatusBranchScanned', () => {
  it('reads the app and the UI layer\'s source', () => {
    expect(isErrorStatusBranchScanned('app/composables/proofs/useRemoveProofSticker.ts')).toBe(true)
    expect(isErrorStatusBranchScanned('app/pages/seasons/[id]/recap.vue')).toBe(true)
    expect(isErrorStatusBranchScanned('layers/ui/app/components/App/Proof/Page/UIAppProofPage.vue')).toBe(true)
    expect(isErrorStatusBranchScanned('layers/ui/app/composables/useImageUploader.ts')).toBe(true)
  })

  it('leaves specs, stories, the server and other files alone', () => {
    expect(isErrorStatusBranchScanned('app/utils/failure.test.ts')).toBe(false)
    expect(isErrorStatusBranchScanned('app/x.spec.ts')).toBe(false)
    expect(isErrorStatusBranchScanned('layers/ui/app/components/App/X/UIAppX.stories.ts')).toBe(false)
    expect(isErrorStatusBranchScanned('server/routes/api/groups/[id].delete.ts')).toBe(false)
    expect(isErrorStatusBranchScanned('test/nuxt/x.test.ts')).toBe(false)
    expect(isErrorStatusBranchScanned('app/spa-loading-template.html')).toBe(false)
  })
})

describe('assertNoErrorStatusBranches', () => {
  const repo = useFixtureRepo()

  it('throws on a status branch, naming the site and what to branch on instead', () => {
    repo.write('app/composables/x.ts', `const a = 1\nif (failureStatus(err) === 404)\n  return null`)

    expect(() => assertNoErrorStatusBranches(repo.dir(), ['app/composables/x.ts'], []))
      .toThrow(/A client branch on an HTTP status:[\s\S]*app\/composables\/x\.ts:2 — failureStatus\(err\) === 404[\s\S]*ErrorCode/)
  })

  it('passes a file the register names', () => {
    repo.write('app/utils/api-fetch.ts', `return response?.status === 401`)

    expect(() => assertNoErrorStatusBranches(repo.dir(), ['app/utils/api-fetch.ts'], [
      { file: 'app/utils/api-fetch.ts', reason: 'The transport.' },
    ])).not.toThrow()
  })

  it('fails an entry whose file compares no status any more', () => {
    repo.write('app/utils/api-fetch.ts', `return true`)

    expect(() => assertNoErrorStatusBranches(repo.dir(), ['app/utils/api-fetch.ts'], [
      { file: 'app/utils/api-fetch.ts', reason: 'The transport.' },
    ])).toThrow(/no status branch left in its file[\s\S]*app\/utils\/api-fetch\.ts/)
  })

  it('fails an entry with no reason', () => {
    repo.write('app/utils/api-fetch.ts', `return response?.status === 401`)

    expect(() => assertNoErrorStatusBranches(repo.dir(), ['app/utils/api-fetch.ts'], [
      { file: 'app/utils/api-fetch.ts', reason: ' ' },
    ])).toThrow(/no reason/)
  })

  it('passes a tree that branches on the code', () => {
    repo.write('app/x.vue', `<script setup>\nconst gone = computed(() => props.error?.code === ErrorCode.NOT_FOUND)\n</script>`)

    expect(() => assertNoErrorStatusBranches(repo.dir(), ['app/x.vue'], [])).not.toThrow()
  })

  it('finds no unregistered site, and no stale entry, in the real tree', () => {
    const files = listRepoFiles(repoRoot, ['app', 'layers/ui/app'])
    const { unregistered, stale } = checkLineRegister(collectErrorStatusBranches(repoRoot, files), ERROR_STATUS_BRANCH_REGISTER)

    expect(files.filter(isErrorStatusBranchScanned)).toContain('app/composables/notes/useFetchNoteDetail.ts')
    expect(unregistered).toEqual([])
    expect(stale).toEqual([])
  })

  it('fails the note\'s detail read once it tells a missing note by its status', () => {
    const file = 'app/composables/notes/useFetchNoteDetail.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain('?.code === ErrorCode.NOT_FOUND')
    repo.write(file, real.replace('?.code === ErrorCode.NOT_FOUND', '?.statusCode === 404'))
    expect(() => assertNoErrorStatusBranches(repo.dir(), [file])).toThrow(/useFetchNoteDetail\.ts:\d+ — statusCode === 404/)
  })
})
