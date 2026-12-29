import { describe, expect, it } from 'vitest'
import {
  cleanProjectVars,
  cutConnectPlan,
  hasProjectVars,
  knownProjectVars,
  mergeProjectVars,
  PROJECT_VAR_VALUE_CAP,
  PROJECT_VARS_MAX,
  projectVarKeyProblem,
  projectVarsPatch,
  projectVarValue,
  RESERVED_VAR_KEYS,
  rowsFromVars,
  slotVarChanged,
  varsFromRows,
} from '../app/utils/projectVars'
import {
  PROMPT_VAR_HINTS,
  projectVarsNote,
  renderPrompt,
  resolveBatchPrompt,
  resolveConnectPrompt,
  resolveMergePrompt,
  resolveTicketPrompt,
  ticketPromptVars,
} from '../app/utils/prompts'
import type { Project, Ticket } from '../app/composables/useTracker'

// Project variables are free-form on purpose — jTicket gives them no meaning.
// What it does promise: a variable is stored as one line of text under a name
// a template can render, it reaches every hand-off of its project, and a
// project without any fires exactly what it fired before.

const ticket = (over: Partial<Ticket> = {}): Ticket =>
  ({ id: 't1', key: 'TICK-42', title: 'Persist the cart', labels: ['afk'], type: 'task', branch: '', prompt: '', promptMode: '', ...over }) as Ticket

const project = (over: Partial<Project> = {}): Project =>
  ({
    id: 'p1',
    key: 'PROJ-1',
    title: 'Checkout',
    mode: 'standard',
    repo: '~/code/checkout',
    integrationBranch: 'proj-1-integration',
    prompts: {},
    ...over,
  }) as Project

describe('a variable name', () => {
  it('is anything a {placeholder} can match', () => {
    expect(projectVarKeyProblem('slot_environment')).toBeNull()
    expect(projectVarKeyProblem('_x9')).toBeNull()
    expect(projectVarKeyProblem('Region')).toBeNull()
  })

  it('is refused when a template could not render it', () => {
    expect(projectVarKeyProblem('')).toMatch(/needs a name/)
    expect(projectVarKeyProblem('slot-environment')).toMatch(/not a usable name/)
    expect(projectVarKeyProblem('slot environment')).toMatch(/not a usable name/)
    expect(projectVarKeyProblem('1st')).toMatch(/not a usable name/)
    expect(projectVarKeyProblem('x'.repeat(49))).toMatch(/too long/)
  })

  it("cannot shadow one of jTicket's own prompt variables", () => {
    expect(RESERVED_VAR_KEYS).toEqual(Object.keys(PROMPT_VAR_HINTS))
    for (const name of ['key', 'repo', 'branch', 'integrationBranch', 'worktreeGuide']) {
      expect(projectVarKeyProblem(name)).toMatch(/jTicket's own/)
    }
  })
})

describe('a variable value', () => {
  it('is stored as text, whatever scalar was sent', () => {
    expect(projectVarValue('main')).toBe('main')
    expect(projectVarValue(1)).toBe('1')
    expect(projectVarValue(0)).toBe('0')
    expect(projectVarValue(true)).toBe('true')
    expect(projectVarValue({ n: 1 })).toBe('')
    expect(projectVarValue(null)).toBe('')
  })

  it('is one line — a newline in a hand-off submits it early', () => {
    expect(projectVarValue('  eu \n west\t1 ')).toBe('eu west 1')
    expect(projectVarValue('x'.repeat(500))).toHaveLength(PROJECT_VAR_VALUE_CAP)
  })
})

describe('cleanProjectVars (what the store loads)', () => {
  it('keeps well-named variables with a value and drops the rest', () => {
    expect(cleanProjectVars({ slot_environment: 1, region: ' eu ', 'bad-name': 'x', empty: '', key: 'shadow', obj: {} })).toEqual({
      slot_environment: '1',
      region: 'eu',
    })
  })

  it('reads anything that is not an object as none', () => {
    expect(cleanProjectVars(undefined)).toEqual({})
    expect(cleanProjectVars(null)).toEqual({})
    expect(cleanProjectVars(['a'])).toEqual({})
    expect(cleanProjectVars('slot=1')).toEqual({})
  })

  it('caps how many a project holds', () => {
    const many = Object.fromEntries(Array.from({ length: PROJECT_VARS_MAX + 5 }, (_, i) => [`v${i}`, 'x']))
    expect(Object.keys(cleanProjectVars(many))).toHaveLength(PROJECT_VARS_MAX)
  })
})

describe('mergeProjectVars (create and PATCH)', () => {
  it('sets what is sent and keeps what is not', () => {
    expect(mergeProjectVars({ slot_environment: '1' }, { region: 'eu' })).toEqual({
      vars: { slot_environment: '1', region: 'eu' },
      problems: [],
    })
    expect(mergeProjectVars({ slot_environment: '1' }, { slot_environment: 2 }).vars).toEqual({ slot_environment: '2' })
  })

  it("drops a variable sent '' or null", () => {
    expect(mergeProjectVars({ slot_environment: '1', region: 'eu' }, { slot_environment: '', region: null }).vars).toEqual({})
  })

  it('reports a name it cannot use instead of dropping it quietly', () => {
    const merged = mergeProjectVars({}, { 'slot-environment': '1', repo: '/x', ok: 'yes', list: ['a'] })
    expect(merged.vars).toEqual({ ok: 'yes' })
    expect(merged.problems).toHaveLength(3)
  })

  it('refuses a body that is not a name → value object', () => {
    expect(mergeProjectVars({ a: '1' }, 'slot=1').problems).toHaveLength(1)
    expect(mergeProjectVars({ a: '1' }, ['slot']).problems).toHaveLength(1)
    expect(mergeProjectVars({ a: '1' }, undefined)).toEqual({ vars: { a: '1' }, problems: [] })
  })
})

describe('the form rows', () => {
  it('round-trip a project’s variables', () => {
    const vars = { slot_environment: '1', region: 'eu' }
    expect(varsFromRows(rowsFromVars(vars))).toEqual({ vars, problems: [] })
    expect(rowsFromVars(undefined)).toEqual([])
  })

  it('ignore a blank row and flag a half-typed, repeated or badly named one', () => {
    expect(varsFromRows([{ key: '', value: '' }, { key: 'slot_environment', value: 'main' }])).toEqual({ vars: { slot_environment: 'main' }, problems: [] })
    expect(varsFromRows([{ key: 'slot_environment', value: '' }]).problems).toEqual(['"slot_environment" has no value'])
    expect(varsFromRows([{ key: 'a', value: '1' }, { key: 'a', value: '2' }]).problems).toEqual(['"a" is set twice'])
    expect(varsFromRows([{ key: 'a b', value: '1' }]).problems).toHaveLength(1)
  })

  it('turn an edit into a per-name patch', () => {
    expect(projectVarsPatch({ a: '1', b: '2', c: '3' }, { a: '1', b: '9', d: '4' })).toEqual({ b: '9', d: '4', c: '' })
    expect(projectVarsPatch({ a: '1' }, { a: '1' })).toEqual({})
    expect(projectVarsPatch(undefined, { a: '1' })).toEqual({ a: '1' })
  })
})

describe("knownProjectVars (what a codebase's other projects use)", () => {
  const projects: Parameters<typeof knownProjectVars>[0] = [
    { id: 'p1', repoPath: '/code/tnt', vars: { slot_environment: '1' } },
    { id: 'p2', repoPath: '/code/tnt', vars: { slot_environment: 'main', region: 'eu' } },
    { id: 'p3', repoPath: '/code/tnt', vars: { slot_environment: '1' } },
    { id: 'p4', repoPath: '/code/other', vars: { colour: 'red' } },
    { id: 'p5', repoPath: '/code/tnt' },
  ]

  it('lists names most-used first, each with the values seen', () => {
    expect(knownProjectVars(projects, '/code/tnt')).toEqual([
      { key: 'slot_environment', values: ['1', 'main'] },
      { key: 'region', values: ['eu'] },
    ])
  })

  it("leaves out other codebases and the project being edited", () => {
    expect(knownProjectVars(projects, '/code/tnt', 'p2')).toEqual([{ key: 'slot_environment', values: ['1'] }])
    expect(knownProjectVars(projects, '')).toEqual([])
  })
})

describe('variables in a hand-off', () => {
  it('render as {name} in any template', () => {
    const vars = ticketPromptVars(ticket(), project({ vars: { slot_environment: '2' } }))
    expect(renderPrompt('cut it in slot {slot_environment} of {repo}', vars)).toBe('cut it in slot 2 of ~/code/checkout')
  })

  it('never shadow a built-in, even if one got into the store', () => {
    const vars = ticketPromptVars(ticket(), project({ vars: { key: 'HIJACK', slot_environment: '2' } }))
    expect(vars.key).toBe('TICK-42')
  })

  it('leave a name the project has not set standing, like any unknown placeholder', () => {
    const vars = ticketPromptVars(ticket(), project())
    expect(renderPrompt('slot {slot_environment}', vars)).toBe('slot {slot_environment}')
  })

  it('are named at the end of every hand-off of the project', () => {
    const p = project({ vars: { slot_environment: '1', region: 'eu west' } })
    const note = projectVarsNote(p.vars, p.repo)
    expect(note).toContain('Project variables: slot_environment=1, region="eu west"')
    expect(note).not.toContain('\n')
    // The guide's address is in the note: told only "the worktree guide", sessions guessed the URL.
    expect(note).toContain('/api/repos/worktree?repo=')

    // A hand-off that opens with a command is typed short, so its note is one clause: the skill reads the guide.
    const short = projectVarsNote(p.vars, p.repo, true)
    expect(short).toBe('Project variables: slot_environment=1, region="eu west" (the worktree guide says what each means).')
    const ticketText = resolveTicketPrompt({ ticket: ticket(), project: p, mode: 'standard', target: 'local', defaults: {} }).text
    expect(ticketText.endsWith(short)).toBe(true)
    const own = resolveTicketPrompt({ ticket: ticket(), project: { ...p, prompts: { 'standard:local': 'build {key}' } }, mode: 'standard', target: 'local', defaults: {} }).text
    expect(own.endsWith(note)).toBe(true)
    expect(resolveMergePrompt(p, ['PR-1'], {}).endsWith(note)).toBe(true)
    expect(resolveConnectPrompt(p, {}).endsWith(note)).toBe(true)
  })

  it('are named with their values in the body of the connect prompt, not only at its end (TICK-1307)', () => {
    const p = project({ vars: { slot_environment: '2', region: 'eu west' } })
    const body = resolveConnectPrompt(p, {}).slice(0, -projectVarsNote(p.vars, p.repo).length)
    expect(body).toContain("slot_environment = 2: connect the branch in the environment or checkout that value names, as the guide's section on slot_environment says")
    expect(body).toContain('region = eu west:')
    expect(body).toContain('adopt that worktree only when it is the one these variables name')
    expect(body).not.toMatch(/\{\w+\}/)
    // With none, the session adopts what holds the branch already.
    const bare = resolveConnectPrompt(project(), {})
    expect(bare).toContain('The project sets no variables')
    expect(bare).not.toContain('Project variables:')
    // An override written before {connectVars} still gets them in its body.
    const over = resolveConnectPrompt(p, { 'worktree:connect': 'Connect {integrationBranch}.' })
    expect(over).toContain("slot_environment = 2: connect the branch")
    expect(over.startsWith('Connect proj')).toBe(true)
    expect(resolveConnectPrompt(project(), { 'worktree:connect': 'Connect {integrationBranch}.' })).not.toContain('sets no variables')
  })

  it('follow a ticket’s own replacing prompt too', () => {
    const p = project({ vars: { slot_environment: '1' } })
    const text = resolveTicketPrompt({
      ticket: ticket({ prompt: 'just do {key}', promptMode: 'replace' }),
      project: p,
      mode: 'standard',
      target: 'local',
      defaults: {},
    }).text
    expect(text).toBe(`just do TICK-42 ${projectVarsNote(p.vars, p.repo)}`)
  })

  it('are said once in a batch, not once per ticket', () => {
    const p = project({ vars: { slot_environment: '1' } })
    const handoffs = ['TICK-1', 'TICK-2'].map((key) => ({
      key,
      text: resolveTicketPrompt({ ticket: ticket({ key }), project: p, mode: 'standard', target: 'local', defaults: {} }).text,
    }))
    const text = resolveBatchPrompt(p, handoffs, {})
    expect(text.split('Project variables:')).toHaveLength(2)
    expect(text.endsWith(projectVarsNote(p.vars, p.repo))).toBe(true)
  })

  it('change nothing for a project with no variables', () => {
    const bare = { ticket: ticket(), mode: 'standard' as const, target: 'local' as const, defaults: {} }
    const without = resolveTicketPrompt({ ...bare, project: project() }).text
    expect(resolveTicketPrompt({ ...bare, project: project({ vars: {} }) }).text).toBe(without)
    expect(without).not.toContain('Project variables')
    expect(projectVarsNote(undefined)).toBe('')
    expect(projectVarsNote({})).toBe('')
    expect(hasProjectVars({})).toBe(false)
    expect(hasProjectVars({ a: '1' })).toBe(true)
  })
})

describe('cutConnectPlan (does cutting the branch also connect it?)', () => {
  const base = { asked: undefined, hasVars: false, hasGuide: true, linked: false }

  it('connects every cut unless told not to', () => {
    expect(cutConnectPlan(base)).toEqual({ dispatch: true, why: '' })
    expect(cutConnectPlan({ ...base, asked: true })).toEqual({ dispatch: true, why: '' })
    expect(cutConnectPlan({ ...base, asked: false })).toEqual({ dispatch: false, why: '' })
  })

  it('says why when a connect was wanted but the codebase has no guide', () => {
    const plan = cutConnectPlan({ ...base, hasGuide: false })
    expect(plan.dispatch).toBe(false)
    expect(plan.why).toMatch(/no worktree guide/)
  })

  it('has nothing to do for a branch that is connected already, when the project has no variables', () => {
    expect(cutConnectPlan({ ...base, asked: true, linked: true })).toEqual({ dispatch: false, why: '' })
  })

  it('lets the session decide when the project has variables, even with the branch linked elsewhere (TICK-1307)', () => {
    expect(cutConnectPlan({ ...base, hasVars: true, linked: true })).toEqual({ dispatch: true, why: '' })
    expect(cutConnectPlan({ ...base, asked: true, hasVars: true, linked: true })).toEqual({ dispatch: true, why: '' })
    // Told not to, it still doesn't.
    expect(cutConnectPlan({ ...base, asked: false, hasVars: true, linked: true })).toEqual({ dispatch: false, why: '' })
  })
})

describe('slotVarChanged (does a variables change connect?)', () => {
  it('is true when the guide’s slot variable is set or changed to a value', () => {
    expect(slotVarChanged({}, { slot_environment: '2' }, 'slot_environment')).toBe(true)
    expect(slotVarChanged({ slot_environment: '1' }, { slot_environment: '2' }, 'slot_environment')).toBe(true)
  })

  it('is false for an unchanged, dropped or other variable — and for any variable when the guide names none', () => {
    expect(slotVarChanged({ slot_environment: '2' }, { slot_environment: '2' }, 'slot_environment')).toBe(false)
    expect(slotVarChanged({ slot_environment: '2' }, {}, 'slot_environment')).toBe(false)
    expect(slotVarChanged({}, { region: 'eu' }, 'slot_environment')).toBe(false)
    expect(slotVarChanged({}, { env_slot: '1' }, '')).toBe(false)
    expect(slotVarChanged(undefined, null, 'slot_environment')).toBe(false)
  })
})
