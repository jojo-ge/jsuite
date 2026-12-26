import { describe, expect, it } from 'vitest'
import { PROMPT_KINDS as SERVER_KINDS } from '../server/utils/prompts'
import {
  PROMPT_GROUPS,
  PROMPT_KIND_META,
  PROMPT_KINDS,
  isDecisionGrilling,
  isFigureOut,
  heldFromAgents,
  isHumanWork,
  promptKindFor,
  promptKindsInGroup,
  promptTemplateFor,
  renderPrompt,
  resolveBatchPrompt,
  batchHandoffsText,
  resolveConnectPrompt,
  resolveKickoffPrompt,
  resolveBuildPlanPrompt,
  resolveMergePrompt,
  resolveTicketPrompt,
  implementBrief,
  criteriaSentence,
  TICKET_PROMPT_KINDS,
  waitsOnHuman,
  ticketPromptVars,
  worktreeGuideUrl,
  gateHealthNote,
  GATE_HEALTH_API,
  type PromptOverrides,
} from '../app/utils/prompts'
import { gateRetryRule, knownFlakesText, type KnownFlake } from '../app/utils/gateIssues'
import type { Project, Ticket } from '../app/composables/useTracker'

// The prompt layering is the whole feature: which kind a hand-off is, which of
// the four layers answers for it, and — critically — that an unconfigured
// jTicket still fires the exact strings it fired before overrides existed.

const ticket = (over: Partial<Ticket> = {}): Ticket =>
  ({
    id: 't1',
    key: 'TICK-42',
    title: 'Persist the cart',
    description: '',
    acceptanceCriteria: [],
    type: 'task',
    status: 'todo',
    projectId: 'p1',
    assignee: '',
    labels: ['afk'],
    resolution: '',
    blockedBy: [],
    comments: [],
    branch: '',
    prompt: '',
    promptMode: '',
    completedAt: null,
    origin: '',
    owner: '',
    transfer: '',
    transferAt: '',
    createdAt: '',
    updatedAt: '',
    ...over,
  }) as Ticket

const project = (over: Partial<Project> = {}): Project =>
  ({
    id: 'p1',
    key: 'PROJ-1',
    title: 'Checkout',
    description: '',
    mode: 'standard',
    repo: '~/code/checkout',
    integrationBranch: 'proj-1-integration',
    starred: false,
    share: null,
    prompts: {},
    createdAt: '',
    updatedAt: '',
    ...over,
  }) as Project

const resolve = (over: {
  ticket?: Partial<Ticket>
  project?: Partial<Project>
  mode?: Project['mode']
  target?: 'local' | 'master' | 'integration'
  defaults?: PromptOverrides
  codebase?: { prompts?: PromptOverrides; knownFlakes?: KnownFlake[] }
  branch?: string
} = {}) =>
  resolveTicketPrompt({
    ticket: ticket(over.ticket),
    project: project(over.project),
    mode: over.mode ?? 'standard',
    target: over.target ?? 'local',
    defaults: over.defaults ?? {},
    codebase: over.codebase,
    branch: over.branch,
  })

describe('the two PROMPT_KINDS lists', () => {
  // The server stores what the client renders; a kind on one side and not the
  // other is silently dropped on save, which is the worst possible failure.
  it('agree, kind for kind', () => {
    expect([...PROMPT_KINDS].sort()).toEqual([...SERVER_KINDS].sort())
  })

  it('every kind has meta, and every group holds at least one kind', () => {
    for (const kind of PROMPT_KINDS) expect(PROMPT_KIND_META[kind]?.template).toBeTruthy()
    for (const group of PROMPT_GROUPS) expect(promptKindsInGroup(group).length).toBeGreaterThan(0)
    expect(PROMPT_KINDS.every((k) => PROMPT_GROUPS.includes(PROMPT_KIND_META[k].group as never))).toBe(true)
  })
})

describe('promptKindFor', () => {
  it('follows the hand-off picker in standard mode', () => {
    expect(promptKindFor('standard', { labels: [] }, 'local')).toBe('standard:local')
    expect(promptKindFor('standard', { labels: [] }, 'master')).toBe('standard:master')
    expect(promptKindFor('standard', { labels: [] }, 'integration')).toBe('standard:integration')
  })

  it('a HITL decision ticket on a standard board is a grilling, whatever the picker says', () => {
    const decision = { labels: ['hitl'], type: 'decision' as const }
    for (const target of ['local', 'master', 'integration'] as const) {
      expect(promptKindFor('standard', decision, target)).toBe('standard:decision')
    }
    // An AFK decision is the agent's to make, and any other HITL ticket is still work with a PR.
    expect(promptKindFor('standard', { labels: ['afk'], type: 'decision' }, 'local')).toBe('standard:local')
    expect(promptKindFor('standard', { labels: ['hitl'], type: 'task' }, 'local')).toBe('standard:local')
    // Other modes keep their own hand-off.
    expect(promptKindFor('plan', decision, 'local')).toBe('plan')
    expect(PROMPT_KIND_META['standard:decision'].template).toMatch(/\/grilling.*No branch, no PR/)
  })

  // TICK-1223: a "Figure out: …" ticket holds decisions still to be made, so it is
  // grilled with the human wherever it sits — never handed to /jimplement.
  it('a HITL ticket titled "Figure out: …" is a grilling in a build, whatever its type', () => {
    for (const type of ['task', 'story', 'docs', 'decision'] as const) {
      const figureOut = { labels: ['hitl'], type, title: 'Figure out: account deletion' }
      for (const target of ['local', 'master', 'integration'] as const) {
        expect(promptKindFor('standard', figureOut, target)).toBe('standard:decision')
      }
      expect(promptKindFor('prreview', figureOut, 'local')).toBe('standard:decision')
    }
    // Research tickets are still researched, plans and todos keep their own hand-off.
    const figureOut = { labels: ['hitl'], type: 'task' as const, title: 'Figure out: account deletion' }
    expect(promptKindFor('research', figureOut, 'local')).toBe('research')
    expect(promptKindFor('plan', figureOut, 'local')).toBe('plan')
  })

  it('an AFK "Figure out: …" ticket dispatched by hand is a grilling too', () => {
    expect(promptKindFor('standard', { labels: ['afk'], type: 'task', title: 'Figure out: account deletion' }, 'local')).toBe('standard:decision')
  })

  it('the grilling hand-off cuts no branch and opens no PR', () => {
    const text = resolveTicketPrompt({
      ticket: ticket({ title: 'Figure out: account deletion', labels: ['hitl'], type: 'task' }),
      project: project(),
      mode: 'standard',
      target: 'local',
      defaults: {},
    })
    expect(text.kind).toBe('standard:decision')
    expect(text.text).toMatch(/No branch, no PR/)
    expect(text.text).not.toMatch(/\/jimplement|worktree/)
  })
})

describe('Figure-out tickets', () => {
  it('reads the title, case and spacing aside', () => {
    expect(isFigureOut({ title: 'Figure out: account deletion' })).toBe(true)
    expect(isFigureOut({ title: '  figure out : retention' })).toBe(true)
    expect(isFigureOut({ title: 'Figure-out: retention' })).toBe(true)
    expect(isFigureOut({ title: 'Figure out the retention policy' })).toBe(false)
    expect(isFigureOut({ title: 'Build: figure out: nothing' })).toBe(false)
    expect(isFigureOut({})).toBe(false)
  })

  it('a HITL decision is still a grilling; an AFK decision and a plain HITL task are not', () => {
    expect(isDecisionGrilling({ labels: ['hitl'], type: 'decision', title: 'Pick a queue' })).toBe(true)
    expect(isDecisionGrilling({ labels: ['afk'], type: 'decision', title: 'Pick a queue' })).toBe(false)
    expect(isDecisionGrilling({ labels: ['hitl'], type: 'task', title: 'Wire the queue' })).toBe(false)
    expect(isDecisionGrilling({ labels: ['afk'], type: 'task', title: 'Figure out: the queue' })).toBe(true)
  })

  it('needs the human — HITL, or a Figure-out ticket even when tagged AFK — so the loop never takes it', () => {
    expect(isHumanWork({ labels: ['hitl'], title: 'Wire the queue' })).toBe(true)
    expect(isHumanWork({ labels: ['afk'], title: 'Figure out: the queue' })).toBe(true)
    expect(isHumanWork({ labels: ['afk'], title: 'Wire the queue' })).toBe(false)
    expect(isHumanWork({ labels: ['afk'] })).toBe(false)
  })

  it('waitsOnHuman knows the mode: a research project\'s Figure-out ticket is researched, a build\'s is the human\'s', () => {
    const figureOut = { labels: ['afk'], title: 'Figure out: pricing model' }
    expect(waitsOnHuman('research', figureOut)).toBe(false)
    expect(waitsOnHuman('research', { labels: ['hitl'], title: 'Pricing' })).toBe(true)
    for (const mode of ['standard', 'prreview', undefined] as const) expect(waitsOnHuman(mode, figureOut)).toBe(true)
    expect(waitsOnHuman('standard', { labels: ['afk'], title: 'Wire the queue' })).toBe(false)
  })

  it('heldFromAgents adds a ticket paused by hand, in every mode', () => {
    expect(heldFromAgents('research', { labels: ['afk', 'paused'], title: 'Pricing' })).toBe(true)
    expect(heldFromAgents('standard', { labels: ['afk', 'paused'], title: 'Wire the queue' })).toBe(true)
    expect(heldFromAgents('research', { labels: ['afk'], title: 'Figure out: pricing model' })).toBe(false)
    expect(heldFromAgents('standard', { labels: ['afk'], title: 'Figure out: pricing model' })).toBe(true)
  })
})

describe('promptKindFor, other modes', () => {
  it('ignores the picker everywhere else', () => {
    expect(promptKindFor('plan', { labels: [] }, 'master')).toBe('plan')
    expect(promptKindFor('todo', { labels: [] }, 'master')).toBe('todo')
    expect(promptKindFor('predeploy', { labels: [] }, 'master')).toBe('predeploy')
  })

})

// Gate health's retry rule ends every hand-off that runs the checks (gateHealthNote) — here with no known flakes.
const GATE = ` ${gateRetryRule(GATE_HEALTH_API)}`

describe('the built-in prompts', () => {
  // These are the strings jTicket fired before overrides existed. If one of
  // them changes, an unconfigured install starts saying something new. Since
  // TICK-1314 a /jimplement hand-off ends with the implement brief after them.
  const brief = (kind: Parameters<typeof implementBrief>[1]) =>
    implementBrief(ticket(), kind, { repo: '~/code/checkout', worktreeGuide: worktreeGuideUrl('~/code/checkout') })

  // The brief's own words, pinned: the cases below build it with implementBrief.
  it('is the implement brief, word for word', () => {
    expect(brief('standard:local')).toBe(
      'TICK-42 lists no acceptance criteria: hold it to its description, and say in the resolution what you held it to. ' +
        "Skills: before your first edit, read ~/code/checkout's CLAUDE.md (or AGENTS.md) and the one nearest each path you will touch, and load every skill they name for those layers. " +
        'Proof: the resolution lists each criterion with the spec or check that proves it — for a test, you removed the line it serves and saw the case fail; a criterion with no proof goes under "Left" and becomes a follow-up ticket. ' +
        `The local PR: jt post /api/prs '{"ticket": "TICK-42", "description": "<the squash commit body>"}' (POST http://localhost:43000/api/prs); its answer carries the PR key, and TICK-42 is marked done only after that. ` +
        'To see the change running, never start, stop or restart the live app: run it from the worktree as the worktree guide (GET http://localhost:43000/api/repos/worktree?repo=~%2Fcode%2Fcheckout) says, or its CLAUDE.md where the guide is silent. ' +
        'If this hand-off reached you as pasted text rather than a running /jimplement command, do it directly: read ~/.claude/skills/jimplement/SKILL.md and follow it — do not call the Skill tool for jimplement.',
    )
  })

  it('is the local-PR hand-off, with and without a branch', () => {
    expect(resolve().text).toBe(
      '/jimplement TICK-42 in a worktree. Commit, then open a LOCAL PR in jTicket (POST /api/prs) — no push, no GitHub — and only once the PR exists and the work is complete mark the ticket done; then tear down the worktree. ' +
        brief('standard:local') +
        GATE,
    )
    expect(resolve({ branch: 'tick-42-cart' }).text).toBe(
      '/jimplement TICK-42 in a worktree on the existing branch tick-42-cart. Commit, then open a LOCAL PR in jTicket (POST /api/prs) — no push, no GitHub — and only once the PR exists and the work is complete mark the ticket done; then tear down the worktree. ' +
        brief('standard:local') +
        GATE,
    )
  })

  it('is the master and integration hand-offs', () => {
    expect(resolve({ target: 'master' }).text).toBe(
      '/jimplement TICK-42 in a worktree. When done open a PR to master and tear down the worktree. ' + brief('standard:master') + GATE,
    )
    expect(resolve({ target: 'integration' }).text).toBe(
      '/jimplement TICK-42 in a worktree and open a PR to the integration branch. When done tear down the worktree. ' +
        brief('standard:integration') +
        GATE,
    )
  })

  it('is the bare command in plan and predeploy mode', () => {
    expect(resolve({ mode: 'plan' }).text).toBe('/jplan TICK-42')
    expect(resolve({ mode: 'predeploy' }).text).toBe('/jreproduce TICK-42')
  })

  it("is the todo grilling, naming the ticket's key and title", () => {
    expect(resolve({ mode: 'todo' }).text).toBe(
      'Grill me about this todo — TICK-42: "Persist the cart". Read the ticket first ' +
        '(GET http://localhost:43000/api/tickets/TICK-42), then run /grilling here in the terminal — ' +
        'I answer in this pane. When the grilling finishes, write the decisions into ' +
        "TICK-42's resolution. No branch, no PR.",
    )
  })

  it('is the merge sweep', () => {
    expect(resolveMergePrompt(project(), ['PR-3', 'PR-4'], {})).toBe(
      'Merge these local jTicket PRs of PROJ-1 into its integration branch proj-1-integration, one at a time in the order given: PR-3, PR-4. ' +
        'Merge only the PRs listed here: if you see another open PR, leave it and say so when you finish — it may be open on purpose. ' +
        'For each one: POST http://localhost:43000/api/prs/<key>/merge. If a call is refused or denied (by jTicket or by your own permission checks), do not run it again: leave that PR unmerged and say why. ' +
        "On the first 409 conflict, stop there and merge no later PR until that one has landed: rebase that PR's head branch onto proj-1-integration in a scratch worktree of its own (git -C ~/code/checkout worktree add <scratch dir> <head branch>) — " +
        'never in the main checkout at ~/code/checkout, which other sessions share — and resolve the conflicts hunk by hunk, preserving both sides\' intent; never take a whole file with --ours or --theirs. ' +
        'Before you POST the merge again, run the tests that cover the files that conflicted (and typecheck or lint if the codebase has them) in that worktree, the way the codebase\'s docs say; then remove the scratch worktree, and only then go on to the next PR. ' +
        'Once a PR has landed its head branch is done with: if the merge answer names a headWorktree (the branch was still checked out somewhere), ' +
        "tear that worktree down the way the codebase's worktree guide says (GET http://localhost:43000/api/repos/worktree?repo=~%2Fcode%2Fcheckout; " +
        'with no guide, git worktree remove --force from ~/code/checkout) and delete the branch — uncommitted leftovers in a merged worktree are disposable. ' +
        'Never touch the worktree proj-1-integration itself is checked out in, or any worktree whose branch has not merged. ' +
        'Everything stays local — do not push or touch GitHub.',
    )
  })

  it('leaves the sweep\'s literal <key> alone — it is not a placeholder', () => {
    expect(resolveMergePrompt(project(), ['PR-3'], {})).toContain('/api/prs/<key>/merge')
  })

  it('is the run plan build — a project-level hand-off that names the plan API', () => {
    const text = resolveBuildPlanPrompt(project(), {})
    expect(text.startsWith("/jrunplan PROJ-1 — build PROJ-1 (Checkout)'s run plan.")).toBe(true)
    expect(text).toContain('PUT http://localhost:43000/api/projects/PROJ-1/run-plan ')
    expect(text).toContain('POST http://localhost:43000/api/projects/PROJ-1/run-plan/built')
    expect(text).toContain('~/code/checkout')
    expect(text).not.toContain('{')
    // A project override wins, like every other kind.
    expect(resolveBuildPlanPrompt({ ...project(), prompts: { 'runplan:build': 'plan {projectKey} with two orchestrators at most' } }, {})).toBe('plan PROJ-1 with two orchestrators at most')
  })
})

// TICK-1314: every /jimplement hand-off carries the ticket's criteria, the
// skills step, the proof rule and the sandbox / PR / pasted-dispatch recipe.
describe('the implement brief', () => {
  const criteria = ['The cart survives a refresh.', 'An empty cart\n  stores nothing.']

  it('lists the acceptance criteria verbatim, numbered, on one line', () => {
    const { text } = resolve({ ticket: { acceptanceCriteria: criteria } })
    expect(text).toContain("TICK-42's acceptance criteria, verbatim: (1) The cart survives a refresh. (2) An empty cart stores nothing.")
    expect(text).not.toContain('\n')
    expect(criteriaSentence('TICK-42', [])).toMatch(/^TICK-42 lists no acceptance criteria/)
    expect(criteriaSentence('TICK-42', ['  ', ''])).toMatch(/lists no acceptance criteria/)
  })

  it('names the step that maps the skills before the first edit', () => {
    expect(resolve().text).toContain("Skills: before your first edit, read ~/code/checkout's CLAUDE.md (or AGENTS.md)")
  })

  it('asks for a proof per criterion, and a follow-up for one without', () => {
    const { text } = resolve()
    expect(text).toContain('the resolution lists each criterion with the spec or check that proves it')
    expect(text).toContain('removed the line it serves and saw the case fail')
    expect(text).toContain('goes under "Left" and becomes a follow-up ticket')
  })

  it('carries the run-it-from-the-worktree, local PR and pasted-dispatch recipe', () => {
    const { text } = resolve()
    expect(text).toContain('never start, stop or restart the live app')
    expect(text).toContain(`jt post /api/prs '{"ticket": "TICK-42", "description": "<the squash commit body>"}'`)
    expect(text).toContain('do not call the Skill tool for jimplement')
    expect(text).toContain('GET http://localhost:43000/api/repos/worktree?repo=~%2Fcode%2Fcheckout')
    // A review fix opens a local PR too; a GitHub-PR hand-off gets no local PR call.
    expect(resolve({ mode: 'prreview' }).text).toContain('jt post /api/prs')
    expect(resolve({ target: 'master' }).text).not.toContain('jt post /api/prs')
    expect(resolve({ target: 'master' }).text).toContain('never start, stop or restart the live app')
  })

  // PROJ-114's review: jSuite's own tooling is jSuite's CLAUDE.md's to name, not every codebase's hand-off.
  it('names no one codebase\'s tooling', () => {
    for (const target of ['local', 'master', 'integration'] as const) {
      expect(resolve({ target }).text).not.toContain('./jsuite')
      expect(resolve({ target }).text).not.toContain('jTicket itself')
    }
  })

  it('follows /jimplement through every layer, and only /jimplement', () => {
    // An override that still runs /jimplement gets it; one that doesn't, or another kind, doesn't.
    expect(resolve({ project: { prompts: { 'standard:local': '/jimplement {key} quickly' } } }).text).toContain('acceptance criteria')
    expect(resolve({ ticket: { prompt: 'Skip the changelog.', promptMode: 'append' } }).text).toMatch(/Skip the changelog\. TICK-42 lists no acceptance criteria/)
    expect(resolve({ defaults: { 'standard:local': 'go build {key}' } }).text).toBe(`go build TICK-42${GATE}`)
    expect(resolve({ mode: 'plan' }).text).toBe('/jplan TICK-42')
    expect(resolve({ ticket: { title: 'Figure out: retention', labels: ['hitl'] } }).text).not.toContain('acceptance criteria')
  })

  it('sits before the project variables note, which still ends the hand-off', () => {
    const p = { vars: { slot_environment: '2' } } as Partial<Project>
    const { text } = resolve({ project: p })
    expect(text).toMatch(/do not call the Skill tool for jimplement\. Gate health: .* Project variables: slot_environment=2/)
  })
})

describe('the layers', () => {
  it('falls through to the built-in when nothing overrides', () => {
    const r = resolve()
    expect(r.layer).toBe('built-in')
    expect(r.custom).toBe(false)
  })

  it('prefers the global default over the built-in', () => {
    const r = resolve({ defaults: { 'standard:local': 'go build {key}' } })
    expect(r.text).toBe(`go build TICK-42${GATE}`)
    expect(r.layer).toBe('default')
    expect(r.custom).toBe(true)
  })

  it("prefers the project's override over the global default", () => {
    const r = resolve({
      project: { prompts: { 'standard:local': 'PROJ way: {key}' } },
      defaults: { 'standard:local': 'go build {key}' },
    })
    expect(r.text).toBe(`PROJ way: TICK-42${GATE}`)
    expect(r.layer).toBe('project')
  })

  it('only overrides the kind it names', () => {
    const defaults: PromptOverrides = { 'standard:master': 'master only {key}' }
    expect(resolve({ defaults, target: 'master' }).text).toBe(`master only TICK-42${GATE}`)
    expect(resolve({ defaults, target: 'local' }).layer).toBe('built-in')
  })

  it('appends a ticket\'s extras after the resolved prompt', () => {
    const r = resolve({
      ticket: { prompt: 'Skip the changelog.', promptMode: 'append' },
      project: { prompts: { 'standard:local': 'build {key}' } },
    })
    expect(r.text).toBe(`build TICK-42\n\nSkip the changelog.${GATE}`)
    expect(r.ticketMode).toBe('append')
  })

  it("replaces the resolved prompt with a ticket's own", () => {
    const r = resolve({
      ticket: { prompt: 'Just look at {key} and report back.', promptMode: 'replace' },
      project: { prompts: { 'standard:local': 'build {key}' } },
    })
    expect(r.text).toBe('Just look at TICK-42 and report back.')
    expect(r.ticketMode).toBe('replace')
    expect(r.custom).toBe(true)
  })

  it('ignores ticket text while the mode is off, and a mode with no text', () => {
    expect(resolve({ ticket: { prompt: 'a draft I have not turned on', promptMode: '' } }).custom).toBe(false)
    expect(resolve({ ticket: { prompt: '   ', promptMode: 'replace' } }).text).toContain('/jimplement TICK-42')
  })

  it('renders placeholders in the ticket\'s own text too', () => {
    // The implement brief follows the ticket's own text on a /jimplement hand-off.
    expect(
      resolve({
        ticket: { prompt: 'Work in {repo} off {integrationBranch}.', promptMode: 'append' },
        branch: 'tick-42-cart',
      }).text,
    ).toContain('\n\nWork in ~/code/checkout off proj-1-integration. TICK-42 lists no acceptance criteria')
  })

  it('lets a project override the merge sweep', () => {
    expect(resolveMergePrompt(project({ prompts: { merge: 'land {prs} on {integrationBranch}' } }), ['PR-1'], {})).toBe(
      'land PR-1 on proj-1-integration',
    )
  })
})

describe('renderPrompt', () => {
  it('leaves an unknown placeholder standing rather than blanking it', () => {
    expect(renderPrompt('{key} then {nonsense}', ticketPromptVars(ticket(), project()))).toBe('TICK-42 then {nonsense}')
  })

  it('substitutes every occurrence', () => {
    expect(renderPrompt('{key} {key} {key}', ticketPromptVars(ticket(), project()))).toBe('TICK-42 TICK-42 TICK-42')
  })

  it('renders an empty var as empty, not as the placeholder', () => {
    expect(renderPrompt('a{onBranch}b', ticketPromptVars(ticket(), project()))).toBe('ab')
  })
})

describe('promptTemplateFor', () => {
  it('treats a missing project as no override', () => {
    expect(promptTemplateFor('plan', null, {}).layer).toBe('built-in')
    expect(promptTemplateFor('plan', null, { plan: 'x' }).layer).toBe('default')
  })
})

describe('the codebase layer', () => {
  const codebase = { prompts: { 'standard:local': 'codebase {key}' } as PromptOverrides }

  it('sits between the project and the global default', () => {
    const defaults = { 'standard:local': 'global {key}' }
    expect(resolve({ defaults, codebase })).toMatchObject({ text: `codebase TICK-42${GATE}`, layer: 'codebase', custom: true })
    expect(resolve({ defaults, codebase, project: { prompts: { 'standard:local': 'project {key}' } } }).layer).toBe('project')
    expect(resolve({ defaults, codebase: { prompts: {} } }).layer).toBe('default')
  })

  it('is skipped when absent, so the old three-argument call is unchanged', () => {
    expect(promptTemplateFor('plan', null, {}, null).layer).toBe('built-in')
    expect(promptTemplateFor('plan', null, {}, { prompts: { plan: 'x' } })).toEqual({ template: 'x', layer: 'codebase' })
  })

  it('reaches the project-level sweep too', () => {
    expect(resolveMergePrompt(project(), ['PR-1'], {}, { prompts: { merge: 'land {prs}' } })).toBe('land PR-1')
  })
})

describe('worktree prompts', () => {
  it('are not ticket kinds', () => {
    expect(TICKET_PROMPT_KINDS).not.toContain('worktree:kickoff')
    expect(TICKET_PROMPT_KINDS).not.toContain('worktree:connect')
    expect(TICKET_PROMPT_KINDS).not.toContain('merge')
    expect(TICKET_PROMPT_KINDS).not.toContain('batch')
    expect(PROMPT_KIND_META['worktree:kickoff'].level).toBe('codebase')
  })

  it('are one line — herdr submits a newline early', () => {
    expect(PROMPT_KIND_META['worktree:kickoff'].template).not.toContain('\n')
    expect(PROMPT_KIND_META['worktree:connect'].template).not.toContain('\n')
  })

  it("point the kickoff at the codebase's guide, to read and to write", () => {
    const text = resolveKickoffPrompt({ path: '/code/checkout', prompts: {} }, {})
    const url = worktreeGuideUrl('/code/checkout')
    expect(url).toBe('http://localhost:43000/api/repos/worktree?repo=%2Fcode%2Fcheckout')
    expect(text).toContain(`GET ${url}`)
    expect(text).toContain(`PUT ${url}`)
    expect(text).toContain('/code/checkout')
    expect(text).not.toMatch(/\{\w+\}/)
  })

  it('let a codebase override its own kickoff, but no project can', () => {
    expect(resolveKickoffPrompt({ path: '/r', prompts: { 'worktree:kickoff': 'ask {repo}' } }, { 'worktree:kickoff': 'global' })).toBe('ask /r')
  })

  it("render the connect prompt with the project's branch, its link endpoint and the guide", () => {
    const text = resolveConnectPrompt({ ...project(), repoPath: '/Users/me/code/checkout' }, {})
    expect(text).toContain('proj-1-integration')
    expect(text).toContain('POST http://localhost:43000/api/projects/PROJ-1/worktree')
    expect(text).toContain(worktreeGuideUrl('/Users/me/code/checkout'))
    expect(text).not.toMatch(/\{\w+\}/)
  })

  it('expose the guide URL to ticket templates as {worktreeGuide}', () => {
    expect(ticketPromptVars(ticket(), project()).worktreeGuide).toBe(worktreeGuideUrl('~/code/checkout'))
    expect(ticketPromptVars(ticket(), null).worktreeGuide).toBe('')
  })
})

describe('the batch prompt (the board\'s One session button)', () => {
  const handoffs = [
    { key: 'TICK-1', text: '/jimplement TICK-1 in a worktree on the existing branch tick/TICK-1. Open a LOCAL PR.' },
    { key: 'TICK-2', text: 'Grill me about this todo — TICK-2: "Pick a cache".' },
  ]

  it('is a project-level Implementation kind, one line, every var advertised', () => {
    expect(PROMPT_KIND_META.batch.level).toBe('project')
    expect(PROMPT_KIND_META.batch.group).toBe('Build')
    expect(PROMPT_KIND_META.batch.template).not.toContain('\n')
    expect(PROMPT_KIND_META.batch.vars).toEqual(expect.arrayContaining(['keys', 'handoffs', 'projectKey']))
  })

  it('numbers the hand-offs in run order and keeps them on one line', () => {
    expect(batchHandoffsText([{ key: 'A-1', text: 'one\n  two' }, { key: 'A-2', text: ' three ' }])).toBe('[1/2] A-1: one two [2/2] A-2: three')
  })

  it('inlines each ticket\'s own resolved prompt, untouched, in order', () => {
    const text = resolveBatchPrompt(project(), handoffs, {})
    expect(text).toContain('PROJ-1 tickets in this one session')
    expect(text).toContain('in this order: TICK-1, TICK-2.')
    expect(text).toContain(`[1/2] TICK-1: ${handoffs[0]!.text}`)
    expect(text).toContain(`[2/2] TICK-2: ${handoffs[1]!.text}`)
    expect(text.indexOf('TICK-1:')).toBeLessThan(text.indexOf('TICK-2:'))
    expect(text).not.toMatch(/\{\w+\}/)
    expect(text).not.toContain('\n')
  })

  it('resolves the wrapper through the project, codebase and global layers', () => {
    expect(resolveBatchPrompt(project({ prompts: { batch: 'do {keys} as {handoffs}' } }), handoffs, { batch: 'global' })).toBe(
      `do TICK-1, TICK-2 as ${batchHandoffsText(handoffs)}`,
    )
    expect(resolveBatchPrompt(project(), handoffs, { batch: 'global {projectKey}' }, { prompts: { batch: 'codebase {projectKey}' } })).toBe('codebase PROJ-1')
    expect(resolveBatchPrompt(project(), handoffs, { batch: 'global {projectKey}' })).toBe('global PROJ-1')
  })
})

describe("Gate health's retry rule in the hand-offs", () => {
  const flakes: KnownFlake[] = Array.from({ length: 12 }, (_, i) => ({ key: `GI-${i + 1}`, file: `apps/web/tests/f${i}.test.ts`, test: `case ${i}`, seen: 12 - i }))
  const codebase = { knownFlakes: flakes }

  it('ends every hand-off that runs the checks, built-in or overridden, with the slash command still first', () => {
    for (const target of ['local', 'master', 'integration'] as const) {
      const { text } = resolve({ target, codebase })
      expect(text.startsWith('/jimplement TICK-42')).toBe(true)
      expect(text).toContain(gateRetryRule(GATE_HEALTH_API))
      expect(text).not.toContain('\n')
    }
    expect(resolve({ project: { prompts: { 'standard:local': 'my own way {key}' } }, codebase }).text).toContain('Gate health: a failing test is rerun')
    expect(resolve({ codebase: { prompts: { 'standard:local': 'codebase way {key}' }, knownFlakes: flakes } }).text).toContain('Known flakes here')
    // A PR review project's fix tickets run the checks too.
    expect(resolve({ mode: 'prreview', codebase }).text).toContain('Gate health:')
  })

  it('names up to ten known flakes by key, file and test, most seen first, and where to read the rest', () => {
    const { text } = resolve({ codebase })
    expect(text).toContain('GI-1 apps/web/tests/f0.test.ts › case 0')
    expect(text).toContain('GI-10 apps/web/tests/f9.test.ts › case 9')
    expect(text).not.toContain('GI-11 ')
    expect(text).toContain('and 2 more (all of them: GET http://localhost:43000/api/gate-health?repo=~%2Fcode%2Fcheckout)')
    expect(text).toBe(resolve({ codebase: {} }).text.replace(gateRetryRule(GATE_HEALTH_API), `${gateRetryRule(GATE_HEALTH_API)} ${knownFlakesText(flakes, 'http://localhost:43000/api/gate-health?repo=~%2Fcode%2Fcheckout')}`))
  })

  it('sits after the brief and before the project variables note', () => {
    const { text } = resolve({ codebase, project: { vars: { slot_environment: '2' } } })
    expect(text.indexOf('do not call the Skill tool')).toBeLessThan(text.indexOf('Gate health:'))
    expect(text.indexOf('Gate health:')).toBeLessThan(text.indexOf('Project variables:'))
  })

  it('stays off the kinds that run no checks, and off a ticket\'s own replacing text', () => {
    expect(resolve({ mode: 'plan', codebase }).text).toBe('/jplan TICK-42')
    expect(resolve({ mode: 'predeploy', codebase }).text).toBe('/jreproduce TICK-42')
    expect(resolve({ ticket: { title: 'Figure out: retention', labels: ['hitl'] }, codebase }).text).not.toContain('Gate health')
    expect(resolve({ ticket: { prompt: 'Just look at {key}.', promptMode: 'replace' }, codebase }).text).toBe('Just look at TICK-42.')
    expect(resolve({ ticket: { prompt: '/jimplement {key} my way', promptMode: 'replace' }, codebase }).text).toContain('Gate health:')
    expect(gateHealthNote('research', codebase, '~/x')).toBe('')
  })

  it('is said once in a batch, at its end, however many hand-offs carried it', () => {
    const one = resolve({ codebase, ticket: { key: 'TICK-1' } }).text
    const two = resolve({ codebase, ticket: { key: 'TICK-2' } }).text
    const text = resolveBatchPrompt(project(), [{ key: 'TICK-1', text: one }, { key: 'TICK-2', text: two }, { key: 'TICK-3', text: 'Grill me about TICK-3.' }], {}, codebase)
    expect(text.split('Gate health: a failing test').length - 1).toBe(1)
    expect(text.endsWith(gateHealthNote('standard:local', codebase, '~/code/checkout'))).toBe(true)
    // No hand-off that runs the checks: no rule.
    expect(resolveBatchPrompt(project(), [{ key: 'TICK-3', text: 'Grill me about TICK-3.' }], {}, codebase)).not.toContain('Gate health')
  })
})
