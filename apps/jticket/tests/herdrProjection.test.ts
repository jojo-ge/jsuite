import { describe, expect, it } from 'vitest'
import type { LocalPr, Project, Ticket } from '../app/composables/useTracker'
import { newAutoLoop, type AutoLoop } from '../app/utils/autoLoop'
import { mirrorFromSnapshot } from '../app/utils/herdrMirror'
import { projectRun, type ProjectRun } from '../app/utils/projectRuns'
import {
  agentSession,
  AGENT_VIEWS,
  clip,
  coerceLinks,
  emptyLinks,
  HERDR_TEXT_MAX,
  HERDR_TOKEN_NAME,
  HERDR_TOKENS_MAX,
  herdrProjection,
  inboxRows,
  joinMirror,
  nextView,
  nextWaitingPane,
  PANE_TOKENS,
  paneClearReport,
  paneReport,
  untrackedPanes,
  WORKSPACE_TOKENS,
  workspaceReport,
  type HerdrLinks,
  type LedgerRow,
} from '../app/utils/herdrProjection'

// herdr ⇄ jTicket's pure part (DOC-92): the join on the claude session id,
// and what jTicket tells herdr to show.

const AT = '2026-12-02T10:00:00.000Z'

const ticket = (key: string, over: Partial<Ticket> = {}): Ticket => ({
  id: key.toLowerCase(), key, title: `Do ${key}`, description: '', acceptanceCriteria: [], type: 'task', status: 'in_progress', projectId: 'p1',
  assignee: '', labels: ['afk'], resolution: '', blockedBy: [], comments: [], branch: '', prompt: '', promptMode: '', completedAt: null,
  pickedUpAt: AT, origin: '', owner: '', transfer: '', transferAt: '', createdAt: AT, updatedAt: AT, ...over,
})
const project = (over: Partial<Project> = {}): Project => ({
  id: 'p1', key: 'PROJ-1', title: 'Solo seasons', description: '', mode: 'standard', repo: '/code/app', integrationBranch: 'proj/PROJ-1', integrationBase: '',
  starred: false, position: 0, hidden: false, share: null, prompts: {}, createdAt: AT, updatedAt: AT, ...over,
})
const pr = (over: Partial<LocalPr> = {}): LocalPr => ({
  id: 'pr1', key: 'PR-9', title: 'x', description: '', ticketId: 'tick-7', projectId: 'p1', headBranch: 'h', baseBranch: 'b', status: 'open',
  conflictFiles: [], mergeCommit: '', mergeParent: '', mergedAt: null, createdAt: AT, updatedAt: AT, ...over,
})
const row = (id: string, over: Partial<LedgerRow> = {}): LedgerRow => ({ id, role: 'implement', ticketKey: 'TICK-7', tickets: ['TICK-7'], projectKey: 'PROJ-1', dispatchedAt: AT, ...over })

const mirror = (panes: any[], workspaces: any[] = [{ workspace_id: 'w1', label: 'Solo seasons', number: 1 }]) =>
  mirrorFromSnapshot('jticket', { snapshot: { workspaces, tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1', label: 'PROJ-1' }], panes, agents: [] } })
const claudePane = (pane_id: string, over: any = {}) => ({ pane_id, workspace_id: 'w1', tab_id: 'w1:t1', agent: 'claude', name: pane_id, agent_status: 'working', cwd: '/code/app', ...over })

const links = (over: Partial<HerdrLinks> = {}): HerdrLinks => ({ ...emptyLinks(), ...over })

describe('the join', () => {
  const ledger = new Map([['S1', row('S1')]])

  it("trusts herdr's agent_session first, then jTicket's session token, then the dispatch record", () => {
    const m = mirror([
      claudePane('w1:p1', { agent_session: { kind: 'id', value: 'S1' } }),
      claudePane('w1:p2', { tokens: { session: 'S1' } }),
      claudePane('w1:p3'),
      claudePane('w1:p4'),
    ])
    const j = joinMirror(m, ledger, links({ panes: { S1: { session: 'jticket', paneId: 'w1:p3', at: AT } } }))
    expect(j.map((x) => [x.pane.paneId, x.sessionId, x.tracked, x.ticketKey])).toEqual([
      ['w1:p1', 'S1', true, 'TICK-7'],
      ['w1:p2', 'S1', true, 'TICK-7'],
      ['w1:p3', 'S1', true, 'TICK-7'],
      ['w1:p4', '', false, ''],
    ])
  })

  it('a dispatch record in another herdr session does not claim this pane', () => {
    const j = joinMirror(mirror([claudePane('w1:p3')]), ledger, links({ panes: { S1: { session: 'default', paneId: 'w1:p3', at: AT } } }))
    expect(j[0]?.tracked).toBe(false)
  })

  it('an adopted pane is tracked without a ledger row', () => {
    const j = joinMirror(mirror([claudePane('w1:p4')]), new Map(), links({ adopted: { 'jticket/w1:p4': { projectKey: 'PROJ-1', ticketKey: '', sessionId: '', at: AT } } }))
    expect(j[0]).toMatchObject({ tracked: true, adopted: true, projectKey: 'PROJ-1' })
  })

  it("a ticket's agent is the session its pane holds now, else the last one dispatched under its name", () => {
    const rows = new Map([
      ['OLD', row('OLD', { agent: 'tick-7' })],
      ['NEW', row('NEW', { agent: 'tick-7', dispatchedAt: '2026-12-02T11:00:00.000Z' })],
      ['ELSE', row('ELSE', { agent: 'tick-7', ticketKey: 'TICK-8', tickets: ['TICK-8'], dispatchedAt: '2026-12-02T12:00:00.000Z' })],
    ])
    const panes = (p: any[]) => joinMirror(mirror(p), rows, links())
    expect(agentSession('tick-7', 'TICK-7', panes([claudePane('w1:p1', { name: 'tick-7', agent_session: { kind: 'id', value: 'CLEARED' } })]), rows)).toBe('CLEARED')
    // A pane that doesn't say which session it holds: unknown, never a guess at an older one.
    expect(agentSession('tick-7', 'TICK-7', panes([claudePane('w1:p1', { name: 'tick-7' })]), rows)).toBe('')
    expect(agentSession('tick-7', 'TICK-7', [], rows)).toBe('NEW')
    expect(agentSession('tick-9', 'TICK-9', [], rows)).toBe('')
  })

  it('untracked lists claude panes jTicket neither dispatched nor adopted, minus the ignored', () => {
    const m = mirror([claudePane('w1:p1', { tokens: { session: 'S1' } }), claudePane('w1:p2', { agent_session: { kind: 'id', value: 'HAND' } }), claudePane('w1:p3'), { pane_id: 'w1:p9', workspace_id: 'w1', tab_id: 'w1:t1' }])
    expect(untrackedPanes(m, ledger, links()).map((u) => u.paneId)).toEqual(['w1:p2', 'w1:p3'])
    expect(untrackedPanes(m, ledger, links({ ignored: ['HAND', 'jticket/w1:p3'] }))).toEqual([])
  })

  it('coerceLinks survives a broken file', () => {
    expect(coerceLinks(null)).toEqual(emptyLinks())
    expect(coerceLinks({ ignored: ['a', 3], panes: [] })).toEqual({ ...emptyLinks(), ignored: ['a'] })
  })
})

describe('the projection', () => {
  const t7 = ticket('TICK-7', { title: 'Bridge herdr events into jTicket' })
  const p1 = project()
  const base = () => ({
    ledger: new Map([['S1', row('S1')], ['S2', row('S2', { role: 'merge', ticketKey: '', tickets: [] })]]),
    projects: [p1],
    tickets: [t7, ticket('TICK-8', { status: 'done' })],
    prs: [pr()],
    runs: new Map<string, ProjectRun>(),
  })

  it("describes a ticket session's pane in jTicket's words", () => {
    const m = mirror([claudePane('w1:p1', { tokens: { session: 'S1' } })])
    const out = herdrProjection({ ...base(), mirror: m, links: links() })
    expect(out.panes['w1:p1']).toEqual({
      title: 'TICK-7 · Bridge herdr events into jTicket',
      display_agent: 'claude · implement',
      state_labels: { working: 'implementing', blocked: 'asking you', idle: 'stopped — ticket still open', done: 'stopped — ticket still open' },
      tokens: { ticket: 'TICK-7', project: 'PROJ-1', role: 'implement', tstatus: 'in progress', pr: 'PR-9', run: null, needs: null, session: 'S1' },
    })
  })

  it('a finished ticket reads as finished with its PR; a blocked pane needs you', () => {
    const m = mirror([claudePane('w1:p1', { tokens: { session: 'S1' }, agent_status: 'blocked' })])
    const b = base()
    b.tickets[0] = { ...t7, status: 'done' }
    b.prs = [pr({ status: 'merged' })]
    const meta = herdrProjection({ ...b, mirror: m, links: links() }).panes['w1:p1']!
    expect(meta.state_labels.idle).toBe('finished · PR-9 ✓')
    expect(meta.tokens.needs).toBe('asking you')
  })

  it('a project job pane is titled by its project and role', () => {
    const m = mirror([claudePane('w1:p2', { tokens: { session: 'S2' } })])
    const meta = herdrProjection({ ...base(), mirror: m, links: links() }).panes['w1:p2']!
    expect(meta.title).toBe('PROJ-1 · merge · Solo seasons')
    expect(meta.state_labels.working).toBe('merging')
    expect(meta.tokens.ticket).toBeNull()
  })

  it('leaves panes jTicket does not track alone', () => {
    const m = mirror([claudePane('w1:p5')])
    expect(herdrProjection({ ...base(), mirror: m, links: links() }).panes).toEqual({})
  })

  it("gives a linked workspace the project's tokens, and owes a rename only for a workspace jTicket created", () => {
    const m = mirror([claudePane('w1:p1', { tokens: { session: 'S1' }, agent_status: 'blocked' })], [{ workspace_id: 'w1', label: 'Old title', number: 1 }])
    const linked = (created: boolean) => links({ workspaces: { 'PROJ-1': { session: 'jticket', workspaceId: 'w1', label: 'Old title', created, at: AT } } })
    const out = herdrProjection({ ...base(), mirror: m, links: linked(true) })
    expect(out.workspaces.w1?.tokens).toEqual({ project: 'PROJ-1', ptype: 'Build', phase: 'idle', progress: '1/2', waiting: '1 needs you', rollup: null, codebase: 'app' })
    expect(out.renames).toEqual([{ workspaceId: 'w1', label: 'Solo seasons' }])
    expect(herdrProjection({ ...base(), mirror: m, links: linked(false) }).renames).toEqual([])
  })

  it("reads a run's phase onto the workspace and its panes", () => {
    const auto: AutoLoop = { ...newAutoLoop(AT), enabled: true, phase: 'merging', loop: 2 }
    const p = project({ auto })
    const run = projectRun(p, [t7], [])!
    const m = mirror([claudePane('w1:p1', { tokens: { session: 'S1' } })])
    const out = herdrProjection({ ...base(), projects: [p], runs: new Map([['p1', run]]), mirror: m, links: links({ workspaces: { 'PROJ-1': { session: 'jticket', workspaceId: 'w1', label: 'Solo seasons', created: true, at: AT } } }) })
    expect(out.workspaces.w1?.tokens.phase).toContain('Merging')
    expect(out.panes['w1:p1']?.tokens.run).toContain('Merging')
  })

  it("keeps within herdr's limits", () => {
    const long = ticket('TICK-7', { title: 'x'.repeat(300) })
    const m = mirror([claudePane('w1:p1', { tokens: { session: 'S1' } })])
    const meta = herdrProjection({ ...base(), tickets: [long], mirror: m, links: links() }).panes['w1:p1']!
    expect(Array.from(meta.title).length).toBe(HERDR_TEXT_MAX)
    for (const v of [meta.display_agent, ...Object.values(meta.state_labels)]) expect(Array.from(v).length).toBeLessThanOrEqual(HERDR_TEXT_MAX)
    expect(Object.keys(meta.tokens).length).toBeLessThanOrEqual(HERDR_TOKENS_MAX)
    for (const k of [...PANE_TOKENS, ...WORKSPACE_TOKENS]) expect(k).toMatch(HERDR_TOKEN_NAME)
    expect(clip('a   b')).toBe('a b')
  })
})

describe('diffing what was sent', () => {
  const meta = { title: 't', display_agent: 'd', state_labels: {}, tokens: { ticket: 'TICK-1' } }
  it('sends nothing unchanged unless forced', () => {
    expect(paneReport('p', meta, meta)).toBeNull()
    expect(paneReport('p', meta, meta, true)).toMatchObject({ pane_id: 'p', source: 'plugin:jticket', ttl_ms: 86_400_000 })
    expect(paneReport('p', meta, undefined)).not.toBeNull()
    expect(workspaceReport('w', { tokens: {} }, { tokens: {} })).toBeNull()
  })
  it('clearing names every token jTicket owns', () => {
    expect(Object.keys(paneClearReport('p').tokens).sort()).toEqual([...PANE_TOKENS].sort())
  })
})

describe('views', () => {
  it('cycle all → needs → project → jticket → all', () => {
    expect(['all', 'needs', 'project', 'jticket'].map((id) => nextView(id).id)).toEqual(['needs', 'project', 'jticket', 'all'])
    expect(nextView('bogus').id).toBe('all')
    expect(AGENT_VIEWS[0]?.params).toBeNull()
  })
})

describe('the inbox', () => {
  it('lists asking panes, then runs that need you, with only the Running page buttons', () => {
    const t9 = ticket('TICK-9', { labels: ['hitl'], status: 'todo', pickedUpAt: null })
    const p = project({ auto: { ...newAutoLoop(AT), enabled: true, phase: 'implementing' } })
    const run = projectRun(p, [t9], [])!
    const m = mirror([claudePane('w1:p1', { tokens: { session: 'S1' }, agent_status: 'blocked' })])
    const joined = joinMirror(m, new Map([['S1', row('S1')]]), links())
    const rows = inboxRows({ joined, runs: [run], tickets: [ticket('TICK-7'), t9] })
    expect(rows[0]).toMatchObject({ kind: 'asking', paneId: 'w1:p1', actions: [{ id: 'focus' }, { id: 'open' }] })
    if (run.needsYou) expect(rows.slice(1).every((r) => r.actions.every((a) => ['continue', 'retry', 'launch', 'unpause', 'open', 'dismiss', 'stop'].includes(a.id)))).toBe(true)
  })

  it('next-waiting cycles through the panes in this session, wrapping', () => {
    const r = (paneId: string, session = 'jticket') => ({ id: paneId, kind: 'asking' as const, project: null, ticket: null, title: paneId, why: '', since: '', session, paneId, workspaceId: 'w1', actions: [] })
    const rows = [r('a'), r('b'), r('c', 'default'), { ...r(''), paneId: '' }]
    expect(nextWaitingPane(rows, 'jticket', '')?.paneId).toBe('a')
    expect(nextWaitingPane(rows, 'jticket', 'a')?.paneId).toBe('b')
    expect(nextWaitingPane(rows, 'jticket', 'b')?.paneId).toBe('a')
    expect(nextWaitingPane(rows, 'nowhere', '')).toBeNull()
  })
})
