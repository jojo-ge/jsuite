import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Graph } from '../app/utils/graphs'
import { editPrBodyArgs, rollupPrListArgs } from '../app/utils/stacking'
import { coerceShipped } from '../app/utils/autoLoop'
import { endedWithText, hitlOpenLabel, openHitlTickets, stillToWalk, stillToWalkSection, withStillToWalk } from '../app/utils/stillToWalk'
import { isReadOnlyCommand } from '../server/utils/sandboxRules'
import type { Project, Store, Ticket } from '../server/utils/store'

// A build that shipped with a HITL ticket open shows it in three places
// (TICK-2059): the roll-up PR's Still to walk section, the build's page and
// its node in the graph.

const ticket = (key: string, extra: Partial<Ticket> = {}): Ticket =>
  ({ id: key, key, title: `Title of ${key}`, status: 'todo', type: 'verification', labels: ['hitl'], projectId: 'p1', blockedBy: [], plannedFor: null, updatedAt: 't0', ...extra }) as unknown as Ticket

const TICKETS = [
  ticket('TICK-10'),
  ticket('TICK-9'),
  ticket('TICK-3', { status: 'done' }),
  ticket('TICK-4', { status: 'merged' }),
  ticket('TICK-5', { labels: ['afk'] }),
  ticket('TICK-6', { labels: ['hitl', 'review:advisory'] }),
]

describe('openHitlTickets', () => {
  it('is the open HITL tickets in key order, without finished ones, AFK ones and advisory notes', () => {
    expect(openHitlTickets('standard', TICKETS).map((t) => t.key)).toEqual(['TICK-9', 'TICK-10'])
  })

  it('takes a Figure-out ticket tagged AFK too: the engine leaves it to the human', () => {
    expect(openHitlTickets('standard', [ticket('TICK-1', { title: 'Figure out: the name', labels: ['afk'] })])).toHaveLength(1)
  })
})

describe('stillToWalk — the build\'s page', () => {
  const build = (auto: any, mode = 'standard') => ({ mode, auto }) as Parameters<typeof stillToWalk>[0]
  it('lists them once the run ended with a push', () => {
    expect(stillToWalk(build({ enabled: false, shipped: { ok: true } }), TICKETS).map((t) => t.key)).toEqual(['TICK-9', 'TICK-10'])
  })
  it('lists nothing while a run is on, after a push that failed or was never tried, or on another project type', () => {
    expect(stillToWalk(build({ enabled: true, shipped: { ok: true } }), TICKETS)).toEqual([])
    expect(stillToWalk(build({ enabled: false, shipped: { ok: false } }), TICKETS)).toEqual([])
    expect(stillToWalk(build({ enabled: false, shipped: null }), TICKETS)).toEqual([])
    expect(stillToWalk(build(null), TICKETS)).toEqual([])
    expect(stillToWalk(build({ enabled: false, shipped: { ok: true } }, 'prreview'), TICKETS)).toEqual([])
  })
})

describe('endedWithText — the strip once the run has ended (TICK-2145)', () => {
  const note = ticket('TICK-6', { labels: ['hitl', 'review:advisory'] })
  it('names what was left for you, never an advisory note beside it', () => {
    const { work, report } = endedWithText(['TICK-9'], [note, ticket('TICK-9')], false)
    expect(work).toBe('AFK')
    expect(report).toBe(' TICK-9 (HITL) was left open for you, so there is no outcome report.')
    expect(endedWithText(['TICK-9', 'TICK-10'], [], true).report).toBe(' TICK-9, TICK-10 (HITL) were left open for you.')
  })
  it('with only an advisory note open, gives it as why there is no outcome report, not as left for you', () => {
    const { work, report } = endedWithText([], [note, ticket('TICK-3', { status: 'done' })], false)
    expect(work).toBe('AFK')
    expect(report).toBe(' There is no outcome report: it is written once every ticket is finished, and TICK-6 (advisory) is still open.')
    expect(endedWithText([], [note], true)).toEqual({ work: 'AFK', report: '' })
  })
  it('with nothing open, says only that no report was recorded', () => {
    const done = [ticket('TICK-6', { labels: ['hitl', 'review:advisory'], status: 'done' })]
    expect(endedWithText([], done, false)).toEqual({ work: 'open', report: ' No outcome report was recorded.' })
    expect(endedWithText([], done, true)).toEqual({ work: 'open', report: '' })
  })
})

it('hitlOpenLabel says how many and which', () => {
  expect(hitlOpenLabel(['TICK-9', 'TICK-10'])).toBe('2 HITL tickets open: TICK-9, TICK-10')
  expect(hitlOpenLabel(['TICK-9'])).toBe('1 HITL ticket open: TICK-9')
  expect(hitlOpenLabel([])).toBe('')
  expect(hitlOpenLabel(undefined)).toBe('')
})

const section = (...keys: string[]) => stillToWalkSection(keys.map((k) => ticket(k)))

describe('stillToWalkSection', () => {
  it('lists each ticket by key and title under Still to walk', () => {
    expect(section('TICK-9', 'TICK-10')).toContain('## Still to walk\n')
    expect(section('TICK-9', 'TICK-10')).toContain('- TICK-9 Title of TICK-9\n- TICK-10 Title of TICK-10\n')
  })
  it('is empty with none open', () => {
    expect(stillToWalkSection([])).toBe('')
  })
  it('keeps a title on one line, with no comment mark that would hide what follows', () => {
    const text = stillToWalkSection([{ key: 'TICK-1', title: 'Walk\nthe <!-- jticket:still-to-walk --> mark' }])
    expect(text).toContain('- TICK-1 Walk the jticket:still-to-walk mark\n')
    expect(withStillToWalk(`Mine.\n\n${text}`, '')).toBe('Mine.')
  })
})

describe('withStillToWalk', () => {
  it('adds the section after a description that has none', () => {
    expect(withStillToWalk('Mine.\n', section('TICK-9'))).toBe(`Mine.\n\n${section('TICK-9')}`)
    expect(withStillToWalk('', section('TICK-9'))).toBe(section('TICK-9'))
  })
  it('writes it over in place: what the operator wrote before and after stays', () => {
    const body = `Before $& $1.\n\n${section('TICK-9', 'TICK-10')}\n\nAfter.\n`
    expect(withStillToWalk(body, section('TICK-10'))).toBe(`Before $& $1.\n\n${section('TICK-10')}\n\nAfter.\n`)
  })
  it('takes the section out when nothing is open any more', () => {
    expect(withStillToWalk(`Before.\n\n${section('TICK-9')}\n\nAfter.`, '')).toBe('Before.\n\nAfter.')
    expect(withStillToWalk('Mine.\n', '')).toBe('Mine.\n')
  })
  it('leaves a description that already says it alone, saved with CRLF by GitHub\'s editor too', () => {
    const crlf = `Mine.\n\n${section('TICK-9')}\n\nMore.`.replace(/\n/g, '\r\n')
    expect(withStillToWalk(crlf, section('TICK-9'))).toBe(crlf)
    expect(withStillToWalk(crlf, '')).toBe('Mine.\r\n\r\nMore.')
  })
  it('a mark whose end was deleted by hand takes no text along', () => {
    const start = section('TICK-9').split('\n')[0]!
    const once = withStillToWalk(`${start}\nMy words.`, section('TICK-9'))
    expect(once).toBe(`${start}\nMy words.\n\n${section('TICK-9')}`)
    expect(withStillToWalk(once, section('TICK-10'))).toBe(`${start}\nMy words.\n\n${section('TICK-10')}`)
  })
  it('a section pasted twice is one again', () => {
    expect(withStillToWalk(`${section('TICK-9')}\n\nMine.\n\n${section('TICK-9')}`, section('TICK-10'))).toBe(`${section('TICK-10')}\n\nMine.`)
  })
})

// ── The push that writes it ─────────────────────────────────────────────────

describe('the roll-up PR', () => {
  let calls: string[][]
  let open: { number: number; url: string; body: string } | null
  let editFails: boolean
  let store: Store
  const project = { id: 'p1', key: 'PROJ-1', title: 'Cart', mode: 'standard', repo: '/tmp/shop', integrationBranch: 'proj/x', integrationBase: '', auto: null } as unknown as Project
  const edits = () => calls.filter((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'edit')
  const created = () => calls.find((c) => c[0] === 'gh' && c[2] === 'create')

  beforeEach(() => {
    calls = []
    open = null
    editFails = false
    store = { projects: [project], tickets: structuredClone(TICKETS), prs: [], repos: [], graphs: [] } as unknown as Store
    vi.stubGlobal('createError', createError)
    vi.stubGlobal('now', () => '2026-12-30T10:00:00.000Z')
    vi.stubGlobal('loadStore', () => store)
    vi.stubGlobal('findByRef', (list: any[], ref: string) => list.find((x) => x.id === ref || x.key === ref))
    vi.stubGlobal('integrationTip', async () => 'sha')
    vi.stubGlobal('resolveRepoDir', (r: string) => r)
    vi.stubGlobal('localBranchExists', async () => true)
    vi.stubGlobal('forgetRepoGithub', () => {})
    vi.stubGlobal('repoContext', async () => ({ defaultBranch: 'main' }))
    vi.stubGlobal('upstreamProjectOf', () => null)
    vi.stubGlobal('run', async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args])
      if (args[1] === 'edit' && editFails) throw new Error('gh: not allowed')
      if (args[1] === 'list') return JSON.stringify(open ? [open] : [])
      if (args[1] === 'create') return 'https://github.com/o/r/pull/7\n'
      return ''
    })
    vi.doMock('../server/utils/integrationSync', () => ({ countRange: async () => 3, filesMatching: async () => [] }))
  })
  afterEach(() => {
    vi.doUnmock('../server/utils/integrationSync')
    vi.unstubAllGlobals()
  })
  const rollup = () => import('../server/utils/rollupPr')

  it('opens with the section, and with none when nothing is open', async () => {
    const { openRollupPr } = await rollup()
    await openRollupPr(store, project)
    expect(created()!.at(-1)).toContain('PROJ-1 — Cart')
    expect(created()!.at(-1)).toContain(section('TICK-9', 'TICK-10'))
    calls = []
    store.tickets = []
    await openRollupPr(store, project)
    expect(created()!.at(-1)).not.toContain('Still to walk')
  })

  it('a later push writes the section again: a finished ticket leaves it, the operator\'s text stays', async () => {
    open = { number: 7, url: 'u', body: `Mine.\n\n${section('TICK-9', 'TICK-10')}\n\nMore of mine.` }
    store.tickets.find((t) => t.key === 'TICK-9')!.status = 'done'
    const { shipRun } = await rollup()
    expect(await shipRun('p1', 'complete')).toMatchObject({ ok: true, url: 'u', created: false, why: '' })
    expect(calls[0]!.slice(0, 2)).toEqual(['git', 'push'])
    expect(edits()).toEqual([['gh', 'pr', 'edit', '7', '--body', `Mine.\n\n${section('TICK-10')}\n\nMore of mine.`]])
  })

  it('the button\'s call writes it too, and one that already says so is not written', async () => {
    open = { number: 7, url: 'u', body: 'Opened before this section existed.' }
    const { openRollupPr } = await rollup()
    expect(await openRollupPr(store, project)).toEqual({ number: 7, url: 'u', created: false, branch: 'proj/x' })
    expect(edits()).toHaveLength(1)
    open.body = edits()[0]!.at(-1)!
    calls = []
    await openRollupPr(store, project)
    expect(edits()).toEqual([])
  })

  it('a description that could not be written leaves the push standing, and says so', async () => {
    open = { number: 7, url: 'u', body: '' }
    editFails = true
    const { shipRun } = await rollup()
    expect(await shipRun('p1', 'complete')).toMatchObject({ ok: true, url: 'u', why: '', sectionError: 'gh: not allowed' })
  })

  it('lists the tickets of a build on the same branch too: their work lands in the same PR', async () => {
    store.projects.push({ ...project, id: 'p2', key: 'PROJ-2' }, { ...project, id: 'p3', key: 'PROJ-3', integrationBranch: 'proj/y' })
    store.tickets = [ticket('TICK-20', { projectId: 'p2' }), ticket('TICK-30', { projectId: 'p3' })]
    const { openRollupPr } = await rollup()
    await openRollupPr(store, project)
    expect(created()!.at(-1)).toContain(section('TICK-20'))
  })

  it('the error is kept with the run\'s record, through the disk', () => {
    expect(coerceShipped({ at: 't', ok: true, sectionError: 'x' })).toMatchObject({ sectionError: 'x' })
    expect(coerceShipped({ at: 't', ok: true })).not.toHaveProperty('sectionError')
  })

  it('a sandbox refuses the write as it refuses the push, and may read the description', () => {
    expect(isReadOnlyCommand('git', ['push', '--set-upstream', 'origin', 'proj/x:proj/x'])).toBe(false)
    expect(isReadOnlyCommand('gh', editPrBodyArgs(7, 'x'))).toBe(false)
    expect(isReadOnlyCommand('gh', rollupPrListArgs('proj/x'))).toBe(true)
  })
})

it('a build\'s node in the graph carries its open HITL tickets; other nodes carry none', async () => {
  const { graphView } = await import('../server/utils/graphs')
  const p = (id: string, mode: string) => ({ id, key: `PROJ-${id}`, title: id, mode, integrationBranch: '', auto: null })
  const n = (id: string, mode: string) => ({ id, mode, projectId: id, title: id, note: '', enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null })
  const store = { projects: [p('p1', 'standard'), p('p2', 'plan')], tickets: [...TICKETS, ticket('TICK-20', { projectId: 'p2' })], docs: [], graphs: [] } as unknown as Store
  const g = { id: 'g', key: 'G-1', title: 'G', description: '', repo: '', nodes: [n('p1', 'standard'), n('p2', 'plan')], edges: [], run: null, createdAt: '', updatedAt: '' } as Graph
  expect(graphView(store, g).nodes.map((x) => x.hitlOpen)).toEqual([['TICK-9', 'TICK-10'], undefined])
})
