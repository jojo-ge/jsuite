import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as store from './store'
import * as ownership from './ownership'
import type { Project, Store, Ticket } from './store'

// forceCloseTicket leans on Nitro auto-imports; hand it the real ones.
let mod: typeof import('./autoLoop')
beforeAll(async () => {
  for (const [name, fn] of Object.entries({ ...store, ...ownership })) if (typeof fn === 'function') vi.stubGlobal(name, fn)
  mod = await import('./autoLoop')
})

describe('auto loop hand-off lines', () => {
  it('tells a dispatched session to finish done, to run only its own checks, and to wait for a running one — on one line', () => {
    const line = mod.autoTicketInstruction('TICK-7', 'PROJ-2')
    expect(line).not.toContain('\n')
    expect(line).toContain('finish with TICK-7 marked done')
    expect(line).toContain('new AFK ticket in PROJ-2')
    expect(line).toContain('not the whole suite')
    expect(line).toContain('Never stop a running check')
    expect(line).toContain('every 10 minutes')
  })

  it('says it in one sentence after /jimplement, whose skill says the rest', () => {
    const line = mod.autoTicketInstruction('TICK-7', 'PROJ-2', 'full', '/jimplement TICK-7 in a worktree.')
    expect(line).toBe("Dispatched by jTicket's auto loop — nobody is watching this pane: finish with TICK-7 marked done, and ask nothing.")
    // Any other hand-off — an override that runs no /jimplement — still gets the rule in full.
    expect(mod.autoTicketInstruction('TICK-7', 'PROJ-2', 'full', 'Build TICK-7 my way.')).toContain('Never stop a running check')
  })

  it('checks in with a stopped session on one line, and leaves the choice to it', () => {
    const line = mod.autoNudgePrompt('TICK-7', 'PROJ-2')
    expect(line).not.toContain('\n')
    expect(line).toMatch(/^jTicket's auto loop checking in: TICK-7 is still open/)
    expect(line).toContain('You choose')
    expect(line).toContain('keep waiting for it')
    expect(line).toContain('mark TICK-7 done')
    // It never orders the close, and never threatens one.
    expect(line).not.toMatch(/finish it now|done anyway|closes it for you/i)
    expect(line).toContain('will not close TICK-7 for you')
  })

  it('checks in with a stopped orchestrator the same way', () => {
    const line = mod.orchestratorNudgePrompt('PROJ-2', ['TICK-7', 'TICK-8'], 2, 2)
    expect(line).not.toContain('\n')
    expect(line).toMatch(/^jTicket's auto loop checking in: TICK-7, TICK-8 in PROJ-2 are still open/)
    expect(line).toContain('You choose')
    expect(line).not.toMatch(/replaces this session/)
  })

  it('opens every hand-off with its slash command: the slice report sentence comes after', () => {
    const auto = { lastSliceDoc: 'DOC-9', phase: 'implementing', plan: { steps: [] } } as any
    const handoff = mod.withSlice(auto, '/jimplement TICK-7 in a worktree.')
    // After a command it is one short sentence: the session's skill says how the report is read.
    expect(handoff).toBe('/jimplement TICK-7 in a worktree. Read the slice report DOC-9 before you start.')
    // After any other text it says where the report is.
    const text = mod.withSlice(auto, 'Build TICK-7 my way.')
    expect(text).toContain('read the slice report DOC-9')
    expect(text).toContain('/api/documents/DOC-9')
    expect(text).not.toContain('\n')
    expect(mod.withSlice(auto, mod.orchestratorPrompt('PROJ-2', 'implementing', ['TICK-7'], 2)).startsWith('/jorchestrate PROJ-2 ')).toBe(true)
    // No slice report to read (the plain loop, a first step): the hand-off is untouched.
    expect(mod.withSlice({ ...auto, lastSliceDoc: '' }, '/jimplement TICK-7')).toBe('/jimplement TICK-7')
    expect(mod.withSlice({ ...auto, plan: null }, '/jimplement TICK-7')).toBe('/jimplement TICK-7')
  })

  it('has the merge sweep check the tip once and report it', () => {
    const line = mod.mergeReportInstruction('PROJ-2')
    expect(line).not.toContain('\n')
    expect(line).toContain("run the codebase's full pre-PR gate on the integration branch")
    expect(line).toContain('"verify"')
    expect(line).toContain('auto-loop:tip-red')
    expect(line).toContain('do not fix it yourself')
    // No level given is the full gate — a review's last fix merge.
    expect(mod.mergeReportInstruction('PROJ-2', { level: 'full' })).toBe(line)
  })

  it('has a light sweep run only the cheap checks — no whole suite', () => {
    const line = mod.mergeReportInstruction('PROJ-2', { level: 'light', ungated: ['PR-1'] })
    expect(line).not.toContain('\n')
    expect(line).toContain('lint, typecheck, and the tests of the files the PRs you just merged added or changed')
    expect(line).toContain('No whole suite')
    expect(line).not.toContain("run the codebase's full pre-PR gate")
    // It still reports, and a red light check is fixed the same way.
    expect(line).toContain('"verify"')
    expect(line).toContain('auto-loop:tip-red')
    expect(line).not.toContain('PR-1')
  })

  it('tells the full sweep after light ones which PRs landed without the gate', () => {
    const line = mod.mergeReportInstruction('PROJ-2', { level: 'full', ungated: ['PR-7', 'PR-8', 'PR-7'] })
    expect(line).not.toContain('\n')
    expect(line).toContain("run the codebase's full pre-PR gate")
    expect(line).toContain('landed PR-7, PR-8 with only a light check')
    expect(line).toContain('the ones you just merged, or PR-7, PR-8')
  })
})

describe('forceCloseTicket', () => {
  const AT = '2026-09-25T00:00:00.000Z'
  const project = { id: 'p1', key: 'PROJ-1', share: null } as unknown as Project
  const ticket = (id: string, key: string, patch: Partial<Ticket> = {}) =>
    ({
      id, key, title: `Title ${key}`, description: 'Build it.', acceptanceCriteria: ['works'], type: 'feature',
      status: 'in_progress', projectId: 'p1', assignee: 'claude', labels: ['afk'], resolution: '', blockedBy: [],
      comments: [], branch: `tick/${key}`, prompt: '', promptMode: '', completedAt: null, pickedUpAt: null, origin: '', owner: '',
      transfer: '', transferAt: '', createdAt: AT, updatedAt: AT, ...patch,
    }) as Ticket
  const world = (): Store =>
    ({
      projects: [project],
      tickets: [
        ticket('t1', 'TICK-1', { resolution: 'Half of it.' }),
        ticket('t2', 'TICK-2', { status: 'todo', assignee: '', blockedBy: ['t1'] }),
        ticket('t3', 'TICK-3', { status: 'todo', assignee: '', blockedBy: ['t1'], projectId: 'p2' }),
        ticket('t4', 'TICK-4', { status: 'merged', blockedBy: ['t1'] }),
      ],
      prs: [{ key: 'PR-5', ticketId: 't1', status: 'open' }],
      docs: [],
      counters: { ticket: 10 },
    }) as unknown as Store

  it('closes the ticket, explains why, and files the rest as a carryover that inherits its blocks', () => {
    const s = world()
    const carry = mod.forceCloseTicket(s, project, 'TICK-1', 'its session is gone')!
    const closed = s.tickets.find((t) => t.key === 'TICK-1')!
    expect(closed.status).toBe('done')
    expect(closed.completedAt).toBeTruthy()
    expect(closed.resolution).toMatch(/^Half of it\.\n\n---\n\n\*\*Closed by the auto loop: its session is gone\. Whatever is left is TICK-\d+\.\*\*$/)
    expect(closed.comments.at(-1)).toMatchObject({ author: 'jticket auto loop' })

    expect(carry).toMatchObject({ status: 'todo', projectId: 'p1', title: 'Finish TICK-1: Title TICK-1', acceptanceCriteria: ['works'] })
    expect(carry.labels).toEqual(['afk', 'auto-loop:carryover'])
    expect(carry.description).toContain('PR-5')
    expect(carry.description).toContain('Build it.')
    // Open dependents — here or in another project — now wait on the carryover too; finished ones are untouched.
    expect(s.tickets.find((t) => t.key === 'TICK-2')!.blockedBy).toEqual(['t1', carry.id])
    expect(s.tickets.find((t) => t.key === 'TICK-3')!.blockedBy).toEqual(['t1', carry.id])
    expect(s.tickets.find((t) => t.key === 'TICK-4')!.blockedBy).toEqual(['t1'])
  })

  it('hands its open blockers to the carryover — a finished or deleted one is left out', () => {
    const s = world()
    s.tickets[0]!.blockedBy = ['t2', 't4', 'gone']
    s.tickets[1]!.blockedBy = []
    expect(mod.forceCloseTicket(s, project, 'TICK-1', 'x')!.blockedBy).toEqual(['t2'])
  })

  it('files a second carryover of the same work as HITL', () => {
    const s = world()
    s.tickets[0]!.labels = ['afk', 'auto-loop:carryover']
    expect(mod.forceCloseTicket(s, project, 'TICK-1', 'x')!.labels).toEqual(['hitl', 'auto-loop:carryover'])
  })

  it('leaves a finished ticket alone', () => {
    const s = world()
    s.tickets[0]!.status = 'done'
    expect(mod.forceCloseTicket(s, project, 'TICK-1', 'x')).toBeNull()
    expect(s.tickets).toHaveLength(4)
  })
})
