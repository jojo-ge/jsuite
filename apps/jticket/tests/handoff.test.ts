import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { HANDOFF_TYPED_MAX, PASTE_COLLAPSE_CHARS, handoffRestPointer, isCommandHandoff, runsSkill, skillFallback, splitHandoff } from '../app/utils/handoff'
import {
  PROMPT_KIND_META,
  resolveBuildPlanPrompt,
  resolveDeployPrompt,
  resolveContractPrompt, resolveGraphQuestionsPrompt,
  resolveMonitorPrompt,
  resolveTicketPlanPrompt,
  resolveTicketPrompt,
} from '../app/utils/prompts'
import { planReviewerPrompt } from '../app/utils/planReview'
import { sliceReportPrompt } from '../server/utils/sliceReport'
import { tourPrompt } from '../server/utils/tours'
import { GRAPH_RUN_PLAN_RIDER } from '../server/utils/graphRun'
import * as store from '../server/utils/store'
import { skillFile } from '../server/utils/skillFiles'
import * as ownership from '../server/utils/ownership'

// A hand-off is typed into a claude pane, and Claude Code collapses a typed
// paste of more than ~800 characters into pasted text — whose slash command
// never runs (app/utils/handoff.ts). These hold the two things that keep a
// command hand-off a command: the built-in ones are short, and any that is
// still long is cut, the rest fetched.

const ID = '0198a7c2-4d7e-7abc-8def-0123456789ab'
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

describe('which hand-offs length matters for', () => {
  it('is the ones that open with a slash command', () => {
    expect(isCommandHandoff('/jimplement TICK-1 in a worktree.')).toBe(true)
    expect(isCommandHandoff('  /jplan TICK-1')).toBe(true)
    expect(isCommandHandoff('Merge these local jTicket PRs…')).toBe(false)
    expect(isCommandHandoff('Work these, each /jimplement …')).toBe(false)
    // A path is not a command.
    expect(isCommandHandoff('/ is the root')).toBe(false)
  })

  it('knows which skill one runs, by the whole name', () => {
    expect(runsSkill('/jimplement TICK-1 in a worktree.', 'jimplement')).toBe(true)
    expect(runsSkill('/jimplement', 'jimplement')).toBe(true)
    expect(runsSkill('/jimplementor TICK-1', 'jimplement')).toBe(false)
    expect(runsSkill('/jplan-to-jtickets PROJ-1', 'jplan')).toBe(false)
    expect(runsSkill('/jplan TICK-1', 'jplan')).toBe(true)
    expect(runsSkill('Build it. /jimplement TICK-1', 'jimplement')).toBe(false)
    expect(runsSkill('', 'jimplement')).toBe(false)
  })

  it('keeps the typed budget under the collapse', () => {
    expect(HANDOFF_TYPED_MAX).toBeLessThan(PASTE_COLLAPSE_CHARS)
  })
})

describe('splitHandoff', () => {
  const sentence = (i: number) => `Sentence ${i} says something a session has to read before it starts the work.`
  const long = `/code-review the diff below. ${Array.from({ length: 30 }, (_, i) => sentence(i)).join(' ')}`

  it('leaves a short command hand-off, and any hand-off that opens with no command, as they were', () => {
    const short = '/jimplement TICK-1 in a worktree. Open a LOCAL PR in jTicket.'
    expect(splitHandoff(short, ID)).toEqual({ typed: short, rest: '' })
    const text = `Merge these PRs. ${long.slice(1)}`
    expect(text.length).toBeGreaterThan(HANDOFF_TYPED_MAX)
    expect(splitHandoff(text, ID)).toEqual({ typed: text, rest: '' })
    // Exactly at the budget: whole.
    const exact = `/x ${'a'.repeat(HANDOFF_TYPED_MAX - 3)}`
    expect(splitHandoff(exact, ID).rest).toBe('')
  })

  it('cuts a long one at a sentence: the head typed with where the rest is, nothing lost', () => {
    const { typed, rest } = splitHandoff(long, ID)
    expect(typed.length).toBeLessThanOrEqual(HANDOFF_TYPED_MAX)
    expect(typed.startsWith('/code-review the diff below. Sentence 0 ')).toBe(true)
    expect(typed.endsWith(handoffRestPointer(ID))).toBe(true)
    expect(typed).toContain(`jt get /api/handoffs/${ID}`)
    expect(typed).not.toContain('\n')
    const head = typed.slice(0, -handoffRestPointer(ID).length).trimEnd()
    // The head ends on a whole sentence, the rest starts on one, and together they are the hand-off.
    expect(head.endsWith('before it starts the work.')).toBe(true)
    expect(rest.startsWith('Sentence ')).toBe(true)
    expect(`${head} ${rest}`).toBe(long)
    // As much as fits is typed: one more sentence would not have.
    expect(head.length + 1 + sentence(0).length + 1 + handoffRestPointer(ID).length).toBeGreaterThan(HANDOFF_TYPED_MAX)
  })

  it('never types a newline: what follows the first one is fetched', () => {
    const { typed, rest } = splitHandoff('/jimplement TICK-1 in a worktree. Open a LOCAL PR.\n\nSkip the changelog.\nAnd the docs.', ID)
    expect(typed).toBe(`/jimplement TICK-1 in a worktree. Open a LOCAL PR. ${handoffRestPointer(ID)}`)
    expect(rest).toBe('Skip the changelog.\nAnd the docs.')
  })

  it('cuts one endless sentence at a word, so no key or path is split', () => {
    const endless = `/jorchestrate PROJ-1 — ${Array.from({ length: 200 }, (_, i) => `TICK-${1000 + i},`).join(' ')} done`
    const { typed, rest } = splitHandoff(endless, ID)
    expect(typed.length).toBeLessThanOrEqual(HANDOFF_TYPED_MAX)
    const head = typed.slice(0, -handoffRestPointer(ID).length).trimEnd()
    expect(head).toMatch(/TICK-\d{4},$/)
    expect(`${head} ${rest}`).toBe(endless)
  })

  it('does not take an abbreviation in a path or a URL for a sentence end', () => {
    const { typed } = splitHandoff(`/retro PROJ-1 in ~/code/app.v2/src with GET http://localhost:43000/api/x?y=1 first. ${long.slice(1)}`, ID)
    expect(typed.startsWith('/retro PROJ-1 in ~/code/app.v2/src with GET http://localhost:43000/api/x?y=1 first.')).toBe(true)
  })

  it('never cuts at a colon: a label stays with what it labels', () => {
    const filler = 'A sentence that fills the line up to where the cut has to fall, more or less. '.repeat(6)
    const { typed, rest } = splitHandoff(`/jimplement TICK-1 in a worktree. ${filler}Note 3: this sentence starts inside the room and ends outside it, so it is fetched whole, label and all — ${'x'.repeat(200)}.`, ID)
    expect(typed).not.toContain('Note 3:')
    expect(rest.startsWith('Note 3: this sentence')).toBe(true)
  })

  it('with no id to name the rest by, types it whole', () => {
    expect(splitHandoff(long, '')).toEqual({ typed: long, rest: '' })
  })
})

describe('the stored rest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jt-handoffs-'))
  let handoffs: typeof import('../server/utils/handoffs')
  beforeAll(async () => {
    vi.stubEnv('JSUITE_DATA_DIR', dir)
    handoffs = await import('../server/utils/handoffs')
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('is kept under the session id when a hand-off is cut, and read back whole', () => {
    const long = `/code-review the diff below. ${'One more sentence to read. '.repeat(60)}`.trim()
    const typed = handoffs.typedHandoff(long, ID)
    expect(typed.length).toBeLessThanOrEqual(HANDOFF_TYPED_MAX)
    const kept = handoffs.readHandoff(ID)!
    expect(kept.typed).toBe(typed)
    const note = skillFallback(long, skillFile)
    const head = typed.slice(0, -handoffRestPointer(ID).length).trimEnd()
    expect(`${(note ? head.slice(0, -note.length) : head).trimEnd()} ${kept.rest}`).toBe(long)
  })

  it('keeps nothing for a hand-off typed whole', () => {
    const other = '0198a7c2-4d7e-7abc-8def-00000000beef'
    expect(handoffs.typedHandoff('/no-such-skill TICK-1', other)).toBe('/no-such-skill TICK-1')
    expect(handoffs.typedHandoff('/jplan TICK-1', other)).toMatch(/^\/jplan TICK-1 \(If the skill didn't load, read and follow \/\S+\/jplan\/SKILL\.md\.\)$/)
    expect(handoffs.readHandoff(other)).toBeNull()
    expect(handoffs.readHandoff('../../etc/passwd')).toBeNull()
    expect(handoffs.readHandoff('')).toBeNull()
  })

  it('makes an id of its own when the dispatch gave none', () => {
    const long = `/retro the sessions. ${'One more sentence to read. '.repeat(60)}`.trim()
    const typed = handoffs.typedHandoff(long)
    const id = /\/api\/handoffs\/([\w-]+)/.exec(typed)![1]!
    expect(handoffs.readHandoff(id)?.rest.startsWith('One more sentence')).toBe(true)
  })
})

// Every hand-off jTicket builds that opens with one of its own skills' commands,
// at the size it has in a large project: a long branch, a capped codebase, a
// slice report, two variables, the run's rider. Each must be typed whole.
describe('the built-in command hand-offs fit the typed budget', () => {
  let loop: typeof import('../server/utils/autoLoop')
  beforeAll(async () => {
    for (const [name, fn] of Object.entries({ ...store, ...ownership })) if (typeof fn === 'function') vi.stubGlobal(name, fn)
    loop = await import('../server/utils/autoLoop')
  })

  const branch = 'tick-12345-a-branch-name-as-long-as-a-ticket-title-ever-makes-one'
  const project = {
    key: 'PROJ-1234',
    title: 'A project whose title runs to a full line of the board, as some do',
    repo: '~/code/some-company/the-monorepo',
    integrationBranch: 'proj/PROJ-1234-a-project-whose-title-runs-to-a-full-line',
    prompts: {},
    vars: { slot_environment: '12', region: 'eu-west-1' },
  }
  const ticket = { key: 'TICK-12345', title: 'A ticket', labels: ['afk'], acceptanceCriteria: Array.from({ length: 12 }, (_, i) => `Criterion ${i} holds, in a sentence of ordinary length.`) }
  const codebase = { prompts: {}, verifyCeiling: 'light' as const, knownFlakes: Array.from({ length: 12 }, (_, i) => ({ key: `GI-${i}`, file: `apps/web/tests/some/long/path/f${i}.test.ts`, test: `case ${i}`, seen: 3 })) }
  const auto = { lastSliceDoc: 'DOC-1234', phase: 'implementing', plan: { steps: [] } } as never
  const handoff = (mode: 'standard' | 'prreview' | 'research' | 'plan' | 'predeploy', target: 'local' | 'master' | 'integration' = 'local') =>
    resolveTicketPrompt({ ticket, project: mode === 'prreview' ? { ...project, integrationBranch: 'jreview/pr-12345' } : project, mode, target, defaults: {}, codebase, branch }).text

  const fits = (name: string, text: string) => {
    expect(text.startsWith('/'), `${name} opens with its command`).toBe(true)
    expect(text, `${name} is one line`).not.toContain('\n')
    expect(text.length, `${name} is ${text.length} characters: ${text}`).toBeLessThanOrEqual(HANDOFF_TYPED_MAX)
    // With the sentence naming its skill's file, as installed under a home folder.
    const note = skillFallback(text, (skill) => `/Users/some-longer-name/.claude/skills/${skill}/SKILL.md`)
    expect(note, `${name} names its skill's file`).toContain('/SKILL.md')
    const sent = splitHandoff(text, ID, HANDOFF_TYPED_MAX, note)
    expect(sent.rest, `${name} is typed whole: ${text.length} + ${note.length}`).toBe('')
    expect(sent.typed).toBe(`${text} ${note}`)
  }

  it('a ticket by hand: every target, a PR review fix, research, a Figure-out, a reproduction', () => {
    for (const target of ['local', 'master', 'integration'] as const) fits(`standard:${target}`, handoff('standard', target))
    fits('review:fix', handoff('prreview'))
    fits('research', handoff('research'))
    fits('plan', handoff('plan'))
    fits('predeploy', resolveTicketPrompt({ ticket: { ...ticket, labels: ['afk', 'reproduce'] }, project, mode: 'standard', target: 'local', defaults: {}, codebase, branch }).text)
  })

  it('a ticket under a run: the slice report and the run\'s rider ride along', () => {
    const local = handoff('standard')
    fits('the auto loop', `${loop.withSlice(auto, local)} ${loop.autoTicketInstruction(ticket.key, project.key, 'light', local)}`)
    const fix = handoff('prreview')
    fits('a PR review fix under the jButton', `${fix} ${loop.autoTicketInstruction(ticket.key, project.key, 'light', fix)}`)
    const research = handoff('research')
    fits('a research run', `${research} ${loop.researchTicketInstruction(ticket.key, project.key, research)}`)
    const plan = handoff('plan')
    fits('a Figure-out queue', `${plan} ${loop.figureOutTicketInstruction(ticket.key, project.key, plan)}`)
    fits('an orchestrator', loop.withSlice(auto, loop.orchestratorPrompt(project.key, 'implementing', Array.from({ length: 12 }, (_, i) => `TICK-${12340 + i}`), 4, 'opus', 'high', 2, 2)))
  })

  it('the project-level sessions: run plan, ticket plan, slice report, plan review, tour, monitors, deploys', () => {
    fits('runplan:build', resolveBuildPlanPrompt(project as never, {}))
    fits("runplan:build under a graph's run", `${resolveBuildPlanPrompt(project as never, {})} ${GRAPH_RUN_PLAN_RIDER}`)
    fits('ticketplan:build', resolveTicketPlanPrompt(project as never, {}))
    fits('a slice report', sliceReportPrompt({ project, step: 12, from: SHA_A, tip: SHA_B, tickets: ['TICK-12345', 'TICK-12346', 'TICK-12347', 'TICK-12348'], reviews: ['proj-1234-loop-3'], previousDoc: 'DOC-1233', job: '2026-12-30T01:23:45.678Z' } as never))
    const review = { key: 'plan-proj-1234-2026-12-27-1', subject: { kind: 'plan', projectKey: project.key, title: project.title }, reviewers: [{ n: 3, docKey: 'jreview-plan-proj-1234-2026-12-27-1-r3' }], workdir: '/Users/someone/code/some-company/the-monorepo', project: project.key, context: { brief: 'DOC-1234' } }
    fits('a plan reviewer', planReviewerPrompt(review as never, 3, '/Users/someone/code/jsuite/apps/jticket/.claude/skills/jreview-report/SKILL.md'))
    fits('a tour', tourPrompt(project.key, { head: branch, base: project.integrationBranch } as never, SHA_A, SHA_B))
    const monitor = { key: 'MON-123', name: 'Sentry errors in production', purpose: 'new errors in production since the last deploy, grouped by release' }
    const cb = { path: '/Users/someone/code/some-company/the-monorepo' }
    fits('monitor:discover', resolveMonitorPrompt('monitor:discover', { codebase: cb } as never, {}))
    fits('monitor:setup', resolveMonitorPrompt('monitor:setup', { codebase: cb, monitor } as never, {}))
    fits('monitor:run', resolveMonitorPrompt('monitor:run', { codebase: cb, monitor, run: { key: 'PROJ-1234', title: 'x' } } as never, {}))
    fits('graph:questions', resolveGraphQuestionsPrompt({ codebase: cb, graph: { key: 'G-123', title: project.title } }, {}))
    fits('contract:write', resolveContractPrompt(project as never, {}, undefined, '0191e1c4-9d2c-7c1f-a6a1-0a1b2c3d4e5f'))
    const deploy = { codebase: cb, deploy: { key: 'DEP-123', base: SHA_A, head: SHA_B }, project: { key: 'PROJ-1234', title: 'Post-deploy' } }
    fits('deploy:inspect', resolveDeployPrompt('deploy:inspect', deploy as never, {}))
    fits('deploy:notes', resolveDeployPrompt('deploy:notes', deploy as never, {}))
  })

  it('and the one that is not jSuite\'s skill is cut with its rules in the typed part', () => {
    // /retro is a global skill: what only this hand-off can say stays in it, and it is long.
    expect(PROMPT_KIND_META.retro.template.length).toBeGreaterThan(HANDOFF_TYPED_MAX)
    const text = PROMPT_KIND_META.retro.template.replaceAll('{projectKey}', project.key).replaceAll('{projectTitle}', project.title).replaceAll('{repo}', project.repo)
    const { typed, rest } = splitHandoff(text, ID)
    expect(typed.startsWith('/retro the sessions jTicket ran for project PROJ-1234')).toBe(true)
    expect(typed).toContain('Change no files and open no PR, and ask nothing')
    expect(typed.length).toBeLessThanOrEqual(HANDOFF_TYPED_MAX)
    expect(rest).toContain('/retro/findings')
    // The owner rules reach the session: name it, match by key whoever owns it, check its code, one finding per codebase.
    expect(rest).toContain('Name the owner of each finding')
    expect(rest).toContain('whichever codebase owns it')
    expect(rest).toContain('check it against the code of its owner')
    expect(rest).toContain('A fix that needs a change in two codebases is two findings')
    // And the rules for a fixed finding: a new one already fixed is dropped, one seen again never, and only a session that had the fix is named.
    expect(rest).toContain('drop any whose fix is already there')
    expect(rest).toContain('Never drop a fixed finding whose problem these sessions hit again')
    expect(rest).toContain('It ran with the fix: put that session\'s id in `session`')
    expect(rest).toContain('the fix\'s pull request was not on the default branch yet, or you can\'t tell: leave `session` out')
    expect(rest).toContain('names the other in its detail')
    expect(rest).toContain('"owner"')
  })
})
