import { describe, expect, it } from 'vitest'
import {
  COPIED_FROM_LABEL,
  COPIED_UP_LABEL,
  isPlanningTicket,
  planningCopyDraft,
  planningWarning,
  planningWarningText,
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
    const copied = decide({ labels: ['afk', COPIED_UP_LABEL] })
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
  it('links back and marks the copy; research makes it a research ticket', () => {
    const src = { ...decide({ labels: ['hitl'] }), description: 'Which cache?', acceptanceCriteria: ['picked'] }
    const plan = planningCopyDraft(src, { to: 'plan', build: { key: 'PROJ-4' }, base: BASE })
    expect(plan.type).toBe('decision')
    expect(plan.labels).toEqual(['hitl', COPIED_FROM_LABEL])
    expect(plan.description).toContain(`${BASE}/tickets/${src.key}`)
    expect(plan.acceptanceCriteria).toEqual(['picked'])
    // A research copy is an AFK research question — Run research works it rather than waiting on it.
    expect(planningCopyDraft(src, { to: 'research', build: { key: 'PROJ-4' }, base: BASE })).toMatchObject({ type: 'research', labels: ['afk', COPIED_FROM_LABEL] })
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
    const work = ticket(s, build, { title: 'Build E' })
    return { s, build, a, b, c, done, work }
  }

  it('copies every open planning ticket into a new plan, leaving the originals marked', () => {
    const { s, build, a, b, c, done, work } = setup()
    const res = copyPlanningUp(s, build, { to: 'plan' }, 'now', BASE)
    if (!res.ok) throw new Error(res.error)
    const made = s.projects.find((p) => p.key === res.result.project?.key)!
    expect(made).toMatchObject({ mode: 'plan', repo: '/r', title: 'Core UI usage fixes — plan' })
    expect(res.result.sent.map((x) => x.key)).toEqual([a.key, b.key, c.key])
    const copies = s.tickets.filter((x) => x.projectId === made.id)
    expect(copies.map((x) => x.type)).toEqual(['decision', 'task', 'research'])
    expect(copies.every((x) => x.labels.includes(COPIED_FROM_LABEL) && x.status === 'todo')).toBe(true)
    // The originals stay on the build, open, marked; the rest are untouched.
    for (const x of [a, b, c]) expect(x).toMatchObject({ projectId: build.id, status: 'todo' })
    for (const x of [a, b, c]) expect(x.labels).toContain(COPIED_UP_LABEL)
    expect(done.labels).not.toContain(COPIED_UP_LABEL)
    expect(work.labels).toEqual(['afk'])
  })

  it('makes a research project with research tickets and the outcome given', () => {
    const { s, build } = setup()
    const res = copyPlanningUp(s, build, { to: 'research', outcome: 'a plan', title: 'Why' }, 'now', BASE)
    if (!res.ok) throw new Error(res.error)
    const made = s.projects.find((p) => p.key === res.result.project?.key)!
    expect(made).toMatchObject({ mode: 'research', title: 'Why', research: { outcome: 'a plan' } })
    expect(s.tickets.filter((x) => x.projectId === made.id).every((x) => x.type === 'research')).toBe(true)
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
    const { s, build, a } = setup()
    const before = { projects: s.projects.length, tickets: s.tickets.length }
    const res = copyPlanningUp(s, build, { to: 'research', outcome: 'x'.repeat(RESEARCH_OUTCOME_MAX + 1) }, 'now', BASE)
    expect(res).toMatchObject({ ok: false, status: 400 })
    if (!res.ok) expect(res.error).toContain(String(RESEARCH_OUTCOME_MAX))
    expect({ projects: s.projects.length, tickets: s.tickets.length }).toEqual(before)
    expect(a.labels).not.toContain(COPIED_UP_LABEL)
  })

  it('never copies a ticket twice, and makes no project with nothing to copy', () => {
    const { s, build, a } = setup()
    copyPlanningUp(s, build, { to: 'plan' }, 'now', BASE)
    const before = s.projects.length
    const again = copyPlanningUp(s, build, { to: 'plan', ticketKeys: [a.key] }, 'now', BASE)
    expect(again).toMatchObject({ ok: true, result: { project: null, already: [a.key] } })
    expect(s.projects.length).toBe(before)
  })

  it('copies only the named ones and refuses what is not open planning work', () => {
    const { s, build, a, work, done } = setup()
    const res = copyPlanningUp(s, build, { to: 'plan', ticketKeys: [a.id, work.key, done.key, 'TICK-999'] }, 'now', BASE)
    if (!res.ok) throw new Error(res.error)
    // Named by id or key.
    expect(res.result.sent.map((x) => x.key)).toEqual([a.key])
    expect(res.result.refused.map((x) => x.key)).toEqual([work.key, done.key, 'TICK-999'])
  })

  it('refuses a non-build, a shared build, a build with no codebase and a bad target', () => {
    const s = store()
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-5', mode: 'plan' }), { to: 'plan' }, 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-6', share: {} as Project['share'] }), { to: 'plan' }, 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-7', repo: '' }), { to: 'plan' }, 'now', BASE)).toMatchObject({ ok: false, status: 409 })
    expect(copyPlanningUp(s, project(s, { key: 'PROJ-8' }), { to: 'build' }, 'now', BASE)).toMatchObject({ ok: false, status: 400 })
  })
})
