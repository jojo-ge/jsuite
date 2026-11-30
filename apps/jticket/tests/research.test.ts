import { describe, expect, it } from 'vitest'
import { projectTypeLabel, projectTypeNoun } from '../app/utils/projectType'
import { RESEARCH_OUTCOME_MAX, coerceResearch, isResearchProject, researchInput, researchOutcome, researchRows } from '../app/utils/research'
import { createResearchProject, patchResearch, researchModeChangeError } from '../server/utils/research'
import { coerceProjectMode, loadStore, saveStore, type Project, type Store } from '../server/utils/store'
import { defaultTicketType } from '../server/utils/ticketTypes'

// A research project (mode 'research', shown as Research) is a ticketed
// project of research questions, always inside a codebase, that keeps a
// free-form outcome instruction beside its brief. It lives on the Research
// page, off the projects page, the home board and Today.

const TS = '2026-11-30T10:00:00.000Z'
const emptyStore = (): Store =>
  ({ projects: [], tickets: [], docs: [], graphs: [], prs: [], counters: { project: 4, ticket: 0, doc: 0, pr: 0, graph: 0, monitor: 0 }, repos: [] }) as unknown as Store
const statusOf = (err: unknown) => (err as { statusCode?: number }).statusCode
const refusal = (fn: () => unknown): { status?: number; message: string } => {
  try {
    fn()
  } catch (err) {
    return { status: statusOf(err), message: String((err as { statusMessage?: string }).statusMessage ?? err) }
  }
  throw new Error('expected a refusal')
}

describe('the research mode', () => {
  it('reads Research wherever a type is named', () => {
    expect(projectTypeLabel('research')).toBe('Research')
    expect(projectTypeNoun('research')).toBe('research')
    expect(coerceProjectMode('research')).toBe('research')
    expect(isResearchProject({ mode: 'research' })).toBe(true)
    expect(isResearchProject({ mode: 'standard' })).toBe(false)
  })

  it('leaves the other modes their own, and still reads an unknown one as Build', () => {
    for (const mode of ['plan', 'todo', 'predeploy', 'prreview', 'planreview', 'monitor']) expect(coerceProjectMode(mode)).toBe(mode)
    expect(coerceProjectMode('researches')).toBe('standard')
    expect(projectTypeLabel('researches')).toBe('Build')
  })

  it("makes a research project's new tickets research questions", () => {
    expect(defaultTicketType([], 'research')).toBe('research')
    expect(defaultTicketType([], 'standard')).toBe('task')
  })
})

describe('making a research project', () => {
  it('needs a codebase: no repo is a 400', () => {
    const store = emptyStore()
    const r = refusal(() => createResearchProject(store, { title: 'Caching options', research: { outcome: 'A memo' } }))
    expect(r.status).toBe(400)
    expect(r.message).toMatch(/belongs to a codebase/)
    expect(refusal(() => createResearchProject(store, { repo: '   ', title: 'x' })).status).toBe(400)
    expect(store.projects).toHaveLength(0)
  })

  it('needs a title', () => {
    expect(refusal(() => createResearchProject(emptyStore(), { repo: '/r' })).message).toBe('title is required')
  })

  it('keeps the brief and the outcome instruction, and remembers the repo', () => {
    const store = emptyStore()
    const p = createResearchProject(store, { repo: ' /r ', title: ' Caching options ', description: 'Which cache?', research: { outcome: '  A one-page memo, then a plan project  ' } })
    expect(p).toMatchObject({ key: 'PROJ-5', mode: 'research', repo: '/r', title: 'Caching options', description: 'Which cache?', integrationBranch: '' })
    expect(p.research).toEqual({ outcome: 'A one-page memo, then a plan project' })
    expect(store.projects).toEqual([p])
    expect(store.repos.map((r) => r.path)).toEqual(['/r'])
  })

  it('takes no outcome instruction as an empty one', () => {
    expect(createResearchProject(emptyStore(), { repo: '/r', title: 'x' }).research).toEqual({ outcome: '' })
  })

  it('refuses an outcome instruction that is not text, or too long — never truncated', () => {
    expect(refusal(() => createResearchProject(emptyStore(), { repo: '/r', title: 'x', research: { outcome: 3 } })).status).toBe(400)
    expect(refusal(() => createResearchProject(emptyStore(), { repo: '/r', title: 'x', research: 'memo' })).status).toBe(400)
    const long = 'a'.repeat(RESEARCH_OUTCOME_MAX + 1)
    expect(refusal(() => createResearchProject(emptyStore(), { repo: '/r', title: 'x', research: { outcome: long } })).message).toMatch(/at most/)
  })
})

describe('the outcome instruction', () => {
  it('round-trips through the store', () => {
    const store = loadStore()
    store.projects = []
    const made = createResearchProject(store, { repo: '/tmp/research-rt', title: 'Round trip', research: { outcome: 'A PRD for the **winning** option\n\nThen stop.' } })
    saveStore(store)
    const back = loadStore().projects.find((p) => p.id === made.id)!
    expect(back.mode).toBe('research')
    expect(back.research).toEqual({ outcome: 'A PRD for the **winning** option\n\nThen stop.' })

    patchResearch(back, { outcome: 'A summary document' })
    const again = loadStore()
    again.projects = again.projects.map((p) => (p.id === back.id ? back : p))
    saveStore(again)
    expect(researchOutcome(loadStore().projects.find((p) => p.id === made.id))).toBe('A summary document')
  })

  it('reads a stored record defensively', () => {
    expect(coerceResearch(null)).toBeNull()
    expect(coerceResearch('memo')).toBeNull()
    expect(coerceResearch({})).toEqual({ outcome: '' })
    expect(coerceResearch({ outcome: ' memo ' })).toEqual({ outcome: 'memo' })
    expect(researchInput(null)).toEqual({ ok: true, research: { outcome: '' } })
    expect(researchInput({ outcome: null })).toEqual({ ok: true, research: { outcome: '' } })
  })

  it('is changed by PATCH on a research project, and only there', () => {
    const p = { key: 'PROJ-5', mode: 'research', research: { outcome: 'old' } } as unknown as Project
    patchResearch(p, { outcome: 'new' })
    expect(p.research).toEqual({ outcome: 'new' })
    patchResearch(p, { outcome: '' })
    expect(p.research).toEqual({ outcome: '' })
    const build = { key: 'PROJ-6', mode: 'standard' } as unknown as Project
    expect(refusal(() => patchResearch(build, { outcome: 'x' })).status).toBe(400)
    expect(refusal(() => patchResearch(p, { outcome: ['x'] })).status).toBe(400)
  })
})

describe('the mode is fixed', () => {
  it('nothing moves into or out of research', () => {
    expect(researchModeChangeError('standard', 'research')).toMatch(/cannot become or stop being a research project/)
    expect(researchModeChangeError('research', 'plan')).toMatch(/cannot become or stop being/)
    expect(researchModeChangeError('research', 'research')).toBeNull()
    expect(researchModeChangeError('standard', 'plan')).toBeNull()
  })
})

describe('the Research page', () => {
  it("lists the research projects with their ticket counts, newest first", () => {
    const projects = [
      { id: 'a', mode: 'research', createdAt: TS },
      { id: 'b', mode: 'standard', createdAt: TS },
      { id: 'c', mode: 'research', createdAt: '2026-12-01T00:00:00.000Z' },
    ]
    const tickets = [
      { projectId: 'a', status: 'todo' },
      { projectId: 'a', status: 'done' },
      { projectId: 'a', status: 'merged' },
      { projectId: 'b', status: 'todo' },
      { projectId: null, status: 'todo' },
    ]
    const rows = researchRows(projects, tickets, (s) => s === 'done' || s === 'merged')
    expect(rows.map((r) => [r.project.id, r.total, r.open, r.done])).toEqual([['c', 0, 0, 0], ['a', 3, 1, 2]])
  })
})
