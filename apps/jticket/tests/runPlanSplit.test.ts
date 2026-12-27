// Splitting a build project into stacked builds (app/utils/runPlanSplit.ts) —
// the rules an accepted proposal must hold to, who may be split, the push
// that ends every run, and the one question the builder is allowed to ask.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { coerceSplitBuilds, splitNote, splitProblems, type SplitTicket } from '../app/utils/runPlanSplit'
import { coerceShipped, newAutoLoop, coerceAutoLoop, shipsOnEnd } from '../app/utils/autoLoop'
import { PROMPT_KIND_META, resolveBuildPlanPrompt } from '../app/utils/prompts'
import { splitBlocker } from '../server/utils/runPlanSplit'
import { hasNoRollupPr } from '../server/utils/rollupPr'
import type { Project } from '../server/utils/store'

const t = (key: string, over: Partial<SplitTicket> = {}): SplitTicket => ({ id: key.toLowerCase(), key, status: 'todo', blockedBy: [], openPr: false, ...over })
const build = (title: string, ...tickets: string[]) => ({ title, note: '', reason: 'depends' as const, why: '', tickets })
const problems = (tickets: SplitTicket[], ...builds: ReturnType<typeof build>[]) => splitProblems({ projectKey: 'PROJ-1', tickets, builds })

describe('splitProblems', () => {
  const tickets = [t('T-1'), t('T-2', { blockedBy: ['t-1'] }), t('T-3', { blockedBy: ['t-2'] }), t('T-4')]

  it('lets a cut through when blockers point backwards and something stays', () => {
    expect(problems(tickets, build('Screens', 'T-3'), build('Cleanup', 'T-4'))).toEqual([])
    expect(problems(tickets, build('Rest', 'T-2', 'T-3'))).toEqual([])
  })

  it('asks for builds when none were sent', () => {
    expect(problems(tickets)[0]).toMatch(/"builds"/)
  })

  it('refuses a build with no title or no tickets', () => {
    expect(problems(tickets, build('', 'T-4'))).toEqual(['build 1 has no title'])
    expect(problems(tickets, build('Empty'))[0]).toMatch(/build 1 \(Empty\) has no tickets/)
  })

  it('moves only untouched open work', () => {
    const mixed = [t('T-1', { status: 'merged' }), t('T-2', { status: 'in_progress' }), t('T-3', { openPr: true }), t('T-4'), t('T-5')]
    expect(problems(mixed, build('Later', 'T-1', 'T-2', 'T-3', 'T-9', 'T-5'))).toEqual([
      'T-1 is already finished — it stays in PROJ-1, where it was built',
      'T-2 is in progress — it stays in PROJ-1, where it was started',
      "T-3 has a local PR open against PROJ-1's branch — it stays in PROJ-1",
      "T-9 is not one of PROJ-1's tickets",
    ])
  })

  it('moves a ticket once', () => {
    expect(problems(tickets, build('A', 'T-4'), build('B', 'T-4'))).toEqual(['T-4 is in build 1 and build 2 — a ticket moves once'])
  })

  it('keeps the first slice in the project', () => {
    expect(problems(tickets, build('All', 'T-1', 'T-2', 'T-3', 'T-4'))[0]).toMatch(/every open ticket would move out of PROJ-1/)
    // Finished tickets don't count as something left behind.
    expect(problems([t('T-1', { status: 'done' }), t('T-2')], build('All', 'T-2'))[0]).toMatch(/every open ticket would move out/)
  })

  it('refuses a build that waits on work after it', () => {
    expect(problems(tickets, build('Early', 'T-1'))).toEqual(["T-2 (PROJ-1) is blocked by T-1, which would move to the later build 1 (Early) — a build can't wait on work that comes after it"])
    expect(problems(tickets, build('A', 'T-3'), build('B', 'T-2'))[0]).toMatch(/T-3 \(build 1 \(A\)\) is blocked by T-2, which would move to the later build 2 \(B\)/)
    // A finished blocker gates nothing.
    expect(problems([t('T-1', { status: 'merged' }), t('T-2', { blockedBy: ['t-1'] }), t('T-3')], build('Later', 'T-2'))).toEqual([])
  })
})

describe('a split names why each later build is its own', () => {
  const tickets = [t('T-1'), t('T-2')]
  it('refuses a build with no reason, and one whose reason is not a cut reason', () => {
    expect(splitProblems({ projectKey: 'PROJ-1', tickets, builds: [{ ...build('Later', 'T-2'), reason: '' }] })[0]).toMatch(/build 1 \(Later\) names no reason for the cut/)
    expect(coerceSplitBuilds([{ title: 'Later', tickets: ['T-2'], reason: 'too big', why: 'x' }])[0]).toMatchObject({ reason: '', why: 'x' })
  })
  it('keeps the reason and its few words', () => {
    expect(coerceSplitBuilds([{ title: 'Later', tickets: ['T-2'], reason: 'verify', why: ' the backfill ' }])[0]).toMatchObject({ reason: 'verify', why: 'the backfill' })
  })
})

describe('coerceSplitBuilds', () => {
  it('reads what was sent and drops the rest', () => {
    expect(coerceSplitBuilds(null)).toEqual([])
    expect(coerceSplitBuilds([{ title: '  Screens ', note: 7, tickets: ['T-1', 'T-1', '', 3, ' T-2 '] }, 'x'])).toEqual([
      { title: 'Screens', note: '', reason: '', why: '', tickets: ['T-1', 'T-2'] },
      { title: '', note: '', reason: '', why: '', tickets: [] },
    ])
  })

  it("says where a split-off build's work came from", () => {
    expect(splitNote('**Slice:** the screens', { key: 'PROJ-1', title: 'Checkout' })).toBe("**Slice:** the screens\n\nSplit from PROJ-1 Checkout — that project's docs (its spec among them) are this build's reference.")
    expect(splitNote('', { key: 'PROJ-1', title: 'Checkout' })).toMatch(/^Split from PROJ-1 Checkout/)
  })
})

describe('splitBlocker', () => {
  const project = (over: Partial<Project> = {}) => ({ key: 'PROJ-1', mode: 'standard', share: null, auto: null, ...over }) as Project

  it('splits a build project that is at rest', () => {
    expect(splitBlocker(project())).toBeNull()
    expect(splitBlocker(project({ auto: newAutoLoop('') }))).toBeNull()
  })

  it('refuses anything else', () => {
    expect(splitBlocker(project({ mode: 'plan' }))).toMatch(/only a build project is split/)
    expect(splitBlocker(project({ share: { side: 'creator' } as Project['share'] }))).toMatch(/shared/)
    expect(splitBlocker(project({ auto: { ...newAutoLoop(''), enabled: true } }))).toMatch(/auto mode/)
  })
})

describe('the push that ends a run', () => {
  it('follows every run that ends itself, and no run the human turned off', () => {
    expect(shipsOnEnd('complete')).toBe(true)
    expect(shipsOnEnd('stopped')).toBe(true)
    expect(shipsOnEnd('plan-finished')).toBe(true)
    expect(shipsOnEnd('turned-off')).toBe(false)
  })

  it('never pushes a review mirror or a record-only project', () => {
    expect(['prreview', 'planreview', 'monitor'].map((m) => hasNoRollupPr(m as Project['mode']))).toEqual([true, true, true])
    expect(['standard', 'plan', 'predeploy'].map((m) => hasNoRollupPr(m as Project['mode']))).toEqual([false, false, false])
  })

  it('belongs to the run that ended: a fresh loop state carries none', () => {
    const shipped = { at: 'a', ok: true, branch: 'b', base: 'main', url: 'u', created: false, why: '' }
    const ended = { ...newAutoLoop('a'), shipped }
    expect(newAutoLoop('b', ended).shipped).toBeNull()
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(ended)))?.shipped).toEqual(shipped)
    expect(coerceShipped({ ok: true })).toBeNull()
    expect(coerceShipped({ at: 'a', ok: 'yes', url: 3 })).toEqual({ at: 'a', ok: false, branch: '', base: '', url: '', created: false, why: '' })
  })
})

describe('the run plan builder may ask one thing', () => {
  it('proposes a split with the question tool and applies it only on a yes', () => {
    // The hand-off only opens the door — it is typed short so /jrunplan runs — and the skill says what may be asked and how.
    const text = resolveBuildPlanPrompt({ key: 'PROJ-1', title: 'Checkout', repo: '/r', integrationBranch: 'proj/x', prompts: {} } as any, {})
    expect(text).toMatch(/ask only what the skill says you may, with the question tool/)
    const skill = readFileSync(join(__dirname, '../.claude/skills/jrunplan/SKILL.md'), 'utf8')
    expect(skill).toMatch(/AskUserQuestion/)
    // A split is proposed for a second capability, with its reason — never for size.
    expect(skill).toMatch(/Propose it; never apply it on your own/)
    expect(skill).toContain('/register')
    expect(skill).toContain('/run-plan/split')
    expect(PROMPT_KIND_META['runplan:build'].hint).toMatch(/split/)
  })
})
