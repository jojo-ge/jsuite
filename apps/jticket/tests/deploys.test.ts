import { describe, expect, it } from 'vitest'
import {
  auditBlocker,
  cleanChecks,
  cleanSha,
  coerceDeploy,
  coerceStanding,
  coerceVerdict,
  dueFor,
  foldPlan,
  foldedLabels,
  followUpsOrigin,
  inspectionStatusOf,
  isFollowUpsTitle,
  isReproduction,
  lastDeployed,
  markBlocker,
  mergedBranchOf,
  pendingDeploy,
  prNumberOf,
  sameCommit,
  standingDoneBlocker,
  ticketsShippedBy,
  type Deploy,
} from '../app/utils/deploys'
import { doneBlocker, projectDoneState } from '../app/utils/projectDone'
import { promptKindFor, resolveDeployPrompt, waitsOnHuman } from '../app/utils/prompts'
import {
  deployView,
  deploysSnapshot,
  ensureStanding,
  findDeploy,
  foldIn,
  markDeploy,
  openDeploy,
  recordInspection,
  recordNotes,
  writeDeployFields,
} from '../server/utils/deploys'
import type { Store, Ticket } from '../server/utils/store'

// Deploys: a codebase's two standing projects, the record of each audited
// deploy, the door an audit comes through, and the fold of the old projects.
// Rules app/utils/deploys.ts; store operations server/utils/deploys.ts.

const REPO = '/code/app'
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const D = 'd'.repeat(40)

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
    deploys: [],
    counters: { project: 0, ticket: 0, doc: 0, pr: 0, graph: 0, monitor: 0, deploy: 0 },
  }) as unknown as Store

let n = 0
function ticket(s: Store, projectId: string, over: Partial<Ticket> = {}): Ticket {
  n += 1
  const t = {
    id: `t${n}`,
    key: `TICK-${n}`,
    title: `Ticket ${n}`,
    description: '',
    type: 'task',
    status: 'todo',
    labels: ['afk'],
    projectId,
    plannedFor: null,
    branch: '',
    completedAt: null,
    updatedAt: 't0',
    ...over,
  } as unknown as Ticket
  s.tickets.push(t)
  return t
}

const open = (s: Store, head: string, base?: string) => {
  const res = openDeploy(s, REPO, { head, base }, 't1')
  if (!res.ok) throw new Error(res.error)
  return res
}
const mark = (s: Store, deploy: Deploy, deployed: boolean, extra: Record<string, unknown> = {}) => {
  const res = markDeploy(s, deploy, { deployed, ...extra }, 't2')
  if (!res.ok) throw new Error(res.error)
  return res
}

describe('the two standing projects', () => {
  it('are made once per codebase, as build projects marked for what they stand for', () => {
    const s = store()
    const first = ensureStanding(s, REPO)
    expect(first.created).toEqual(['predeploy', 'postdeploy'])
    expect(first.predeploy).toMatchObject({ key: 'PROJ-1', title: 'Pre-deploy', mode: 'standard', standing: 'predeploy', repo: REPO })
    expect(first.postdeploy).toMatchObject({ key: 'PROJ-2', title: 'Post-deploy', mode: 'standard', standing: 'postdeploy', repo: REPO })
    const again = ensureStanding(s, REPO)
    expect(again.created).toEqual([])
    expect(again.predeploy.id).toBe(first.predeploy.id)
    expect(s.projects).toHaveLength(2)
    // Another codebase gets its own two.
    expect(ensureStanding(s, '/code/other').created).toHaveLength(2)
    expect(s.projects).toHaveLength(4)
  })

  it('are never done: no finished state, and Mark done is refused', () => {
    const p = { key: 'PROJ-1', mode: 'standard', standing: 'postdeploy', doneAt: null }
    expect(standingDoneBlocker(p)).toMatch(/standing/)
    expect(standingDoneBlocker({ key: 'PROJ-3', standing: null })).toBeNull()
    expect(doneBlocker(p as never)).toMatch(/standing/)
    expect(projectDoneState(p as never, [{ status: 'done' }] as never)).toBeNull()
  })

  it('read only the two marks', () => {
    expect(coerceStanding('predeploy')).toBe('predeploy')
    expect(coerceStanding('postdeploy')).toBe('postdeploy')
    for (const v of ['', 'deploy', null, undefined, 3]) expect(coerceStanding(v)).toBeNull()
  })
})

describe('a reproduce ticket', () => {
  const build = { mode: 'standard' as const }
  it('is handed off with /jreproduce in any build project, and is never a run\'s', () => {
    const suspected = { labels: ['afk', 'reproduce'], type: 'bug', title: 'Cart total is wrong' }
    const fix = { labels: ['afk'], type: 'bug', title: 'Cart total is wrong' }
    expect(isReproduction(suspected)).toBe(true)
    expect(isReproduction(fix)).toBe(false)
    expect(promptKindFor(build.mode, suspected as never, 'local')).toBe('predeploy')
    expect(promptKindFor(build.mode, fix as never, 'local')).not.toBe('predeploy')
    expect(waitsOnHuman(build.mode, suspected as never)).toBe(true)
    expect(waitsOnHuman(build.mode, fix as never)).toBe(false)
  })
})

describe('shas and verdicts', () => {
  it('takes a commit as 7 to 40 hex characters and nothing else', () => {
    expect(cleanSha(' ABCDEF1 ')).toBe('abcdef1')
    expect(cleanSha(A)).toBe(A)
    for (const v of ['abc', 'main', 'zzzzzzz', `${A}0`, 12, null]) expect(cleanSha(v)).toBe('')
  })
  it('compares two shas as far as the shorter one says', () => {
    expect(sameCommit('aaaaaaa', A)).toBe(true)
    expect(sameCommit(A, B)).toBe(false)
    expect(sameCommit('', A)).toBe(false)
  })
  it('reads a verdict loosely and leaves anything else unsaid', () => {
    expect(['ship', 'YES', 'no-ship', 'do not ship', 'no', 'maybe', undefined].map(coerceVerdict)).toEqual(['ship', 'ship', 'no-ship', 'no-ship', 'no-ship', '', ''])
  })
})

describe('the audit\'s door', () => {
  it('opens a record with the base it is given, and makes the standing projects on the way', () => {
    const s = store()
    const res = open(s, B, A)
    expect(res.deploy).toMatchObject({ key: 'DEP-1', repo: REPO, base: A, head: B, status: 'pending', due: [], tickets: [] })
    expect(s.projects.map((p) => p.standing)).toEqual(['predeploy', 'postdeploy'])
    expect(findDeploy(s, 'DEP-1')?.id).toBe(res.deploy.id)
    expect(findDeploy(s, 'dep-1')?.id).toBe(res.deploy.id)
  })

  it('needs a head, a base for the first deploy, and a window that is not empty', () => {
    const s = store()
    expect(openDeploy(s, REPO, {}, 't')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/head is required/) })
    expect(openDeploy(s, REPO, { head: B }, 't')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/base is required/) })
    expect(openDeploy(s, REPO, { head: B, base: 'main' }, 't')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/base is not a commit/) })
    expect(openDeploy(s, REPO, { head: B, base: B.slice(0, 8) }, 't')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/nothing to audit/) })
    expect(s.deploys).toEqual([])
    expect(s.counters.deploy).toBe(0)
  })

  it('refuses a second audit while the last one has no answer', () => {
    const s = store()
    open(s, B, A)
    const again = openDeploy(s, REPO, { head: C, base: A }, 't')
    expect(again).toMatchObject({ ok: false, status: 409, data: { failed: 'unanswered', deploy: 'DEP-1', tickets: [] } })
    expect(s.deploys).toHaveLength(1)
  })

  it('starts the next window where the last deploy that went out ended', () => {
    const s = store()
    mark(s, open(s, B, A).deploy, true)
    expect(open(s, C).deploy).toMatchObject({ key: 'DEP-2', base: B, head: C })
  })

  it('starts from the same base again after a deploy that did not ship', () => {
    const s = store()
    mark(s, open(s, B, A).deploy, true)
    mark(s, open(s, C).deploy, false)
    expect(open(s, D).deploy).toMatchObject({ key: 'DEP-3', base: B, head: D })
  })

  it('does not let another codebase\'s deploys in the way', () => {
    const s = store()
    open(s, B, A)
    expect(openDeploy(s, '/code/other', { head: C, base: A }, 't')).toMatchObject({ ok: true, deploy: { key: 'DEP-2', repo: '/code/other' } })
  })
})

describe('answering a deploy', () => {
  it('needs a plain yes or no', () => {
    const s = store()
    const { deploy } = open(s, B, A)
    expect(markDeploy(s, deploy, {}, 't')).toMatchObject({ ok: false, status: 400 })
    expect(markDeploy(s, deploy, { deployed: 'yes' }, 't')).toMatchObject({ ok: false, status: 400 })
    expect(deploy.status).toBe('pending')
  })

  it('makes every ticket open in Post-deploy due when it went out, and reports what Pre-deploy still holds', () => {
    const s = store()
    const { deploy, projects } = open(s, B, A)
    const waiting = ticket(s, projects.postdeploy.id)
    const closed = ticket(s, projects.postdeploy.id, { status: 'done' })
    const draft = ticket(s, projects.postdeploy.id, { plannedFor: 'node' } as never)
    const blocker = ticket(s, projects.predeploy.id)
    const res = mark(s, deploy, true, { note: 'went out at noon' })
    expect(deploy).toMatchObject({ status: 'deployed', answeredAt: 't2', note: 'went out at noon', due: [waiting.id] })
    expect(res.due.map((t) => t.key)).toEqual([waiting.key])
    expect(res.openPredeploy.map((t) => t.key)).toEqual([blocker.key])
    expect(deploy.due).not.toContain(closed.id)
    expect(deploy.due).not.toContain(draft.id)
  })

  it('makes nothing due when it did not ship', () => {
    const s = store()
    const { deploy, projects } = open(s, B, A)
    ticket(s, projects.postdeploy.id)
    mark(s, deploy, false)
    expect(deploy).toMatchObject({ status: 'not-shipped', due: [] })
    expect(auditBlocker(s.deploys!, s.tickets, projects.postdeploy.id)).toBeNull()
  })

  it('records another commit when that is what went out, but never the base', () => {
    const s = store()
    const { deploy } = open(s, B, A)
    expect(markDeploy(s, deploy, { deployed: true, head: A.slice(0, 9) }, 't')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/nothing went out/) })
    expect(markDeploy(s, deploy, { deployed: true, head: 'nope' }, 't')).toMatchObject({ ok: false, status: 400 })
    mark(s, deploy, true, { head: C })
    expect(deploy.head).toBe(C)
  })

  it('lets only the newest deploy be answered again', () => {
    const s = store()
    const first = open(s, B, A).deploy
    mark(s, first, true)
    const second = open(s, C).deploy
    expect(markBlocker(first, s.deploys!)).toMatch(/DEP-2 came after/)
    expect(markDeploy(s, first, { deployed: false }, 't')).toMatchObject({ ok: false, status: 409 })
    // The newest, answered, can change its mind.
    mark(s, second, true)
    mark(s, second, false)
    expect(second).toMatchObject({ status: 'not-shipped', due: [] })
  })

  it('keeps a ticket due for the deploy that first made it so', () => {
    const s = store()
    const first = open(s, B, A)
    const old = ticket(s, first.projects.postdeploy.id)
    mark(s, first.deploy, true)
    // Force the next record in (the door would refuse it: `old` is still open).
    s.deploys!.push({ ...first.deploy, id: 'dep2', key: 'DEP-2', base: B, head: C, status: 'pending', due: [], answeredAt: null })
    const later = ticket(s, first.projects.postdeploy.id)
    mark(s, s.deploys![1]!, true)
    expect(s.deploys![1]!.due).toEqual([later.id])
    expect(dueFor(old, s.deploys!)).toBe('DEP-1')
    expect(dueFor(later, s.deploys!)).toBe('DEP-2')
  })
})

describe('what holds the next audit', () => {
  it('is a due ticket still open — not one filed since, closed, or moved out of Post-deploy', () => {
    const s = store()
    const { deploy, projects } = open(s, B, A)
    const due = ticket(s, projects.postdeploy.id)
    const alsoDue = ticket(s, projects.postdeploy.id)
    mark(s, deploy, true)
    const filedSince = ticket(s, projects.postdeploy.id)
    const blocked = auditBlocker(s.deploys!, s.tickets, projects.postdeploy.id)
    expect(blocked).toMatchObject({ failed: 'due', deploy: 'DEP-1', tickets: [due.key, alsoDue.key] })
    expect(openDeploy(s, REPO, { head: C }, 't')).toMatchObject({ ok: false, status: 409, data: { failed: 'due', tickets: [due.key, alsoDue.key] } })
    expect(dueFor(filedSince, s.deploys!)).toBe('')

    due.status = 'done'
    expect(auditBlocker(s.deploys!, s.tickets, projects.postdeploy.id)?.tickets).toEqual([alsoDue.key])
    // Moved into a build: it has been placed, and holds nothing here.
    alsoDue.projectId = 'elsewhere'
    expect(auditBlocker(s.deploys!, s.tickets, projects.postdeploy.id)).toBeNull()
    expect(openDeploy(s, REPO, { head: C }, 't')).toMatchObject({ ok: true, deploy: { key: 'DEP-2', base: B } })
  })

  it('names the unanswered deploy before any due ticket', () => {
    const s = store()
    const { deploy, projects } = open(s, B, A)
    ticket(s, projects.postdeploy.id)
    mark(s, deploy, true)
    s.deploys!.push({ ...deploy, id: 'x', key: 'DEP-2', status: 'pending', due: [] })
    expect(auditBlocker(s.deploys!, s.tickets, projects.postdeploy.id)).toMatchObject({ failed: 'unanswered', deploy: 'DEP-2' })
    expect(pendingDeploy(s.deploys!)?.key).toBe('DEP-2')
    expect(lastDeployed(s.deploys!)?.key).toBe('DEP-1')
  })
})

describe('what the audit writes onto its deploy', () => {
  it('sets the verdict, the report and the tickets it filed, refusing what it cannot find', () => {
    const s = store()
    const { deploy, projects } = open(s, B, A)
    const bug = ticket(s, projects.predeploy.id)
    s.docs.push({ id: 'doc1', key: 'DOC-1' } as never)
    expect(writeDeployFields(s, deploy, { verdict: 'no-ship', summary: ' two blockers ', reportDoc: 'DOC-1', tickets: [bug.key], gateUrl: 'https://example.test/gate' }, 't3')).toBeNull()
    expect(deploy).toMatchObject({ verdict: 'no-ship', summary: 'two blockers', reportDoc: 'DOC-1', tickets: [bug.id], gateUrl: 'https://example.test/gate' })
    expect(writeDeployFields(s, deploy, { tickets: ['TICK-999'] }, 't')).toMatch(/unknown ticket/)
    expect(writeDeployFields(s, deploy, { reportDoc: 'DOC-9' }, 't')).toMatch(/unknown doc/)
    const more = ticket(s, projects.predeploy.id)
    expect(writeDeployFields(s, deploy, { addTickets: [more.key, bug.key] }, 't')).toBeNull()
    expect(deploy.tickets).toEqual([bug.id, more.id])
  })

  it('moves the window only while the deploy is unanswered', () => {
    const s = store()
    const { deploy } = open(s, B, A)
    expect(writeDeployFields(s, deploy, { head: C }, 't')).toBeNull()
    expect(deploy.head).toBe(C)
    expect(writeDeployFields(s, deploy, { head: A }, 't')).toMatch(/window is empty/)
    deploy.head = C
    mark(s, deploy, true)
    expect(writeDeployFields(s, deploy, { head: D }, 't')).toMatch(/no longer moves/)
    expect(writeDeployFields(s, deploy, { head: C, summary: 'late note' }, 't')).toBeNull()
  })
})

describe('what the sessions send back', () => {
  it('keeps an inspection\'s checks and reads its status off them when none is named', () => {
    const s = store()
    const { deploy } = open(s, B, A)
    expect(recordInspection(deploy, {}, 't')).toMatchObject({ ok: false, status: 409 })
    mark(s, deploy, true)
    const res = recordInspection(deploy, { live: B, summary: 'one failed', checks: [{ ticket: 'tick-4', result: 'held', note: 'ok' }, { ticket: 'TICK-5', result: 'failed' }] }, 't4')
    expect(res).toMatchObject({ ok: true, inspection: { status: 'alert', live: B, reportedAt: 't4', running: null } })
    expect(deploy.inspection?.checks.map((c) => [c.ticket, c.result])).toEqual([['TICK-4', 'held'], ['TICK-5', 'failed']])
    expect(inspectionStatusOf(undefined, cleanChecks([{ ticket: 'T', result: 'who knows' }]))).toBe('warn')
    expect(inspectionStatusOf(undefined, [])).toBe('ok')
    expect(inspectionStatusOf('error', [])).toBe('error')
  })

  it('refuses a report from a session other than the one that is out', () => {
    const s = store()
    const { deploy } = open(s, B, A)
    mark(s, deploy, true)
    deploy.inspection = { running: { agent: 'a', paneId: 'p', sessionId: 'live', startedAt: 't3' }, reportedAt: null, sessionId: '', status: '', live: '', summary: '', checks: [] }
    expect(recordInspection(deploy, { session: 'cancelled' }, 't')).toMatchObject({ ok: false, status: 409 })
    expect(deploy.inspection.running?.sessionId).toBe('live')
    // A session is not told its own id: a report naming none is the live one's.
    const unnamed = structuredClone(deploy)
    expect(recordInspection(unnamed, { status: 'ok' }, 't5')).toMatchObject({ ok: true, inspection: { sessionId: 'live', running: null } })
    expect(recordInspection(deploy, { session: 'live', status: 'ok' }, 't5')).toMatchObject({ ok: true, inspection: { status: 'ok', sessionId: 'live', running: null } })
  })

  it('records the release notes by the doc they are', () => {
    const s = store()
    const { deploy } = open(s, B, A)
    mark(s, deploy, true)
    s.docs.push({ id: 'doc7', key: 'DOC-7', documentKey: 'pool-7' } as never)
    expect(recordNotes(s, deploy, {}, 't')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/doc is required/) })
    expect(recordNotes(s, deploy, { doc: 'DOC-8' }, 't')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/unknown doc/) })
    expect(recordNotes(s, deploy, { doc: 'DOC-7', summary: '3 features, 2 fixes' }, 't6')).toMatchObject({ ok: true, notes: { docKey: 'DOC-7', docId: 'doc7', summary: '3 features, 2 fixes', reportedAt: 't6' } })
  })
})

describe('what the Deploys page reads', () => {
  it('counts the standing projects, names what is pending and live, and says whether an audit can start', () => {
    const s = store()
    const empty = deploysSnapshot(s, REPO)
    expect(empty).toMatchObject({ repo: REPO, projects: { predeploy: null, postdeploy: null }, deploys: [], pending: '', live: '', gate: { open: true, blocker: null } })
    // Reading never makes the projects.
    expect(s.projects).toEqual([])

    const { deploy, projects } = open(s, B, A)
    const bug = ticket(s, projects.predeploy.id, { labels: ['afk', 'reproduce'] })
    ticket(s, projects.predeploy.id, { labels: ['hitl'] })
    const due = ticket(s, projects.postdeploy.id)
    writeDeployFields(s, deploy, { tickets: [bug.key] }, 't')
    expect(deploysSnapshot(s, REPO)).toMatchObject({ pending: 'DEP-1', live: '', gate: { open: false, blocker: { failed: 'unanswered' } } })

    mark(s, deploy, true)
    ticket(s, projects.postdeploy.id)
    const snap = deploysSnapshot(s, REPO)
    expect(snap).toMatchObject({ pending: '', live: 'DEP-1', gate: { open: false, blocker: { failed: 'due', tickets: [due.key] } } })
    expect(snap.projects.predeploy).toMatchObject({ key: projects.predeploy.key, open: 2, reproduce: 1, hitl: 1 })
    expect(snap.projects.postdeploy).toMatchObject({ open: 2, due: 1, waiting: 1 })
    const view = deployView(s, deploy)
    expect(view.counts).toEqual({ filed: 1, filedOpen: 1, due: 1, dueOpen: 1 })
    expect(view.filed.map((t) => t.key)).toEqual([bug.key])
    expect(view.dueTickets.map((t) => t.key)).toEqual([due.key])
  })
})

describe('reading a stored deploy', () => {
  it('drops a record with no key, repo or window, and fills the rest', () => {
    expect(coerceDeploy(null)).toBeNull()
    expect(coerceDeploy({ id: 'x', key: 'DEP-1', repo: REPO })).toBeNull()
    expect(coerceDeploy({ id: 'x', key: 'DEP-1', repo: REPO, base: A, head: B, status: 'shipped?', due: ['t1'] })).toMatchObject({
      status: 'pending',
      verdict: '',
      tickets: [],
      // Only a deploy that went out holds due tickets.
      due: [],
      inspection: null,
      notes: null,
    })
    expect(coerceDeploy({ id: 'x', key: 'DEP-1', repo: REPO, base: A, head: B, status: 'deployed', due: ['t1', 3], answeredAt: 't' })).toMatchObject({
      status: 'deployed',
      due: ['t1'],
      answeredAt: 't',
    })
  })
})

describe('folding the old projects in', () => {
  const projects = [
    { id: 'p1', key: 'PROJ-41', title: 'Predeploy audit 3f2a..b7d0', mode: 'predeploy' },
    { id: 'p2', key: 'PROJ-22', title: 'Predeploy audit (old)', mode: 'predeploy', doneAt: 't' },
    { id: 'p3', key: 'PROJ-164', title: 'PROJ-130 follow ups', mode: 'standard' },
    { id: 'p4', key: 'PROJ-82', title: 'Follow ups', mode: 'standard' },
    { id: 'p5', key: 'PROJ-90', title: 'Checkout rebuild', mode: 'standard' },
    { id: 'p6', key: 'PROJ-91', title: 'Follow-ups', mode: 'standard', auto: { enabled: true } },
    { id: 'p7', key: 'PROJ-92', title: 'Post-deploy', mode: 'standard', standing: 'postdeploy' },
  ]
  const t = (id: string, projectId: string, status = 'todo', extra: Record<string, unknown> = {}) => ({ id, key: `TICK-${id}`, status, projectId, labels: ['afk'], ...extra })

  it('knows a follow-ups project by its title, and which project it followed', () => {
    for (const title of ['Follow ups', 'PROJ-7 follow ups', 'follow-ups', 'PROJ-12 Follow Up']) expect(isFollowUpsTitle(title)).toBe(true)
    for (const title of ['Follow ups for checkout', 'Checkout', '', null]) expect(isFollowUpsTitle(title)).toBe(false)
    expect(followUpsOrigin('PROJ-130 follow ups')).toBe('PROJ-130')
    expect(followUpsOrigin('Follow ups')).toBe('')
  })

  it('sends audit boards to Pre-deploy and follow-ups to Post-deploy, leaving done, standing and ordinary projects out', () => {
    const tickets = [t('1', 'p1'), t('2', 'p1', 'in_progress'), t('3', 'p1', 'done'), t('4', 'p3'), t('5', 'p4', 'done'), t('6', 'p5'), t('7', 'p3', 'todo', { plannedFor: 'n' })]
    const plan = foldPlan(projects, tickets, [])
    expect(plan.map((f) => [f.key, f.kind, f.to, f.move, f.stay, f.blocked])).toEqual([
      ['PROJ-41', 'audit', 'predeploy', ['TICK-1', 'TICK-2'], 1, null],
      ['PROJ-82', 'follow-ups', 'postdeploy', [], 1, null],
      ['PROJ-91', 'follow-ups', 'postdeploy', [], 0, 'its run is on'],
      ['PROJ-164', 'follow-ups', 'postdeploy', ['TICK-4'], 0, null],
    ])
  })

  it('leaves a follow-ups project alone, whole, while a ticket is in progress or has a local PR open', () => {
    const inFlight = foldPlan(projects, [t('1', 'p3', 'in_progress'), t('2', 'p3')], [])
    expect(inFlight.find((f) => f.key === 'PROJ-164')?.blocked).toMatch(/TICK-1 is in progress/)
    const withPr = foldPlan(projects, [t('1', 'p3')], [{ ticketId: '1', projectId: 'p3', status: 'open' }])
    expect(withPr.find((f) => f.key === 'PROJ-164')?.blocked).toMatch(/TICK-1 has a local PR open/)
    expect(foldPlan(projects, [t('1', 'p3')], [{ ticketId: '1', projectId: 'p3', status: 'merged' }]).find((f) => f.key === 'PROJ-164')?.blocked).toBeNull()
    expect(foldPlan([{ ...projects[2]!, share: { id: 's' } }], [], [])[0]?.blocked).toMatch(/shared/)
  })

  it('labels a moved ticket with where it came from, and an unproved suspected bug with reproduce', () => {
    const audit = { kind: 'audit' as const, key: 'PROJ-41', title: 'Predeploy audit' }
    expect(foldedLabels(['afk', 'predeploy'], audit)).toEqual(['afk', 'predeploy', 'reproduce', 'from:PROJ-41'])
    expect(foldedLabels(['afk', 'predeploy:reproduced'], audit)).toEqual(['afk', 'predeploy:reproduced', 'from:PROJ-41'])
    expect(foldedLabels(['hitl'], audit)).toEqual(['hitl', 'from:PROJ-41'])
    expect(foldedLabels(['afk'], { kind: 'follow-ups', key: 'PROJ-164', title: 'PROJ-130 follow ups' })).toEqual(['afk', 'from:PROJ-130'])
    expect(foldedLabels(['afk', 'from:PROJ-82'], { kind: 'follow-ups', key: 'PROJ-82', title: 'Follow ups' })).toEqual(['afk', 'from:PROJ-82'])
  })

  it('moves the open tickets, marks the emptied project done, and is a no-op the second time', () => {
    const s = store()
    s.counters.project = 200
    const board = { id: 'p1', key: 'PROJ-41', title: 'Predeploy audit', description: 'One run.', mode: 'predeploy', repo: REPO, doneAt: null, createdAt: 't0' }
    const follow = { id: 'p3', key: 'PROJ-164', title: 'PROJ-130 follow ups', description: '', mode: 'standard', repo: REPO, doneAt: null, createdAt: 't0' }
    const busy = { id: 'p6', key: 'PROJ-91', title: 'Follow ups', description: '', mode: 'standard', repo: REPO, doneAt: null, createdAt: 't0', auto: { enabled: true } }
    const other = { id: 'p9', key: 'PROJ-9', title: 'Follow ups', description: '', mode: 'standard', repo: '/code/other', doneAt: null, createdAt: 't0' }
    s.projects.push(board as never, follow as never, busy as never, other as never)
    const suspected = ticket(s, 'p1', { labels: ['afk', 'predeploy'] })
    const record = ticket(s, 'p1', { status: 'done' })
    const leftover = ticket(s, 'p3', { branch: 'tick-9-old' } as never)
    const held = ticket(s, 'p6')
    const elsewhere = ticket(s, 'p9')

    const res = foldIn(s, REPO, undefined, '2026-12-22T10:00:00.000Z')
    const pre = s.projects.find((p) => p.standing === 'predeploy')!
    const post = s.projects.find((p) => p.standing === 'postdeploy')!
    expect(res.folded).toEqual([
      { project: 'PROJ-41', to: 'predeploy', into: pre.key, moved: [suspected.key] },
      { project: 'PROJ-164', to: 'postdeploy', into: post.key, moved: [leftover.key] },
    ])
    expect(res.skipped).toEqual([{ project: 'PROJ-91', why: 'its run is on' }])
    expect(suspected).toMatchObject({ projectId: pre.id, labels: ['afk', 'predeploy', 'reproduce', 'from:PROJ-41'] })
    expect(leftover).toMatchObject({ projectId: post.id, labels: ['afk', 'from:PROJ-130'], branch: '' })
    expect(record.projectId).toBe('p1')
    expect(held.projectId).toBe('p6')
    expect(elsewhere.projectId).toBe('p9')
    expect(board).toMatchObject({ doneAt: '2026-12-22T10:00:00.000Z', description: expect.stringContaining(`Folded into ${pre.key} (Pre-deploy) on 2026-12-22: 1 open ticket moved (${suspected.key}).`) })
    expect(follow.doneAt).toBe('2026-12-22T10:00:00.000Z')
    expect(busy.doneAt).toBeNull()

    const again = foldIn(s, REPO, undefined, 'later')
    expect(again.folded).toEqual([])
    expect(again.skipped).toEqual([{ project: 'PROJ-91', why: 'its run is on' }])
  })

  it('folds only the projects named when some are', () => {
    const s = store()
    s.projects.push(
      { id: 'p1', key: 'PROJ-41', title: 'Audit', description: '', mode: 'predeploy', repo: REPO, doneAt: null, createdAt: 't0' } as never,
      { id: 'p3', key: 'PROJ-164', title: 'Follow ups', description: '', mode: 'standard', repo: REPO, doneAt: null, createdAt: 't0' } as never,
    )
    const res = foldIn(s, REPO, ['PROJ-164'], 't')
    expect(res.folded.map((f) => f.project)).toEqual(['PROJ-164'])
    expect(s.projects.find((p) => p.key === 'PROJ-41')?.doneAt).toBeNull()
  })
})

describe('the release notes\' raw material', () => {
  it('reads the PR a commit merged off its subject', () => {
    expect(prNumberOf('Merge pull request #64 from acme/proj/PROJ-155-gate-health')).toBe(64)
    expect(prNumberOf('Gate health: flaky tests recorded (#63)')).toBe(63)
    expect(prNumberOf('allow research to run')).toBeNull()
    expect(mergedBranchOf('Merge pull request #64 from acme/proj/PROJ-155-gate-health')).toBe('proj/PROJ-155-gate-health')
    expect(mergedBranchOf('Gate health (#63)')).toBe('')
  })

  it('credits a project\'s finished tickets to the merge that shipped them', () => {
    const tickets = [
      { key: 'A', status: 'done', completedAt: '2026-12-01T00:00:00Z' },
      { key: 'B', status: 'merged', completedAt: '2026-12-10T00:00:00Z' },
      { key: 'C', status: 'done', completedAt: '2026-12-20T00:00:00Z' },
      { key: 'D', status: 'todo', completedAt: null },
      { key: 'E', status: 'done', completedAt: null },
    ]
    expect(ticketsShippedBy(tickets, '2026-12-15T00:00:00Z', '2026-12-05T00:00:00Z').map((t) => t.key)).toEqual(['B', 'E'])
    expect(ticketsShippedBy(tickets, '2026-12-15T00:00:00Z').map((t) => t.key)).toEqual(['A', 'B', 'E'])
    expect(ticketsShippedBy(tickets, '').map((t) => t.key)).toEqual(['A', 'B', 'C', 'E'])
  })
})

describe('the two sessions a deploy starts', () => {
  it('hands each its skill, the deploy and its window', () => {
    const input = { codebase: { path: REPO }, deploy: { key: 'DEP-4', base: A, head: B }, project: { key: 'PROJ-2', title: 'Post-deploy' } }
    const inspect = resolveDeployPrompt('deploy:inspect', input, {})
    const notes = resolveDeployPrompt('deploy:notes', input, {})
    expect(inspect.startsWith('/jdeploy-inspect DEP-4')).toBe(true)
    expect(notes.startsWith('/jrelease-notes DEP-4')).toBe(true)
    for (const text of [inspect, notes]) {
      expect(text).not.toMatch(/\{deploy/)
      expect(text).toContain('aaaaaaa..bbbbbbb')
    }
    // A codebase's own wording wins over the built-in.
    expect(resolveDeployPrompt('deploy:notes', { ...input, codebase: { path: REPO, prompts: { 'deploy:notes': 'notes for {deployKey}' } } }, {})).toBe('notes for DEP-4')
  })
})
