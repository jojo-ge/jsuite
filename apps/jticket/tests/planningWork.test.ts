import { describe, expect, it } from 'vitest'
import {
  COPIED_FROM_LABEL,
  coerceCopiedFrom,
  copyTargetProblem,
  isPlanningTicket,
  planCopySources,
  planningCopyDraft,
  planningWarning,
  planningWarningText,
  ticketCopyIndex,
  type PlanningTicket,
} from '../app/utils/planningWork'
import { RESEARCH_OUTCOME_MAX } from '../app/utils/research'
import { copyPlanningUp } from '../server/utils/planningCopy'
import type { Project, Store, Ticket } from '../server/utils/store'

const BASE = 'https://jticket.local'
let n = 0
const t = (over: Partial<PlanningTicket> = {}): PlanningTicket => ({ key: `TICK-${++n}`, title: 'Build the thing', type: 'story', status: 'todo', labels: ['afk'], ...over })
const decide = (over: Partial<PlanningTicket> = {}) => t({ title: 'Decide the cache', type: 'decision', ...over })

describe('isPlanningTicket', () => {
  it('is research, decision or Figure-out work', () => {
    expect(isPlanningTicket({ type: 'research', title: 'x' })).toBe(true)
    expect(isPlanningTicket({ type: 'decision', title: 'x' })).toBe(true)
    expect(isPlanningTicket({ type: 'task', title: 'Figure out: the cache' })).toBe(true)
    expect(isPlanningTicket({ type: 'story', title: 'Build the cache' })).toBe(false)
    expect(isPlanningTicket({ type: 'bug', title: 'Decide …' })).toBe(false)
  })
})

describe('planningWarning — the threshold', () => {
  it('warns when most open tickets are planning, naming how many', () => {
    const w = planningWarning([decide(), decide(), t({ type: 'research' }), t({ title: 'Figure out: x' }), t()])
    expect(w.warn).toBe(true)
    expect(w.open).toBe(5)
    expect(w.planning).toHaveLength(4)
    expect(planningWarningText(w)).toBe("4 of this build's 5 open tickets are research, decision or Figure-out work")
  })

  it('needs more than half — exactly half does not warn', () => {
    expect(planningWarning([decide(), decide(), decide(), t(), t(), t()]).warn).toBe(false)
    expect(planningWarning([decide(), decide(), decide(), t(), t()]).warn).toBe(true)
  })

  it('needs at least three planning tickets', () => {
    expect(planningWarning([decide(), decide()]).warn).toBe(false)
    expect(planningWarning([decide(), decide(), decide()]).warn).toBe(true)
  })

  it('counts open tickets only', () => {
    const w = planningWarning([decide({ status: 'done' }), decide({ status: 'merged' }), decide(), t()])
    expect(w).toMatchObject({ warn: false, open: 2 })
    expect(planningWarning([decide(), decide(), decide(), t({ status: 'done' }), t({ status: 'done' })]).warn).toBe(true)
  })

  it('still warns once copied up, but offers only what is left to copy', () => {
    const copied = decide({ copies: [{ ticketKey: 'TICK-900' }] })
    const w = planningWarning([copied, decide(), decide(), t()])
    expect(w.warn).toBe(true)
    expect(w.copyable).not.toContain(copied.key)
    expect(w.copyable).toHaveLength(2)
  })

  it('is empty for an empty build', () => {
    expect(planningWarning([])).toEqual({ warn: false, open: 0, planning: [], copyable: [] })
  })
})

describe('planningCopyDraft', () => {
  it('links back and marks the copy; a plan makes it a Figure-out, research a research question', () => {
    const src = { ...decide({ labels: ['afk', 'area:cache'] }), description: 'Which cache?', acceptanceCriteria: ['picked'] }
    const plan = planningCopyDraft(src, { to: 'plan', build: { key: 'PROJ-4' }, base: BASE })
    // A Figure-out: a HITL decision titled "Figure out: …", grilled into a decision doc.
    expect(plan).toMatchObject({ type: 'decision', title: 'Figure out: Decide the cache', labels: ['area:cache', 'hitl', COPIED_FROM_LABEL] })
    expect(plan.description).toContain(`${BASE}/tickets/${src.key}`)
    expect(plan.acceptanceCriteria).toEqual(['picked'])
    // A title that is a Figure-out already keeps its own.
    expect(planningCopyDraft(t({ title: 'Figure out: the cache', type: 'task' }), { to: 'plan', build: { key: 'PROJ-4' }, base: BASE }).title).toBe('Figure out: the cache')
    // A research copy is an AFK research question — Run research works it rather than waiting on it.
    expect(planningCopyDraft(src, { to: 'research', build: { key: 'PROJ-4' }, base: BASE })).toMatchObject({ type: 'research', title: 'Decide the cache', labels: ['area:cache', 'afk', COPIED_FROM_LABEL] })
  })
})

describe('copy links', () => {
  const tk = (id: string, over: Record<string, unknown> = {}) => ({ id, key: id.toUpperCase(), title: id, projectId: 'b', status: 'todo', copiedFrom: null, ...over })
  const from = (id: string) => ({ ticketId: id, ticketKey: id.toUpperCase(), projectId: 'b', projectKey: 'PROJ-B', at: 'T' })

  it('derives each source\'s copies from the copies\' copiedFrom', () => {
    const idx = ticketCopyIndex(
      [tk('s1'), tk('c1', { projectId: 'p', copiedFrom: from('s1') }), tk('c2', { projectId: 'r', copiedFrom: from('s1'), status: 'done' }), tk('c3', { projectId: 'gone', copiedFrom: from('s2') })],
      [{ id: 'p', key: 'PROJ-P', mode: 'plan' }, { id: 'r', key: 'PROJ-R', mode: 'research' }],
    )
    expect(idx.get('s1')).toEqual([
      { ticketId: 'c1', ticketKey: 'C1', projectId: 'p', projectKey: 'PROJ-P', projectMode: 'plan', status: 'todo' },
      { ticketId: 'c2', ticketKey: 'C2', projectId: 'r', projectKey: 'PROJ-R', projectMode: 'research', status: 'done' },
    ])
    expect(idx.get('s2')).toEqual([{ ticketId: 'c3', ticketKey: 'C3', projectId: 'gone', projectKey: '', projectMode: '', status: 'todo' }])
    expect(idx.has('c1')).toBe(false)
  })

  it('reads a malformed copiedFrom as none', () => {
    expect(coerceCopiedFrom(from('s1'))).toEqual(from('s1'))
    expect(coerceCopiedFrom({ ticketKey: 'X' })).toBeNull()
    expect(coerceCopiedFrom('s1')).toBeNull()
  })

  it('lists a plan\'s sources: open build tickets its tickets were copied from, each with the copy\'s decision doc', () => {
    const doc = { docKey: 'DOC-5', url: `${BASE}/e/d5` }
    const sources = planCopySources(
      { id: 'p' },
      [
        tk('s2', { key: 'TICK-12' }),
        tk('s1', { key: 'TICK-3' }),
        tk('s3', { key: 'TICK-4', status: 'merged' }),
        tk('c1', { key: 'TICK-20', projectId: 'p', copiedFrom: from('s1'), decisionDoc: doc }),
        tk('c2', { key: 'TICK-21', projectId: 'p', copiedFrom: from('s2') }),
        tk('c3', { key: 'TICK-22', projectId: 'p', copiedFrom: from('s3'), decisionDoc: doc }),
        tk('c4', { key: 'TICK-23', projectId: 'p', copiedFrom: from('gone') }),
        tk('c5', { key: 'TICK-24', projectId: 'other', copiedFrom: from('s1') }),
      ],
      [{ id: 'b', key: 'PROJ-B' }],
    )
    expect(sources.map((s) => [s.ticketKey, s.copy.ticketKey, s.doc?.docKey ?? null, s.buildKey])).toEqual([
      ['TICK-3', 'TICK-20', 'DOC-5', 'PROJ-B'],
      ['TICK-12', 'TICK-21', null, 'PROJ-B'],
    ])
  })

  it('takes copies only into an unshared plan or research project, in the build\'s codebase, not marked done', () => {
    const build = { key: 'PROJ-4', repo: '/r' }
    const p = (over: Record<string, unknown> = {}) => ({ key: 'PROJ-9', mode: 'plan', repo: '/r', share: null, doneAt: null, ...over })
    expect(copyTargetProblem(p(), build)).toBeNull()
    expect(copyTargetProblem(p({ mode: 'research' }), build)).toBeNull()
    expect(copyTargetProblem(p({ mode: 'standard' }), build)).toContain('not a plan or research')
    expect(copyTargetProblem(p({ repo: '/other' }), build)).toContain('another codebase')
    expect(copyTargetProblem(p({ share: {} }), build)).toContain('shared')
    expect(copyTargetProblem(p({ doneAt: 'T' }), build)).toContain('marked done')
  })
})

// ── On the store ────────────────────────────────────────────────────────────

const store = (): Store =>
  ({
    projects: [],
    tickets: [],
    docs: [],
    prs: [],
    repos: [],
    shares: [],
    promptDefaults: {},
    graphs: [],
    monitors: [],
    counters: { project: 10, ticket: 50, doc: 0, pr: 0, graph: 0, monitor: 0 },
  }) as Store

const project = (s: Store, over: Partial<Project> = {}): Project => {
  const p = { id: 'id-build', key: 'PROJ-4', title: 'Core UI usage fixes', description: '', mode: 'standard', repo: '/r', share: null, prompts: {}, createdAt: 't', updatedAt: 't', ...over } as Project
  s.projects.push(p)
  return p
}
const ticket = (s: Store, p: Project, over: Partial<Ticket>): Ticket => {
  const k = { id: `id-${++n}`, key: `BT-${n}`, title: 'Build it', description: '', acceptanceCriteria: [], type: 'story', status: 'todo', projectId: p.id, labels: ['afk'], blockedBy: [], comments: [], plannedFor: null, ...over } as Ticket
  s.tickets.push(k)
  return k
}

describe('copyPlanningUp', () => {
  function setup() {
    const s = store()
    const build = project(s)
    const a = ticket(s, build, { title: 'Decide A', type: 'decision' })
    const b = ticket(s, build, { title: 'Figure out: B', type: 'task' })
    const c = ticket(s, build, { title: 'Look into C', type: 'research' })
    const done = ticket(s, build, { title: 'Decide D', type: 'decision', status: 'done' })
    const work = ticket(s, build, { title: 'Build E', blockedBy: [a.id] })
    return { s, build, a, b, c, done, work }
  }
  const snapshot = (s: Store, build: Project) => JSON.stringify({ build, tickets: s.tickets.filter((x) => x.projectId === build.id) })
  const copyOf = (s: Store, sourceId: string) => s.tickets.filter((x) => x.copiedFrom?.ticketId === sourceId)

  it('copies every open planning ticket into a new plan as Figure-outs, writing nothing on the build', () => {
    const { s, build, a, b, c } = setup()
    const before = snapshot(s, build)
    const res = copyPlanningUp(s, build, { to: 'plan' }, 'now', BASE)
    if (!res.ok) throw new Error(res.error)
    const made = s.projects.find((p) => p.key === res.result.project?.key)!
    expect(made).toMatchObject({ mode: 'plan', repo: '/r', title: 'Core UI usage fixes — plan' })
    expect(res.result.project).toMatchObject({ created: true, mode: 'plan' })
    expect(res.result.sent.map((x) => x.key)).toEqual([a.key, b.key, c.key])
    const copies = s.tickets.filter((x) => x.projectId === made.id)
    expect(copies.map((x) => [x.title, x.type])).toEqual([
      ['Figure out: Decide A', 'decision'],
      ['Figure out: B', 'decision'],
      ['Figure out: Look into C', 'decision'],
    ])
    expect(copies.every((x) => x.labels.includes(COPIED_FROM_LABEL) && x.labels.includes('hitl') && x.status === 'todo')).toBe(true)
    // Each copy records its source; the source links back through the derived index.
    for (const [src, copy] of [[a, copies[0]!], [b, copies[1]!], [c, copies[2]!]] as const) {
      expect(copy.copiedFrom).toEqual({ ticketId: src.id, ticketKey: src.key, projectId: build.id, projectKey: build.key, at: 'now' })
      expect(ticketCopyIndex(s.tickets, s.projects).get(src.id)?.map((l) => l.ticketKey)).toEqual([copy.key])
    }
    // The build is exactly as it was: no status, blocker, label or timestamp moved.
    expect(snapshot(s, build)).toBe(before)
  })

  it('leaves a run in progress alone', () => {
    const { s, build, a } = setup()
    build.auto = { enabled: true, phase: 'implementing' } as unknown as Project['auto']
    a.status = 'in_progress'
    a.assignee = 'claude'
    const before = snapshot(s, build)
    const res = copyPlanningUp(s, build, { to: 'plan', ticketKeys: [a.key] }, 'now', BASE)
    expect(res).toMatchObject({ ok: true, result: { sent: [{ key: a.key }] } })
    expect(snapshot(s, build)).toBe(before)
  })

  it('makes a research project with research tickets and the outcome given', () => {
    const { s, build } = setup()
    const res = copyPlanningUp(s, build, { to: 'research', outcome: 'a plan', title: 'Why' }, 'now', BASE)
    if (!res.ok) throw new Error(res.error)
    const made = s.projects.find((p) => p.key === res.result.project?.key)!
    expect(made).toMatchObject({ mode: 'research', title: 'Why', research: { outcome: 'a plan' } })
    expect(s.tickets.filter((x) => x.projectId === made.id).every((x) => x.type === 'research' && x.labels.includes('afk'))).toBe(true)
  })

  it('makes the project through the creators, so the codebase is remembered', () => {
    for (const to of ['plan', 'research'] as const) {
      const { s, build } = setup()
      const res = copyPlanningUp(s, build, { to }, 'now', BASE)
      if (!res.ok) throw new Error(res.error)
      expect(s.repos.map((r) => r.path)).toEqual(['/r'])
    }
  })

  it('refuses an over-long research outcome, making no project and copying nothing', () => {
    const { s, build } = setup()
    const before = { projects: s.projects.length, tickets: s.tickets.length }
    const res = copyPlanningUp(s, build, { to: 'research', outcome: 'x'.repeat(RESEARCH_OUTCOME_MAX + 1) }, 'now', BASE)
    expect(res).toMatchObject({ ok: false, status: 400 })
    if (!res.ok) expect(res.error).toContain(String(RESEARCH_OUTCOME_MAX))
    expect({ projects: s.projects.length, tickets: s.tickets.length }).toEqual(before)
  })

  it('never copies a ticket twice, and makes no project with nothing to copy', () => {
    const { s, build, a } = setup()
    copyPlanningUp(s, build, { to: 'plan' }, 'now', BASE)
    const before = s.projects.length
    const again = copyPlanningUp(s, build, { to: 'plan', ticketKeys: [a.key] }, 'now', BASE)
    expect(again).toMatchObject({ ok: true, result: { project: null, already: [a.key] } })
    expect(copyPlanningUp(s, build, { to: 'research' }, 'now', BASE)).toMatchObject({ ok: true, result: { project: null, sent: [] } })
    expect(s.projects.length).toBe(before)
    expect(copyOf(s, a.id)).toHaveLength(1)
  })

  it('copies any open ticket picked by key or id, and refuses finished and unknown ones', () => {
    const { s, build, a, work, done } = setup()
    const res = copyPlanningUp(s, build, { to: 'plan', ticketKeys: [a.id, work.key, done.key, 'TICK-999', a.key] }, 'now', BASE)
    if (!res.ok) throw new Error(res.error)
    expect(res.result.sent.map((x) => x.key)).toEqual([a.key, work.key])
    expect(res.result.refused.map((x) => x.key)).toEqual([done.key, 'TICK-999'])
    // A building ticket becomes a Figure-out in a plan too; its blocker stays on the build.
    expect(copyOf(s, work.id)[0]).toMatchObject({ title: 'Figure out: Build E', type: 'decision', blockedBy: [] })
    expect(work.blockedBy).toEqual([a.id])
  })

  it('copies into an existing plan or research project of the codebase', () => {
    const { s, build, a, b, work } = setup()
    const plan = project(s, { id: 'id-plan', key: 'PROJ-20', title: 'Cache plan', mode: 'plan' })
    const research = project(s, { id: 'id-res', key: 'PROJ-21', title: 'Cache research', mode: 'research', research: { outcome: '' } } as Partial<Project>)
    const before = s.projects.length
    const intoPlan = copyPlanningUp(s, build, { project: 'PROJ-20', ticketKeys: [a.key, work.key] }, 'now', BASE)
    expect(intoPlan).toMatchObject({ ok: true, result: { project: { key: 'PROJ-20', mode: 'plan', created: false }, sent: [{ key: a.key }, { key: work.key }] } })
    expect(copyOf(s, a.id)[0]).toMatchObject({ projectId: plan.id, type: 'decision' })
    // `to` given beside it must agree; the project is named by id or key.
    const intoResearch = copyPlanningUp(s, build, { project: research.id, to: 'research', ticketKeys: [b.key] }, 'now', BASE)
    expect(intoResearch).toMatchObject({ ok: true, result: { project: { key: 'PROJ-21', mode: 'research', created: false } } })
    expect(copyOf(s, b.id)[0]).toMatchObject({ projectId: research.id, type: 'research' })
    expect(s.projects.length).toBe(before)
    expect(plan.updatedAt).toBe('now')
  })

  it('refuses an existing project that cannot take copies, or a body that mixes the two', () => {
    const { s, build, a } = setup()
    project(s, { id: 'p1', key: 'PROJ-30', mode: 'plan' })
    project(s, { id: 'p2', key: 'PROJ-31', mode: 'plan', repo: '/elsewhere' })
    project(s, { id: 'p3', key: 'PROJ-32', mode: 'plan', doneAt: 'T' } as Partial<Project>)
    project(s, { id: 'p4', key: 'PROJ-33', mode: 'standard' })
    const body = (over: Record<string, unknown>) => ({ ticketKeys: [a.key], ...over })
    expect(copyPlanningUp(s, build, body({ project: 'PROJ-404' }), 'now', BASE)).toMatchObject({ ok: false, status: 404 })
    expect(copyPlanningUp(s, build, body({ project: 'PROJ-31' }), 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, build, body({ project: 'PROJ-32' }), 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, build, body({ project: 'PROJ-33' }), 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, build, body({ project: 'PROJ-30', to: 'research' }), 'now', BASE)).toMatchObject({ ok: false, status: 400 })
    expect(copyPlanningUp(s, build, body({ project: 'PROJ-30', title: 'x' }), 'now', BASE)).toMatchObject({ ok: false, status: 400 })
    expect(copyOf(s, a.id)).toHaveLength(0)
  })

  it('refuses a non-build, a shared build, a build with no codebase and a bad target', () => {
    const s = store()
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-5', mode: 'plan' }), { to: 'plan' }, 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-6', share: {} as Project['share'] }), { to: 'plan' }, 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-7', repo: '' }), { to: 'plan' }, 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-8' }), { to: 'build' }, 'now', BASE)).toMatchObject({ ok: false, status: 400 })
  })
})
