// System notifications: what two saves of the store, or a poll of herdr's
// agents, are worth telling the human (app/utils/notifications.ts).
import { describe, expect, it } from 'vitest'
import { newAutoLoop, type AutoLoop } from '../app/utils/autoLoop'
import { LOGO_MARKS, findLogo, logoAppIcon } from '../app/utils/logos'
import {
  AGENT_WAIT_POLLS,
  agentNotice,
  agentWaits,
  cleanNotificationSettings,
  DEFAULT_NOTIFICATION_SETTINGS,
  noticeSnapshot,
  noticesFor,
  storeEvents,
  type AgentWatch,
  type SnapshotProjectInput,
  type SnapshotTicketInput,
} from '../app/utils/notifications'

const AT = '2026-11-21T10:00:00.000Z'
const on = (patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, ...patch })
const project = (patch: Partial<SnapshotProjectInput> = {}): SnapshotProjectInput => ({ id: 'p1', key: 'PROJ-1', title: 'Rebrand', auto: null, share: null, ...patch })
const ticket = (n: number, patch: Partial<SnapshotTicketInput> = {}): SnapshotTicketInput => ({
  id: `t${n}`,
  key: `TICK-${n}`,
  title: `Ticket ${n}`,
  projectId: 'p1',
  status: 'todo',
  labels: ['afk'],
  pickedUpAt: null,
  ...patch,
})

/** The events between two states of one project and its tickets. */
function events(before: { auto?: AutoLoop | null; tickets: SnapshotTicketInput[] }, after: { auto?: AutoLoop | null; tickets: SnapshotTicketInput[] }) {
  return storeEvents(noticeSnapshot([project({ auto: before.auto ?? null })], before.tickets), noticeSnapshot([project({ auto: after.auto ?? null })], after.tickets))
}
const kinds = (...args: Parameters<typeof events>) => events(...args).map((e) => `${e.kind}:${e.ticketKey}`)

describe('storeEvents — tickets', () => {
  it('says nothing when nothing changed', () => {
    const tickets = [ticket(1), ticket(2, { status: 'in_progress', pickedUpAt: AT }), ticket(3, { status: 'done' })]
    expect(events({ tickets }, { tickets })).toEqual([])
  })

  it('a ticket starts once: on its dispatch stamp or its move to in progress, whichever comes first', () => {
    const picked = ticket(1, { pickedUpAt: AT })
    expect(kinds({ tickets: [ticket(1)] }, { tickets: [picked] })).toEqual(['ticket-started:TICK-1'])
    expect(kinds({ tickets: [picked] }, { tickets: [{ ...picked, status: 'in_progress' }] })).toEqual([])
    expect(kinds({ tickets: [ticket(1)] }, { tickets: [ticket(1, { status: 'in_progress' })] })).toEqual(['ticket-started:TICK-1'])
  })

  it('a ticket finishes when it is marked done — a merge afterwards is not a second finish', () => {
    const going = ticket(1, { status: 'in_progress', pickedUpAt: AT })
    expect(kinds({ tickets: [going] }, { tickets: [{ ...going, status: 'done' }] })).toEqual(['ticket-finished:TICK-1'])
    expect(kinds({ tickets: [{ ...going, status: 'done' }] }, { tickets: [{ ...going, status: 'merged' }] })).toEqual([])
    // Straight from todo to done: it finished, and never separately "started".
    expect(kinds({ tickets: [ticket(1)] }, { tickets: [ticket(1, { status: 'done' })] })).toEqual(['ticket-finished:TICK-1'])
  })

  it('names the ticket and its project', () => {
    expect(events({ tickets: [ticket(1)] }, { tickets: [ticket(1, { pickedUpAt: AT })] })).toEqual([
      { kind: 'ticket-started', projectKey: 'PROJ-1', projectTitle: 'Rebrand', ticketKey: 'TICK-1', ticketTitle: 'Ticket 1', reason: '', detail: '' },
    ])
    expect(events({ tickets: [ticket(1, { projectId: null })] }, { tickets: [ticket(1, { projectId: null, status: 'done' })] })[0]).toMatchObject({ projectKey: '', projectTitle: '' })
  })

  it('a ticket that arrives already started or finished (an import, a pull) is not news', () => {
    expect(events({ tickets: [] }, { tickets: [ticket(1, { status: 'in_progress', pickedUpAt: AT }), ticket(2, { status: 'done' })] })).toEqual([])
  })
})

describe('storeEvents — runs', () => {
  /** AFK work behind TICK-2 and TICK-3 — what makes a run wait on them (hitlHoldsRun). */
  const waits = ticket(9, { blockedBy: ['t2', 't3'] })

  it('says nothing of a HITL ticket the run goes past: nothing is blocked by it', () => {
    const tickets = [ticket(1), ticket(2, { labels: ['hitl'] })]
    expect(kinds({ auto: on(), tickets }, { auto: on({ phase: 'implementing', tickets: ['TICK-1', 'TICK-2'] }), tickets })).toEqual([])
  })

  it('tells of each HITL ticket a phase starts waiting on, once', () => {
    const tickets = [ticket(1), ticket(2, { labels: ['hitl'] }), ticket(3, { labels: ['hitl'] }), waits]
    const idle = on()
    const implementing = on({ phase: 'implementing', tickets: ['TICK-1', 'TICK-2'] })
    expect(kinds({ auto: idle, tickets }, { auto: implementing, tickets })).toEqual(['ticket-waiting:TICK-2'])
    expect(kinds({ auto: implementing, tickets }, { auto: { ...implementing, loop: 2 }, tickets })).toEqual([])
    // Another HITL ticket joins the phase: only that one is new.
    expect(kinds({ auto: implementing, tickets }, { auto: { ...implementing, tickets: ['TICK-1', 'TICK-2', 'TICK-3'] }, tickets })).toEqual(['ticket-waiting:TICK-3'])
  })

  it('tells once when the run comes to stand still on HITL tickets, and again when one joins', () => {
    const tickets = [ticket(1), ticket(2, { labels: ['hitl'] }), ticket(3, { labels: ['hitl'] }), waits]
    const implementing = on({ phase: 'implementing', tickets: ['TICK-1', 'TICK-2', 'TICK-3'] })
    const still = { ...implementing, hitlWait: { tickets: ['TICK-2'], since: AT } }
    expect(events({ auto: implementing, tickets }, { auto: still, tickets }).filter((e) => e.kind === 'hitl-waiting')).toMatchObject([{ kind: 'hitl-waiting', projectKey: 'PROJ-1', tickets: ['TICK-2'] }])
    expect(kinds({ auto: still, tickets }, { auto: { ...still, loop: 2 }, tickets })).toEqual([])
    expect(kinds({ auto: still, tickets }, { auto: { ...still, hitlWait: { tickets: ['TICK-2', 'TICK-3'], since: AT } }, tickets })).toEqual(['hitl-waiting:'])
  })

  it('a step that opens on HITL tickets alone is told once, as the standstill — not ticket by ticket first', () => {
    const tickets = [ticket(1, { status: 'done' }), ticket(2, { labels: ['hitl'] }), waits]
    const entered = on({ phase: 'implementing', tickets: ['TICK-1', 'TICK-2'] })
    expect(kinds({ auto: on(), tickets }, { auto: entered, tickets })).toEqual([])
    expect(kinds({ auto: entered, tickets }, { auto: { ...entered, hitlWait: { tickets: ['TICK-2'], since: AT } }, tickets })).toEqual(['hitl-waiting:'])
  })

  // A queue run never records a standstill (hitlStandstill is [] for it), so its waits are told ticket by ticket.
  it('a Figure-out queue whose last open ticket is held after its session went says that ticket needs you', () => {
    const tickets = [ticket(1, { title: 'Figure out: auth', labels: ['hitl'], status: 'done' }), ticket(2, { title: 'Figure out: billing', labels: ['hitl'] })]
    const plan = (auto: AutoLoop) => noticeSnapshot([project({ mode: 'plan', auto })], tickets)
    const queue = on({ phase: 'implementing', queue: 'figure-out', tickets: ['TICK-1', 'TICK-2'] })
    const held = { ...queue, gated: ['TICK-2'] }
    expect(storeEvents(plan(queue), plan(held)).map((e) => `${e.kind}:${e.ticketKey}`)).toEqual(['ticket-waiting:TICK-2'])
  })

  it('a research run left with HITL tickets only says each needs you', () => {
    const tickets = [ticket(1, { status: 'done', labels: [] }), ticket(2, { labels: ['hitl'] }), ticket(3, { labels: ['hitl'] })]
    const research = (auto: AutoLoop | null) => noticeSnapshot([project({ mode: 'research', auto })], tickets)
    // The run's set is frozen at the press: started over HITL tickets only, it never moves without the human.
    const run = on({ phase: 'implementing', queue: 'research', tickets: ['TICK-1', 'TICK-2', 'TICK-3'] })
    expect(storeEvents(research(null), research(run)).map((e) => `${e.kind}:${e.ticketKey}`)).toEqual(['ticket-waiting:TICK-2', 'ticket-waiting:TICK-3'])
  })

  it('an implement step whose only open HITL tickets are paused by hand still says they need you', () => {
    const tickets = [ticket(1, { status: 'done' }), ticket(2, { labels: ['hitl', 'paused'] }), ticket(3, { labels: ['hitl'] }), waits]
    const entered = on({ phase: 'implementing', tickets: ['TICK-1', 'TICK-2', 'TICK-3'] })
    // TICK-3 is the standstill the engine records (told as hitl-waiting); TICK-2, paused by hand, is not in it.
    expect(kinds({ auto: on(), tickets }, { auto: entered, tickets })).toEqual(['ticket-waiting:TICK-2'])
    const pausedOnly = [ticket(1, { status: 'done' }), ticket(2, { labels: ['hitl', 'paused'] })]
    expect(kinds({ auto: on(), tickets: pausedOnly }, { auto: { ...entered, tickets: ['TICK-1', 'TICK-2'] }, tickets: pausedOnly })).toEqual(['ticket-waiting:TICK-2'])
  })

  // The step took TICK-5 in for the HITL ticket TICK-8, which holds TICK-9. This side of the share is the creator.
  describe('a step that took a ticket in for a HITL ticket, on a shared project (TICK-2161)', () => {
    const auto = on({ phase: 'implementing', tickets: ['TICK-8', 'TICK-5'], takenIn: { 'TICK-5': ['TICK-8'] } })
    const snap = (takenIn: Partial<SnapshotTicketInput>, share: SnapshotProjectInput['share'] = { side: 'creator' }, patch: Partial<AutoLoop> = {}) =>
      noticeSnapshot(
        [project({ auto: { ...auto, ...patch }, share })],
        [ticket(1), ticket(5, { owner: 'creator', ...takenIn }), ticket(8, { labels: ['hitl'], blockedBy: ['t5'], owner: 'creator' }), ticket(9, { blockedBy: ['t8'], owner: 'creator' })],
      )
    const told = (before: ReturnType<typeof snap>, after: ReturnType<typeof snap>) => storeEvents(before, after).map((e) => `${e.kind}:${e.ticketKey}`)

    it('waits on the HITL ticket once the ticket taken in is the peer\'s or on its way there', () => {
      expect(snap({ owner: 'importer' }).projects[0]!.wait).toEqual(['TICK-8'])
      expect(snap({ transfer: 'pending' }).projects[0]!.wait).toEqual(['TICK-8'])
    })

    it('tells the wait once: as the standstill the engine records a tick later, or at once beside work that can still start', () => {
      const share = { side: 'creator' }
      const theirs = { owner: 'importer' }
      const still = { hitlWait: { tickets: ['TICK-8'], since: AT } }
      expect(told(snap({}), snap(theirs))).toEqual([])
      expect(told(snap(theirs), snap(theirs, share, still))).toEqual(['hitl-waiting:'])
      // TICK-1 of the same step is free: the run doesn't stand still, so the ticket itself is told.
      const beside = { tickets: ['TICK-8', 'TICK-5', 'TICK-1'] }
      expect(told(snap({}, share, beside), snap(theirs, share, beside))).toEqual(['ticket-waiting:TICK-8'])
    })

    // TICK-1 of the step waits behind TICK-4, which no step holds: the engine takes TICK-4 in on its next tick instead of standing still.
    it('tells a wait kept back for a standstill that never came, once the run is seen to move', () => {
      const tickets = (four: Partial<SnapshotTicketInput> = {}) => [ticket(1, { blockedBy: ['t4'] }), ticket(4, four), ticket(8, { labels: ['hitl'] }), ticket(9, { blockedBy: ['t8'] })]
      const entered = on({ phase: 'implementing', tickets: ['TICK-8', 'TICK-1'] })
      const took = { ...entered, tickets: ['TICK-8', 'TICK-1', 'TICK-4'], takenIn: { 'TICK-4': ['TICK-1'] } }
      const going = { auto: { ...took, dispatched: { 'TICK-4': AT } }, tickets: tickets({ status: 'in_progress', assignee: 'claude', pickedUpAt: AT }) }
      expect(kinds({ auto: on(), tickets: tickets() }, { auto: entered, tickets: tickets() })).toEqual([])
      expect(kinds({ auto: entered, tickets: tickets() }, { auto: took, tickets: tickets() })).toEqual(['ticket-waiting:TICK-8'])
      expect(kinds({ auto: took, tickets: tickets() }, going)).toEqual(['ticket-started:TICK-4'])
      // One the engine did record was told then: not again when the run moves on.
      const stood = { ...entered, hitlWait: { tickets: ['TICK-8'], since: AT } }
      expect(kinds({ auto: stood, tickets: tickets() }, { auto: took, tickets: tickets() })).toEqual([])
    })

    it('waits on it too once somebody claimed the ticket taken in before the run started it', () => {
      expect(snap({ owner: '', assignee: 'Sam' }, null).projects[0]!.wait).toEqual(['TICK-8'])
    })

    it('waits on nothing while that ticket is this side\'s to start, or in work', () => {
      expect(snap({}).projects[0]!.wait).toEqual([])
      expect(snap({ owner: '' }, null).projects[0]!.wait).toEqual([])
      expect(snap({ status: 'in_progress', assignee: 'claude' }).projects[0]!.wait).toEqual([])
    })
  })

  it('a gate is told when the run reaches it', () => {
    const before = on({ phase: 'merging' })
    const gate = on({ phase: 'gate' })
    expect(events({ auto: before, tickets: [] }, { auto: gate, tickets: [] })).toMatchObject([{ kind: 'gate', projectKey: 'PROJ-1', ticketKey: '' }])
    expect(events({ auto: gate, tickets: [] }, { auto: { ...gate, loop: 2 }, tickets: [] })).toEqual([])
  })

  it('a pause is told with its detail, and again when it becomes another pause', () => {
    const running = on({ phase: 'merging' })
    const paused = on({ phase: 'merging', paused: { reason: 'merge-incomplete', detail: 'PR-4: conflict', at: AT } })
    expect(events({ auto: running, tickets: [] }, { auto: paused, tickets: [] })).toMatchObject([{ kind: 'paused', reason: 'merge-incomplete', detail: 'PR-4: conflict' }])
    expect(events({ auto: paused, tickets: [] }, { auto: paused, tickets: [] })).toEqual([])
    const other = on({ phase: 'merging', paused: { reason: 'merge-incomplete', detail: 'PR-5: conflict', at: AT } })
    expect(events({ auto: paused, tickets: [] }, { auto: other, tickets: [] })).toMatchObject([{ kind: 'paused', detail: 'PR-5: conflict' }])
  })

  it('a waiting-human pause is one wait, however its detail is reworded', () => {
    const waiting = (detail: string) => on({ paused: { reason: 'waiting-human', detail, at: AT } })
    expect(events({ auto: on(), tickets: [] }, { auto: waiting('3 HITL tickets open'), tickets: [] })).toMatchObject([{ kind: 'paused', reason: 'waiting-human' }])
    expect(events({ auto: waiting('3 HITL tickets open'), tickets: [] }, { auto: waiting('2 HITL tickets open'), tickets: [] })).toEqual([])
  })

  it('a run that stood still on HITL tickets, all finished, and still waits on the human says what for (TICK-2142)', () => {
    const waiting = (detail: string, stuck: string[]) => on({ paused: { reason: 'waiting-human', detail, at: AT }, hitlWait: stuck.length ? { tickets: stuck, since: AT } : null })
    const before = waiting('TICK-9 waits behind TICK-2 (HITL)', ['TICK-2'])
    // The pause is rewritten first, the standstill taken off a save later: told once, with the new sentence.
    const rewritten = waiting('TICK-9 waits behind TICK-5, paused by hand', ['TICK-2'])
    const after = waiting('TICK-9 waits behind TICK-5, paused by hand', [])
    expect(events({ auto: before, tickets: [] }, { auto: rewritten, tickets: [] })).toEqual([])
    expect(events({ auto: rewritten, tickets: [] }, { auto: after, tickets: [] })).toMatchObject([{ kind: 'paused', reason: 'waiting-human', detail: 'TICK-9 waits behind TICK-5, paused by hand' }])
    expect(events({ auto: after, tickets: [] }, { auto: { ...after, loop: 2 }, tickets: [] })).toEqual([])
    // The answer was all it waited for: the pause is off before the standstill is, and nothing is told.
    const going = on({ hitlWait: { tickets: ['TICK-2'], since: AT } })
    expect(events({ auto: going, tickets: [] }, { auto: on(), tickets: [] })).toEqual([])
  })

  it('a run that ends itself is told, with how its push went; one turned off by hand is not', () => {
    const running = on({ phase: 'implementing' })
    const ended = (reason: 'complete' | 'turned-off', shipped: AutoLoop['shipped'] = null): AutoLoop => ({ ...newAutoLoop(AT), ended: { reason, at: AT }, shipped })
    const shipped = { at: AT, ok: true, branch: 'proj-1', base: 'main', url: 'https://github.com/o/r/pull/9', created: true, why: '' }
    expect(events({ auto: running, tickets: [] }, { auto: ended('complete', shipped), tickets: [] })).toMatchObject([
      { kind: 'run-ended', reason: 'complete', detail: 'Out of work — the run is complete. Roll-up PR opened.' },
    ])
    expect(events({ auto: running, tickets: [] }, { auto: ended('complete', { ...shipped, ok: false, url: '', why: 'no remote' }), tickets: [] })[0]!.detail).toContain('The push failed: no remote')
    expect(events({ auto: running, tickets: [] }, { auto: ended('turned-off'), tickets: [] })).toEqual([])
  })

  it('a project with auto off says nothing about its run', () => {
    const tickets = [ticket(1, { labels: ['hitl'] })]
    expect(events({ auto: null, tickets }, { auto: { ...newAutoLoop(AT), phase: 'gate' }, tickets })).toEqual([])
  })
})

describe('noticesFor', () => {
  const started = (n: number, projectKey = 'PROJ-1') => ({ kind: 'ticket-started' as const, projectKey, projectTitle: 'Rebrand', ticketKey: `TICK-${n}`, ticketTitle: `Ticket ${n}`, reason: '', detail: '' })

  it('one ticket is named, with its title and its own link', () => {
    expect(noticesFor([started(1)])).toEqual([
      { category: 'started', title: 'TICK-1 started', subtitle: 'PROJ-1 · Rebrand', body: 'Ticket 1', group: 'PROJ-1', attention: false, click: { path: '/tickets/TICK-1' } },
    ])
  })

  it('a project\'s tickets of one kind share a notice; another project gets its own', () => {
    const notices = noticesFor([started(1), started(2), started(3), started(9, 'PROJ-2')])
    expect(notices.map((n) => [n.title, n.body, n.click])).toEqual([
      ['3 tickets started', 'TICK-1, TICK-2, TICK-3', { path: '/projects/PROJ-1' }],
      ['TICK-9 started', 'Ticket 9', { path: '/tickets/TICK-9' }],
    ])
  })

  it('a run standing still on the human is one notice, not also each of its tickets or its pause', () => {
    const waiting = (n: number) => ({ kind: 'ticket-waiting' as const, projectKey: 'PROJ-1', projectTitle: 'Rebrand', ticketKey: `TICK-${n}`, ticketTitle: `Ticket ${n}`, reason: '', detail: '' })
    const stuck = { kind: 'hitl-waiting' as const, projectKey: 'PROJ-1', projectTitle: 'Rebrand', ticketKey: '', ticketTitle: '', reason: '', detail: '', tickets: ['TICK-2', 'TICK-3'] }
    const pause = { kind: 'paused' as const, projectKey: 'PROJ-1', projectTitle: 'Rebrand', ticketKey: '', ticketTitle: '', reason: 'waiting-human', detail: 'only HITL tickets' }
    expect(noticesFor([waiting(2), stuck, pause])).toEqual([
      { category: 'waiting', title: 'PROJ-1 is waiting only on you', subtitle: 'PROJ-1 · Rebrand', body: 'Nothing else in the run can start — it waits on you for TICK-2, TICK-3 (HITL).', group: 'PROJ-1', attention: true, click: { path: '/projects/PROJ-1' } },
    ])
    // A ticket it isn't standing still on is still told on its own.
    expect(noticesFor([waiting(5), { ...stuck, tickets: ['TICK-2'] }]).map((n) => [n.title, n.click])).toEqual([
      ['PROJ-1 is waiting only on you', { path: '/tickets/TICK-2' }],
      ['TICK-5 needs you', { path: '/tickets/TICK-5' }],
    ])
  })

  it('a long list is cut short', () => {
    const [n] = noticesFor(Array.from({ length: 9 }, (_, i) => started(i + 1)))
    expect(n!.title).toBe('9 tickets started')
    expect(n!.body).toBe('TICK-1, TICK-2, TICK-3, TICK-4, TICK-5, TICK-6 +3 more')
  })

  it('a ticket that started and finished in one batch only finished', () => {
    const notices = noticesFor([started(1), { ...started(1), kind: 'ticket-finished' }, started(2)])
    expect(notices.map((n) => n.title)).toEqual(['TICK-2 started', 'TICK-1 finished'])
  })

  it('what waits on the human asks for attention; a backlog ticket links to Running', () => {
    const [waiting] = noticesFor([{ ...started(4), kind: 'ticket-waiting' }])
    expect(waiting).toMatchObject({ category: 'waiting', title: 'TICK-4 needs you', attention: true })
    const [loose] = noticesFor([{ ...started(5, ''), projectTitle: '' }, { ...started(6, ''), projectTitle: '' }])
    expect(loose).toMatchObject({ subtitle: 'No project', group: 'jticket', click: { path: '/running' } })
  })

  it('gates, pauses and run ends are about the project', () => {
    const run = (kind: 'gate' | 'paused' | 'run-ended', reason = '', detail = 'why') => ({ kind, projectKey: 'PROJ-1', projectTitle: 'Rebrand', ticketKey: '', ticketTitle: '', reason, detail })
    expect(noticesFor([run('gate'), run('paused', 'merge-incomplete'), run('paused', 'waiting-human'), run('run-ended', 'complete')]).map((n) => [n.category, n.title, n.attention])).toEqual([
      ['waiting', 'PROJ-1 is at a gate', true],
      ['waiting', 'PROJ-1 paused', true],
      ['waiting', 'PROJ-1 is waiting on you', true],
      ['run', 'PROJ-1 run ended', false],
    ])
    // The tickets a waiting-human pause waits on were just named: no second notice.
    expect(noticesFor([{ ...started(4), kind: 'ticket-waiting' }, run('paused', 'waiting-human')]).map((n) => n.title)).toEqual(['TICK-4 needs you'])
  })
})

describe('agentWaits — claude stopped to ask', () => {
  const agent = (name: string, status: string) => ({ name, status, title: `${name} title` })
  /** Poll the same agents `n` times; who was told on each poll. */
  function poll(watch: AgentWatch | null, statuses: string[]): { watch: AgentWatch; told: string[][] } {
    const told: string[][] = []
    let w = watch
    for (const status of statuses) {
      const r = agentWaits(w, [agent('tick-1', status)])
      w = r.watch
      told.push(r.waiting.map((a) => a.name))
    }
    return { watch: w!, told }
  }

  it('tells once, after the agent has been blocked long enough', () => {
    const blocked = Array.from({ length: AGENT_WAIT_POLLS + 2 }, () => 'blocked')
    const { told } = poll({}, blocked)
    expect(told.map((t) => t.length)).toEqual([...Array.from({ length: AGENT_WAIT_POLLS - 1 }, () => 0), 1, 0, 0])
  })

  it('a blink of blocked — claude starting up, repainting — is not a wait', () => {
    expect(poll({}, ['blocked', 'working', 'blocked', 'blocked', 'idle']).told.flat()).toEqual([])
  })

  it('tells again when the agent blocks a second time', () => {
    const spell = Array.from({ length: AGENT_WAIT_POLLS }, () => 'blocked')
    expect(poll({}, [...spell, 'working', ...spell]).told.flat()).toEqual(['tick-1', 'tick-1'])
  })

  it('whoever is blocked on the first poll after a start was blocked before — not news', () => {
    const blocked = Array.from({ length: AGENT_WAIT_POLLS + 1 }, () => 'blocked')
    expect(poll(null, blocked).told.flat()).toEqual([])
    // …but an agent that blocks afterwards is.
    const first = agentWaits(null, [agent('tick-1', 'working')])
    expect(poll(first.watch, blocked).told.flat()).toEqual(['tick-1'])
  })

  it('the notice goes to the pane', () => {
    expect(agentNotice({ name: 'tick-544', status: 'blocked', title: 'TICK-544 rerun full sweep' })).toMatchObject({
      category: 'claude',
      subtitle: 'TICK-544 rerun full sweep',
      attention: true,
      click: { focusAgent: 'tick-544' },
    })
  })
})

describe('notification settings', () => {
  it('everything is on by default, and a broken file reads as the defaults', () => {
    expect(cleanNotificationSettings(null)).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    expect(cleanNotificationSettings({ enabled: 'yes', kinds: 7 })).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
  })

  it('a patch changes only what it names', () => {
    const off = cleanNotificationSettings({ kinds: { started: false } })
    expect(off.kinds).toEqual({ ...DEFAULT_NOTIFICATION_SETTINGS.kinds, started: false })
    expect(cleanNotificationSettings({ sound: false }, off)).toMatchObject({ sound: false, kinds: { started: false, finished: true } })
  })
})

describe('logoAppIcon — the mark the notifier app wears', () => {
  it('writes every mark\'s colours into the drawing: the rasteriser reads no CSS', () => {
    for (const m of LOGO_MARKS) {
      const svg = logoAppIcon(m)
      expect(svg, m.id).not.toMatch(/currentColor|var\(/)
      expect(svg, m.id).toContain(m.colors.main)
    }
    expect(logoAppIcon(findLogo('bars'))).toContain('viewBox="0 0 1024 1024"')
  })
})
