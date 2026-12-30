import { describe, expect, it } from 'vitest'
import {
  RETRO_FINDINGS_MAX,
  cleanRetroFindings,
  coerceDoneAt,
  coerceProjectRetro,
  doneBlocker,
  openAtDone,
  openAtDoneWarning,
  projectDoneState,
  retroBlocker,
  sortRecentlyFinished,
} from '../app/utils/projectDone'
import { PROMPT_KIND_META, resolveRetroPrompt } from '../app/utils/prompts'

const ids = () => {
  let n = 0
  return () => `f${++n}`
}

describe('projectDoneState — done is the explicit mark, never an inference', () => {
  const open = [{ status: 'done' }, { status: 'todo' }]
  const finished = [{ status: 'done' }, { status: 'merged' }]

  it('a marked project is done whatever its tickets say', () => {
    expect(projectDoneState({ doneAt: '2026-11-15T10:00:00.000Z' }, open)).toBe('done')
    expect(projectDoneState({ doneAt: '2026-11-15T10:00:00.000Z' }, [])).toBe('done')
    expect(projectDoneState({ doneAt: '2026-11-15T10:00:00.000Z' }, finished)).toBe('done')
  })

  it('an unmarked project whose tickets are all finished is finished, not done — it waits for the mark', () => {
    expect(projectDoneState({ doneAt: null }, finished)).toBe('finished')
    expect(projectDoneState({}, finished)).toBe('finished')
  })

  it('an unmarked project with open tickets, or none at all, is open', () => {
    expect(projectDoneState({}, open)).toBeNull()
    expect(projectDoneState({}, [])).toBeNull()
  })

  it('a TODO list is never finished, every todo ticked or not', () => {
    expect(projectDoneState({ mode: 'todo' }, finished)).toBeNull()
    expect(projectDoneState({ mode: 'standard' }, finished)).toBe('finished')
  })
})

describe('sortRecentlyFinished — the projects waiting for the mark', () => {
  it('puts the project whose tickets moved last first', () => {
    const tickets: Record<string, Array<{ updatedAt: string }>> = {
      a: [{ updatedAt: '2026-11-08T10:00:00.000Z' }, { updatedAt: '2026-11-02T10:00:00.000Z' }],
      b: [{ updatedAt: '2026-11-26T10:00:00.000Z' }],
      c: [{ updatedAt: '2026-11-01T10:00:00.000Z' }, { updatedAt: '2026-11-21T10:00:00.000Z' }],
    }
    const projects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(sortRecentlyFinished(projects, (p) => tickets[p.id]!).map((p) => p.id)).toEqual(['b', 'c', 'a'])
    expect(projects.map((p) => p.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('openAtDone — what marking a project done leaves unfinished', () => {
  const t = (key: string, status: string, extra: Record<string, unknown> = {}) => ({ key, title: `${key} title`, status, ...extra })

  it('lists the tickets that are neither done nor merged, in key order', () => {
    const tickets = [t('TICK-432', 'in_progress'), t('TICK-9', 'todo'), t('TICK-341', 'done'), t('TICK-342', 'merged')]
    expect(openAtDone(tickets, 'standard')).toEqual([
      { key: 'TICK-9', title: 'TICK-9 title', status: 'todo' },
      { key: 'TICK-432', title: 'TICK-432 title', status: 'in_progress' },
    ])
  })

  it('is empty when every ticket is finished, or there are none', () => {
    expect(openAtDone([t('TICK-1', 'done'), t('TICK-2', 'merged')], 'standard')).toEqual([])
    expect(openAtDone([], 'plan')).toEqual([])
  })

  it('leaves out ticket-plan drafts — they are not work yet', () => {
    const tickets = [t('TICK-1', 'todo', { plannedFor: 'node-1' }), t('TICK-2', 'todo', { plannedFor: null }), t('TICK-3', 'todo')]
    expect(openAtDone(tickets, 'plan').map((x) => x.key)).toEqual(['TICK-2', 'TICK-3'])
  })

  it("leaves out a record-only project's tickets — findings, not work", () => {
    expect(openAtDone([t('TICK-1', 'todo')], 'planreview')).toEqual([])
    expect(openAtDone([t('TICK-1', 'todo')], 'monitor')).toEqual([])
    // A PR review project's findings are fixable tickets: they count.
    expect(openAtDone([t('TICK-1', 'todo')], 'prreview')).toHaveLength(1)
  })

  it('warns in one line, and says nothing with nothing open', () => {
    expect(openAtDoneWarning([])).toBe('')
    expect(openAtDoneWarning(openAtDone([t('TICK-1', 'todo')]))).toBe('1 ticket is still open')
    expect(openAtDoneWarning(openAtDone([t('TICK-1', 'todo'), t('TICK-2', 'in_progress'), t('TICK-3', 'todo')]))).toBe(
      '3 tickets are still open',
    )
  })
})

describe('what can be marked done, and what can have a retro', () => {
  it('a TODO list is never finished', () => {
    expect(doneBlocker({ key: 'PROJ-1', mode: 'todo' })).toMatch(/TODO list/)
  })

  it('a project in auto mode is turned off first', () => {
    expect(doneBlocker({ key: 'PROJ-1', mode: 'standard', auto: { enabled: true } })).toMatch(/auto mode/)
    expect(doneBlocker({ key: 'PROJ-1', mode: 'standard', auto: { enabled: false } })).toBeNull()
  })

  it('every other project can be — builds, plans, reviews', () => {
    for (const mode of ['standard', 'plan', 'predeploy', 'prreview', 'planreview']) expect(doneBlocker({ key: 'PROJ-1', mode })).toBeNull()
  })

  it('a retro needs a repo to run in', () => {
    expect(retroBlocker({ key: 'PROJ-1', mode: 'standard', repo: ' ' })).toMatch(/no repo/)
    expect(retroBlocker({ key: 'PROJ-1', mode: 'standard', repo: '~/code/app' })).toBeNull()
  })
})

describe('cleanRetroFindings — what a session reports, made storable', () => {
  it('keeps the fields, trims them, and mints an id where none came', () => {
    const { findings, dropped } = cleanRetroFindings(
      [{ category: 'checks', severity: 'high', title: '  Wire the lint script into CI ', detail: 'd', evidence: 'e', suggestion: 's' }],
      ids(),
    )
    expect(dropped).toBe(0)
    expect(findings).toEqual([{ id: 'f1', category: 'checks', severity: 'high', title: 'Wire the lint script into CI', detail: 'd', evidence: 'e', suggestion: 's', fingerprint: '', backlog: null }])
  })

  it('keeps the fingerprint and the backlog entry the session named, for the backlog to match on', () => {
    const { findings } = cleanRetroFindings([{ title: 't', fingerprint: ' apps/x.ts ', matches: ' RF-3 ' }], ids())
    expect(findings[0]).toMatchObject({ fingerprint: 'apps/x.ts', matches: 'RF-3', backlog: null })
    expect('matches' in cleanRetroFindings([{ title: 't' }], ids()).findings[0]!).toBe(false)
  })

  it('drops a finding with no title, and counts it', () => {
    const { findings, dropped } = cleanRetroFindings([{ title: '' }, null, 'x', { title: 'Real' }], ids())
    expect(findings.map((f) => f.title)).toEqual(['Real'])
    expect(dropped).toBe(3)
  })

  it("reads the retro skill's own headings as categories, and anything else as other", () => {
    const cat = (category: unknown) => cleanRetroFindings([{ title: 't', category }], ids()).findings[0]!.category
    expect(cat('Automated checks')).toBe('checks')
    expect(cat('Coding standards')).toBe('standards')
    expect(cat('Global AGENTS.md')).toBe('agents-md')
    expect(cat('Tool economy')).toBe('tool-economy')
    expect(cat('information_access')).toBe('information-access')
    expect(cat('vibes')).toBe('other')
    expect(cat(undefined)).toBe('other')
  })

  it('defaults an unknown severity to medium, and sorts most severe first keeping the reported order within one', () => {
    const { findings } = cleanRetroFindings(
      [
        { title: 'low 1', severity: 'low' },
        { title: 'unknown', severity: 'urgent' },
        { title: 'high 1', severity: 'high' },
        { title: 'low 2', severity: 'low' },
        { title: 'critical', severity: 'critical' },
      ],
      ids(),
    )
    expect(findings.map((f) => `${f.severity}:${f.title}`)).toEqual(['high:high 1', 'high:critical', 'medium:unknown', 'low:low 1', 'low:low 2'])
  })

  it('caps the list', () => {
    const many = Array.from({ length: RETRO_FINDINGS_MAX + 5 }, (_, i) => ({ title: `t${i}` }))
    const { findings, dropped } = cleanRetroFindings(many, ids())
    expect(findings).toHaveLength(RETRO_FINDINGS_MAX)
    expect(dropped).toBe(5)
  })

  it('is empty for anything that is not a list', () => {
    expect(cleanRetroFindings(undefined, ids())).toEqual({ findings: [], dropped: 0 })
    expect(cleanRetroFindings({ title: 't' }, ids())).toEqual({ findings: [], dropped: 0 })
  })
})

describe('the stored shape', () => {
  it('a project that never had a retro has none', () => {
    expect(coerceProjectRetro(undefined)).toBeNull()
    expect(coerceProjectRetro({})).toBeNull()
    expect(coerceProjectRetro({ findings: [{ title: 'orphan' }] })).toBeNull()
  })

  it('keeps a running session with nothing reported yet', () => {
    const retro = coerceProjectRetro({ running: { agent: 'retro-PROJ-1', paneId: 'p1', sessionId: 's1', startedAt: '2026-11-15T10:00:00.000Z' } })
    expect(retro).toEqual({
      running: { agent: 'retro-PROJ-1', paneId: 'p1', sessionId: 's1', startedAt: '2026-11-15T10:00:00.000Z' },
      reportedAt: null,
      sessionId: '',
      summary: '',
      findings: [],
    })
  })

  it('keeps a report and its findings, ids intact', () => {
    const retro = coerceProjectRetro({
      running: null,
      reportedAt: '2026-11-15T11:00:00.000Z',
      sessionId: 's1',
      summary: 'Went well.',
      findings: [{ id: 'abc', category: 'navigation', severity: 'low', title: 'Point at the route table', detail: '', evidence: '', suggestion: '' }],
    })
    expect(retro?.running).toBeNull()
    expect(retro?.findings).toEqual([{ id: 'abc', category: 'navigation', severity: 'low', title: 'Point at the route table', detail: '', evidence: '', suggestion: '', fingerprint: '', backlog: null }])
  })

  it('doneAt is a timestamp or nothing', () => {
    expect(coerceDoneAt('2026-11-15T10:00:00.000Z')).toBe('2026-11-15T10:00:00.000Z')
    expect(coerceDoneAt('')).toBeNull()
    expect(coerceDoneAt(true)).toBeNull()
    expect(coerceDoneAt(undefined)).toBeNull()
  })
})

describe("the retro's hand-off", () => {
  const project = { key: 'PROJ-7', title: 'Checkout', repo: '~/code/shop', integrationBranch: 'proj-7', prompts: {} }

  it('runs /retro over the project, reads the harness capture and reports back to the project', () => {
    const text = resolveRetroPrompt(project, {})
    expect(text.startsWith('/retro ')).toBe(true)
    expect(text).toContain('Never file a ticket and never propose one')
    expect(text).toContain('/api/harness/sessions?project=PROJ-7&full=1')
    expect(text).toContain('/api/harness/journal?project=PROJ-7')
    expect(text).toContain('POST http://localhost:43000/api/projects/PROJ-7/retro/findings')
    // The JSON it is told to post survives rendering — braces that aren't variables are left alone.
    expect(text).toContain('{"summary": "')
    expect(text).not.toMatch(/\{projectKey\}|\{projectTitle\}|\{repo\}/)
  })

  it('is one line — herdr submits the prompt as typed input', () => {
    expect(PROMPT_KIND_META.retro.template).not.toContain('\n')
  })

  it('falls through project → codebase → global like every project-level hand-off', () => {
    expect(resolveRetroPrompt({ ...project, prompts: { retro: '/retro {projectKey} only the merge sweeps' } }, {})).toBe('/retro PROJ-7 only the merge sweeps')
    expect(resolveRetroPrompt(project, { retro: 'global {projectKey}' }, { prompts: { retro: 'codebase {projectKey}' } })).toBe('codebase PROJ-7')
    expect(resolveRetroPrompt(project, { retro: 'global {projectKey}' })).toBe('global PROJ-7')
  })
})
