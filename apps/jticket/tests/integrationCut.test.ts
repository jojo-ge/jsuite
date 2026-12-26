// Cutting an integration branch (server/utils/integrationCut.ts) against real
// throwaway repos: one with an `origin` (a bare repo it was cloned from), whose
// cut is pushed, and one with no remote at all — a generated app has none by
// decision (DOC-304) — whose cut is made locally, recorded, and not pushed.
// The route (POST /api/projects/:id/integration-branch) is driven too, with
// its store and connect session stubbed, to show a no-origin cut still
// records the branch and dispatches the connect.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as any).createError ??= (o: { statusCode: number; statusMessage: string }) =>
  Object.assign(new Error(o.statusMessage), o)

const { applyCut, cutIntegrationBranch, NO_ORIGIN_WHY } = await import('../server/utils/integrationCut')
const { hasOrigin } = await import('../server/utils/github')

let root: string

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function initRepo(dir: string) {
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  gitIn(dir, 'config', 'user.email', 'test@example.com')
  gitIn(dir, 'config', 'user.name', 'test')
  gitIn(dir, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'app.txt'), 'hello\n')
  gitIn(dir, 'add', 'app.txt')
  gitIn(dir, 'commit', '-q', '-m', 'init')
}

function project(repo: string) {
  return { id: 'p1', key: 'PROJ-1', title: 'Cut me', repo, integrationBranch: '', integrationBase: '', updatedAt: '' } as any
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cut-')))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

// "No origin" as a fact about the codebase: it lives with the other remote
// facts in server/utils/github.ts, where the cut and any other path that
// touches the remote read it.
describe('hasOrigin', () => {
  it('is true for a repo with an origin remote, whatever else it has', async () => {
    const repo = join(root, 'clone')
    initRepo(repo)
    gitIn(repo, 'remote', 'add', 'upstream', join(root, 'elsewhere.git'))
    expect(await hasOrigin(repo)).toBe(false)
    gitIn(repo, 'remote', 'add', 'origin', join(root, 'origin.git'))
    expect(await hasOrigin(repo)).toBe(true)
  })

  it('is false for a repo with no remote, and for a path that is no repo', async () => {
    const repo = join(root, 'app')
    initRepo(repo)
    expect(await hasOrigin(repo)).toBe(false)
    expect(await hasOrigin(join(root, 'nowhere'))).toBe(false)
  })
})

describe('cutIntegrationBranch', () => {
  it('pushes the new branch to origin when the repo has one', async () => {
    const origin = join(root, 'origin.git')
    const repo = join(root, 'clone')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
    initRepo(repo)
    gitIn(repo, 'remote', 'add', 'origin', origin)
    gitIn(repo, 'push', '-q', '-u', 'origin', 'main')

    const answer = await cutIntegrationBranch(project(repo))

    expect(answer).toMatchObject({ branch: 'proj/PROJ-1-cut-me', created: true, pushed: true, pushWhy: '' })
    expect(gitIn(origin, 'rev-parse', 'refs/heads/proj/PROJ-1-cut-me')).toBe(gitIn(repo, 'rev-parse', 'main'))
    expect(gitIn(repo, 'rev-parse', '--abbrev-ref', 'proj/PROJ-1-cut-me@{upstream}')).toBe('origin/proj/PROJ-1-cut-me')
  })

  it('makes the branch locally and says why it was not pushed when the repo has no origin', async () => {
    const repo = join(root, 'app')
    initRepo(repo)

    const p = project(repo)
    const answer = await cutIntegrationBranch(p)

    expect(answer).toMatchObject({ branch: 'proj/PROJ-1-cut-me', base: 'main', created: true, adopted: false, pushed: false, pushWhy: NO_ORIGIN_WHY })
    expect(gitIn(repo, 'rev-parse', 'refs/heads/proj/PROJ-1-cut-me')).toBe(gitIn(repo, 'rev-parse', 'main'))
    applyCut(p, answer.record, 'now')
    expect(p).toMatchObject({ integrationBranch: 'proj/PROJ-1-cut-me', integrationBase: '' })
  })

  it('adopts a no-origin branch cut before, again without pushing', async () => {
    const repo = join(root, 'app')
    initRepo(repo)
    gitIn(repo, 'branch', 'proj/PROJ-1-cut-me')

    const answer = await cutIntegrationBranch(project(repo))

    expect(answer).toMatchObject({ created: false, adopted: true, pushed: false, pushWhy: NO_ORIGIN_WHY })
  })
})

describe('POST /api/projects/:id/integration-branch', () => {
  it('records a no-origin cut on the project and dispatches the connect', async () => {
    const repo = join(root, 'app')
    initRepo(repo)
    const p = project(repo)
    const store = { projects: [p] }
    const connect = { dispatched: true, why: '', agent: 'claude-1' }
    const connectAfterCut = vi.fn(async () => connect)
    const saveStore = vi.fn()
    const globals: Record<string, unknown> = {
      defineEventHandler: (fn: unknown) => fn,
      getRouterParam: () => 'PROJ-1',
      readBody: async () => ({}),
      loadStore: () => store,
      saveStore,
      findByRef: (list: any[], ref: string) => list.find((x) => x.key === ref || x.id === ref),
      now: () => '2026-12-26T00:00:00.000Z',
      cutIntegrationBranch,
      applyCut,
      connectAfterCut,
    }
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value)
    const { default: handler } = await import('../server/api/projects/[id]/integration-branch.post')

    const answer = await (handler as any)({})

    expect(answer).toMatchObject({ branch: 'proj/PROJ-1-cut-me', created: true, pushed: false, pushWhy: NO_ORIGIN_WHY, connect })
    expect(p.integrationBranch).toBe('proj/PROJ-1-cut-me')
    expect(saveStore).toHaveBeenCalledWith(store)
    expect(connectAfterCut).toHaveBeenCalledWith(store, p, undefined)
  })
})
