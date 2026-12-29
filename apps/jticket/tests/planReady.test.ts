// A plan's last step: ready its approved builds (TICK-1235). The pure rules —
// which builds, in which order, what each stacks on (app/utils/planReady.ts),
// the slot reading TICK-1230 decided (app/utils/fleetSlots.ts), the ADR checks
// — and the git half against real throwaway repos: ADRs committed onto a
// first build's branch without a checkout, pushed, and taken in by a stacked
// build when it syncs from upstream.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { findSlot, slotCandidates, slotValueOf, unknownSlotProblem, type SlotProject } from '../app/utils/fleetSlots'
import type { FleetEnvView } from '../app/utils/fleet'
import {
  adrBuilds,
  adrFilesProblems,
  adrsOf,
  adrPathProblem,
  registerLostLine,
  amendProblem,
  coercePlanReady,
  cuttingNow,
  READY_CUT_STALE_MS,
  readyIssues,
  readyingBuilds,
  readyRow,
  recordedAdrs,
  mergeAdrs,
  stackProblem,
  type PlanReady,
  type ReadyAdrs,
  type ReadyBuild,
  type ReadyProjectLike,
} from '../app/utils/planReady'
import type { Graph, GraphNode } from '../app/utils/graphs'
import { PROMPT_KIND_META, TICKET_PROMPT_KINDS, resolvePlanReadyPrompt } from '../app/utils/prompts'
import { PROMPT_KINDS as SERVER_PROMPT_KINDS } from '../server/utils/prompts'
import { commitFilesOnBranch, pushBranch } from '../server/utils/branchCommit'
import { mergeIntoBranch } from '../server/utils/integrationSync'
import { planSync } from '../app/utils/stacking'

// ── The slots ───────────────────────────────────────────────────────────────

const env = (id: string, over: Partial<FleetEnvView> = {}): FleetEnvView => ({
  id,
  name: id.replace('-', ' '),
  kind: id.startsWith('slot') ? 'slot' : 'main',
  exists: true,
  dir: `/r/${id}`,
  branch: '',
  dirty: 0,
  status: 'up',
  summary: '',
  url: '',
  facts: [],
  services: [],
  logs: [],
  actions: [],
  children: [],
  project: null,
  ticket: null,
  flags: [],
  ...over,
})
const proj = (key: string, slot: string | null, done = false): SlotProject => ({ key, done, vars: slot === null ? {} : { slot_environment: slot } })

describe('slotCandidates — free, idle or held (TICK-1230)', () => {
  it('reads a slot variable value off the environment id', () => {
    expect(slotValueOf({ id: 'slot-1', kind: 'slot' })).toBe('1')
    expect(slotValueOf({ id: 'main', kind: 'main' })).toBe('main')
    expect(slotValueOf({ id: 'slot-', kind: 'slot' })).toBe('slot-')
  })

  it('proposes the first free slot, then idle ones, held last', () => {
    const fleet = [
      env('main', { branch: 'master' }),
      env('slot-1', { branch: 'proj/PROJ-75-x', project: { key: 'PROJ-75', title: 'x', done: true } }),
      env('slot-2', { exists: false, status: 'free' }),
      env('slot-3', { branch: 'proj/PROJ-90-y', project: { key: 'PROJ-90', title: 'y', done: false } }),
    ]
    const choice = slotCandidates(fleet, [], 'slot_environment')
    expect(choice.proposed?.env).toBe('slot-2')
    expect(choice.slots.map((s) => [s.value, s.state])).toEqual([
      ['2', 'free'],
      ['main', 'idle'],
      ['1', 'idle'],
      ['3', 'held'],
    ])
    expect(choice.slots.find((s) => s.value === '1')?.why).toBe('idle: PROJ-75 is done')
    expect(choice.slots.find((s) => s.value === '3')).toMatchObject({ heldBy: ['PROJ-90'] })
  })

  it('treats an open project\'s slot variable as a reservation, whatever the environment shows', () => {
    const fleet = [env('slot-1', { branch: 'master' }), env('slot-2', { branch: 'master' })]
    const choice = slotCandidates(fleet, [proj('PROJ-97', '1'), proj('PROJ-75', '2', true)], 'slot_environment')
    expect(choice.slots.find((s) => s.value === '1')).toMatchObject({ state: 'held', heldBy: ['PROJ-97'] })
    // A done project reserves nothing.
    expect(choice.proposed?.value).toBe('2')
    // The build being asked for doesn't reserve against itself.
    expect(slotCandidates(fleet, [proj('PROJ-97', '1')], 'slot_environment', { exclude: 'PROJ-97' }).proposed?.value).toBe('1')
  })

  it('holds a slot whose branch is an open ticket\'s, and idles one whose ticket is finished', () => {
    const t = (status: string, finished: boolean) => ({ key: 'TICK-5', title: 't', status, finished, projectKey: 'PROJ-1' })
    expect(slotCandidates([env('slot-1', { branch: 'tick/TICK-5', ticket: t('in_progress', false) })], [], 'v').slots[0]!.state).toBe('held')
    expect(slotCandidates([env('slot-1', { branch: 'tick/TICK-5', ticket: t('merged', true) })], [], 'v').slots[0]).toMatchObject({ state: 'idle', why: 'idle: TICK-5 is merged' })
  })

  it('lets go of a slot when its project ships, and holds it again once work is back on it', () => {
    const fleet = [env('slot-1', { branch: 'proj/PROJ-9-x', project: { key: 'PROJ-9', title: 'x', done: false } })]
    const of = (over: Partial<SlotProject>) => slotCandidates(fleet, [{ ...proj('PROJ-9', '1'), ...over }], 'v').slots[0]!
    expect(of({ shipped: true })).toMatchObject({ state: 'idle', why: 'idle: PROJ-9 has shipped', block: '' })
    expect(of({})).toMatchObject({ state: 'held', block: 'claim', heldBy: ['PROJ-9'] })
    expect(of({ shipped: true, working: true })).toMatchObject({ state: 'held', block: 'claim' })
    expect(of({ running: true })).toMatchObject({ state: 'held', block: 'run' })
  })

  it('never offers a slot with something in it that would be lost or trodden on', () => {
    const one = (over: Partial<FleetEnvView>, opts = {}) => slotCandidates([env('slot-1', over)], [], 'v', opts).slots[0]!
    expect(one({ branch: 'master', dirty: 2 })).toMatchObject({ state: 'held', block: 'dirty', dirty: 2 })
    const child = (finished: boolean) => env('slot-1/wt', { ticket: { key: 'TICK-5', title: 't', status: finished ? 'merged' : 'todo', finished, projectKey: 'PROJ-1' } })
    expect(one({ children: [child(false)] })).toMatchObject({ state: 'held', block: 'sandboxes', heldBy: ['TICK-5'] })
    expect(one({ children: [child(true)] }).state).toBe('idle')
    // A branch nothing in jTicket owns: only one already in the default branch may be switched away from.
    expect(one({ branch: 'metrics' }, { landed: () => false })).toMatchObject({ state: 'held', block: 'branch' })
    expect(one({ branch: 'metrics' }, { landed: () => true }).state).toBe('idle')
  })

  it('never offers a reserved slot, nor lets one be picked; a graph run keeps its own from everyone else', () => {
    const fleet = [env('slot-1', { reserved: { why: 'metrics' } }), env('slot-2'), env('slot-3')]
    const choice = slotCandidates(fleet, [], 'v', { leases: [{ graph: 'G-1', value: '2' }] })
    expect(choice.slots.map((s) => [s.value, s.state, s.block])).toEqual([['3', 'idle', ''], ['2', 'held', 'graph'], ['1', 'reserved', 'reserved']])
    expect(unknownSlotProblem(choice, '1')).toContain('reserved: metrics')
    expect(slotCandidates(fleet, [], 'v', { leases: [{ graph: 'G-1', value: '2' }], graph: 'G-1' }).proposed?.value).toBe('2')
  })

  it('offers only the values the worktree guide accepts, and proposes none when nothing is free or idle', () => {
    const fleet = [env('main', { branch: 'master' }), env('slot-1', { project: { key: 'PROJ-1', title: '', done: false }, branch: 'b' })]
    const choice = slotCandidates(fleet, [], 'slot_environment', { allowed: ['1', '2'] })
    expect(choice.slots.map((s) => s.env)).toEqual(['slot-1'])
    expect(choice.proposed).toBeNull()
  })

  it('never proposes two builds asked in the same round the same slot', () => {
    const fleet = [env('slot-1', { exists: false }), env('slot-2', { exists: false })]
    const first = slotCandidates(fleet, [], 'v', { exclude: 'B1' })
    expect(first.proposed?.value).toBe('1')
    const second = slotCandidates(fleet, [], 'v', { exclude: 'B2', pending: [{ key: 'B1', value: '1' }] })
    expect(second.proposed?.value).toBe('2')
    expect(second.slots.find((s) => s.value === '1')).toMatchObject({ state: 'held', heldBy: ['B1'], why: 'proposed to B1 in the same questions' })
    // A build's own proposal doesn't hold against itself.
    expect(slotCandidates(fleet, [], 'v', { exclude: 'B1', pending: [{ key: 'B1', value: '1' }] }).proposed?.value).toBe('1')
  })

  it('knows a slot by value, id or name — and says which slots there are when it doesn\'t', () => {
    const choice = slotCandidates([env('slot-1'), env('slot-2')], [], 'v')
    expect(unknownSlotProblem(choice, '1')).toBe('')
    expect(unknownSlotProblem(choice, 'slot-2')).toBe('')
    expect(unknownSlotProblem(choice, '')).toBe('')
    expect(unknownSlotProblem(choice, '9')).toContain('its slots are 1, 2')
    // Stored as the guide reads it, however it was named.
    expect(findSlot(choice, 'slot-2')?.value).toBe('2')
    expect(findSlot(choice, 'slot 1')?.value).toBe('1')
    expect(findSlot(choice, '')).toBeNull()
  })
})

// ── Which builds, in which order ────────────────────────────────────────────

const node = (id: string, mode: string, projectId: string | null, stackOn: string | null = null): GraphNode => ({
  id,
  mode,
  projectId,
  title: id,
  note: '',
  enteredAt: null,
  enteredNote: '',
  enteredBriefing: null,
  stackOn,
})
const graph = (nodes: GraphNode[], edges: Array<[string, string]>): Pick<Graph, 'nodes' | 'edges'> => ({ nodes, edges: edges.map(([from, to]) => ({ from, to, reason: '' as const, why: '' })) })
const project = (id: string, over: Partial<ReadyProjectLike> = {}): ReadyProjectLike => ({ id, key: id.toUpperCase(), title: id, mode: 'standard', integrationBranch: '', ...over })

describe('readyingBuilds', () => {
  const projects = [project('plan', { mode: 'plan' }), project('b1'), project('b2'), project('b3'), project('side')]

  it('orders the plan\'s approved builds upstream first, each stacked on its upstream build', () => {
    const g = graph(
      [node('n3', 'standard', 'b3'), node('n2', 'standard', 'b2'), node('np', 'plan', 'plan'), node('n1', 'standard', 'b1'), node('nx', 'standard', null)],
      [['np', 'n1'], ['n1', 'n2'], ['n2', 'n3'], ['np', 'nx']],
    )
    const builds = readyingBuilds(g, 'np', projects)
    expect(builds.map((b) => [b.project.key, b.upstream?.project.key ?? null])).toEqual([
      ['B1', null],
      ['B2', 'B1'],
      ['B3', 'B2'],
    ])
    expect(builds.map(readyRow).map((r) => r.startsNow)).toEqual([true, false, false])
  })

  it('treats parallel builds as each starting now, and keeps a stackOn the node already holds', () => {
    const g = graph(
      [node('np', 'plan', 'plan'), node('n1', 'standard', 'b1'), node('n2', 'standard', 'b2'), node('n3', 'standard', 'b3', 'n2')],
      [['np', 'n1'], ['np', 'n2'], ['n1', 'n3'], ['n2', 'n3']],
    )
    const builds = readyingBuilds(g, 'np', projects)
    expect(builds.map((b) => [b.project.key, b.upstream?.project.key ?? null])).toEqual([
      ['B1', null],
      ['B2', null],
      ['B3', 'B2'],
    ])
  })

  it('leaves out done builds, and builds the plan doesn\'t lead to', () => {
    const done = [project('plan', { mode: 'plan' }), project('b1', { doneAt: '2026-12-01' }), project('b2')]
    const g = graph([node('np', 'plan', 'plan'), node('n1', 'standard', 'b1'), node('n2', 'standard', 'b2')], [['np', 'n1'], ['n1', 'n2']])
    expect(readyingBuilds(g, 'np', done).map((b) => [b.project.key, b.upstream])).toEqual([['B2', null]])
    const loose = graph([node('np', 'plan', 'plan'), node('n2', 'standard', 'b2')], [])
    expect(readyingBuilds(loose, 'np', done)).toEqual([])
  })

  it('skips a stacked build whose upstream has no branch, with why', () => {
    expect(stackProblem({ upstream: '' }, null)).toBe('')
    expect(stackProblem({ upstream: 'B1' }, 'proj/b1')).toBe('')
    expect(stackProblem({ upstream: 'B1' }, '')).toBe('its upstream B1 has no integration branch to stack on')
  })
})

// ── The ADRs ────────────────────────────────────────────────────────────────

const row = (key: string, over: Partial<ReadyBuild> = {}): ReadyBuild => ({
  nodeId: `n-${key}`,
  projectId: key.toLowerCase(),
  key,
  title: key,
  upstream: '',
  startsNow: true,
  branch: `proj/${key}`,
  base: '',
  cut: 'cut',
  cutWhy: '',
  slot: null,
  connect: null,
  ...over,
})

describe('the ADRs', () => {
  const decisions = [
    { docKey: 'DOC-7', url: 'https://jticket.local/docs/DOC-7' },
    { docKey: 'DOC-9', url: 'https://jticket.local/docs/DOC-9' },
  ]
  const adr = (doc: string, path: string, content = `See ${doc}.`) => ({ doc, path, content })

  it('go on every build that starts now and has a branch — never a stacked one (TICK-1262)', () => {
    const keys = (bs: ReadyBuild[]) => adrBuilds(bs).map((b) => b.key)
    expect(keys([row('B1', { cut: 'failed', branch: '' }), row('B2'), row('B3', { startsNow: false, upstream: 'B2' }), row('B4', { cut: 'already' }), row('B5', { cut: 'skipped', branch: '' })])).toEqual(['B2', 'B4'])
    expect(keys([row('B1', { startsNow: false })])).toEqual([])
  })

  it('keep one record per build: a round replaces its builds\' records, the rest stay, in the builds\' order', () => {
    const a = (key: string, commit: string): ReadyAdrs => ({ projectKey: key, branch: `proj/${key}`, commit, pushed: true, why: '', files: [], at: 'T' })
    expect(mergeAdrs([a('B2', 'old2'), a('B1', 'old1')], [a('B2', 'new2'), a('B3', 'new3')], [row('B1'), row('B2'), row('B3')]).map((x) => [x.projectKey, x.commit])).toEqual([
      ['B1', 'old1'],
      ['B2', 'new2'],
      ['B3', 'new3'],
    ])
  })

  it('accept one ADR per decision doc, each linking back to it', () => {
    expect(adrFilesProblems([adr('DOC-7', 'docs/adr/0001-a.md'), adr('doc-9', 'docs/adr/0002-b.md', 'https://jticket.local/docs/DOC-9')], decisions)).toEqual([])
  })

  it('name every way a set of ADRs goes wrong', () => {
    const problems = adrFilesProblems(
      [adr('DOC-7', 'docs/adr/a.md', 'no link here'), adr('DOC-7', 'docs/adr/b.md'), adr('DOC-3', 'x.md'), adr('DOC-9', 'docs/adr/a.md')],
      decisions,
    )
    expect(problems).toEqual([
      "DOC-7's ADR doesn't link back to its doc (https://jticket.local/docs/DOC-7)",
      'DOC-7 has more than one ADR',
      "DOC-3 is not one of the plan's decision docs",
      'docs/adr/a.md is used by two ADRs',
    ])
    expect(adrFilesProblems([adr('DOC-7', 'docs/adr/a.md')], decisions)).toEqual(['DOC-9 has no ADR'])
  })

  it('take one register beside them, at a safe path of its own', () => {
    const files = [adr('DOC-7', 'docs/adr/a.md'), adr('DOC-9', 'docs/adr/b.md')]
    const withRegister = (path: string, content = '| a |') => adrFilesProblems(files, decisions, { path, content })
    expect(withRegister('docs/adr/README.md')).toEqual([])
    expect(withRegister('../README.md')).toEqual(['../README.md: no empty, . or .. segments'])
    expect(withRegister('/etc/README.md')).toEqual(['/etc/README.md: give the path relative to the repo root'])
    expect(withRegister('package.json')).toEqual(['package.json: the ADR register is a .md file'])
    expect(withRegister('docs/adr/a.md')).toEqual(['docs/adr/a.md is used by an ADR and the register'])
    expect(withRegister('docs/adr/README.md', ' ')).toEqual(['the ADR register is empty'])
    // A second extra file has nowhere to go but `files`, where every file is a decision doc's.
    expect(adrFilesProblems([...files, adr('', 'docs/README.md')], decisions, { path: 'docs/adr/README.md', content: '| a |' })).toEqual([
      'docs/README.md names no decision doc — the one file beside the ADRs is the ADR register, sent as register',
    ])
  })

  it('a register only adds lines: the first one lost or moved is named', () => {
    const current = '# ADRs\n\n| # | Decision |\n|---|---|\n| 1 | One |\n| 2 | Two |\n\nEnd\n'
    expect(registerLostLine(current, current.replace('| 2 | Two |\n', '| 2 | Two |\n| 3 | Three |\n'))).toBe('')
    expect(registerLostLine(current, '# ADRs\n| #   | Decision |\n| --- | -------- |\n| 1   | One      |\n| 2   | Two      |\nEnd')).toBe('')
    expect(registerLostLine(current, current.replace('| 1 | One |\n', ''))).toBe('| 1 | One |')
    expect(registerLostLine(current, current.replace('| 1 | One |\n| 2 | Two |', '| 2 | Two |\n| 1 | One |'))).toBe('| 2 | Two |')
    expect(registerLostLine('', '| 1 | One |')).toBe('')
  })

  it('keep ADR paths inside the repo', () => {
    expect(adrPathProblem('docs/adr/0001-x.md')).toBe('')
    expect(adrPathProblem('/etc/x.md')).toContain('relative')
    expect(adrPathProblem('docs/../../x.md')).toContain('..')
    expect(adrPathProblem('.git/hooks/x.md')).toContain('.git')
    expect(adrPathProblem('docs/adr/x.txt')).toContain('.md')
  })

  it('recordedAdrs says where each decision was recorded, by doc key, in the record order (TICK-1292)', () => {
    const entry = (projectKey: string, branch: string, files: ReadyAdrs['files']): ReadyAdrs => ({ projectKey, branch, commit: 'c', pushed: true, why: '', files, at: 'T' })
    const got = recordedAdrs([
      entry('PROJ-2', 'proj/a', [{ path: 'docs/adr/0001-a.md', docKey: 'doc-7' }]),
      entry('PROJ-3', 'proj/b', [{ path: 'docs/adr/0001-a.md', docKey: 'DOC-7' }, { path: 'docs/adr/0002-b.md', docKey: 'DOC-9' }]),
      entry('PROJ-4', '', [{ path: 'docs/adr/0003-c.md', docKey: 'DOC-9' }]),
    ])
    expect(Object.fromEntries(got)).toEqual({
      'DOC-7': [
        { projectKey: 'PROJ-2', branch: 'proj/a', path: 'docs/adr/0001-a.md' },
        { projectKey: 'PROJ-3', branch: 'proj/b', path: 'docs/adr/0001-a.md' },
      ],
      'DOC-9': [{ projectKey: 'PROJ-3', branch: 'proj/b', path: 'docs/adr/0002-b.md' }],
    })
  })
})

// ── What the plan shows ─────────────────────────────────────────────────────

describe('readyIssues — which build, and why', () => {
  const record = (over: Partial<PlanReady> = {}): PlanReady => ({ startedAt: 'T', finishedAt: null, session: null, cuttingSince: null, sessionWhy: '', builds: [], adrs: [], sources: [], amended: [], summary: '', ...over })
  const source = (key: string, docKey = 'DOC-5') => ({ ticketId: `id-${key}`, ticketKey: key, buildKey: 'PROJ-4', copyKey: `C-${key}`, docKey })

  it('names each build left without a branch or a connect — never one with no slot, which it takes when its run starts', () => {
    const issues = readyIssues(
      record({
        finishedAt: 'T2',
        builds: [
          row('B1', { slot: { value: '', why: 'no slot free — slots 1 and 2 held by PROJ-a, PROJ-b', at: 'T' } }),
          row('B2', { slot: { value: '2', why: '', at: 'T' }, connect: { dispatched: false, why: 'the codebase has no worktree guide yet' } }),
          row('B3', { startsNow: false, upstream: 'B1', cut: 'skipped', cutWhy: 'its upstream B1 has no integration branch to stack on', branch: '' }),
          row('B4', { slot: { value: '1', why: '', at: 'T' }, connect: { dispatched: true, why: '' } }),
        ],
        adrs: [
          { projectKey: 'B1', branch: 'proj/B1', commit: 'abc', pushed: false, why: 'the push to origin failed: offline', files: [], at: 'T' },
          { projectKey: 'B2', branch: 'proj/B2', commit: 'def', pushed: true, why: '', files: [], at: 'T' },
        ],
      }),
    )
    expect(issues).toEqual([
      { key: 'B2', message: 'worktree not connected: the codebase has no worktree guide yet' },
      { key: 'B3', message: 'branch not cut: its upstream B1 has no integration branch to stack on' },
      { key: 'B1', message: 'ADRs: the push to origin failed: offline' },
      // B4 starts now too, and its branch never got them.
      { key: 'B4', message: 'ADRs: none committed onto its branch' },
    ])
  })

  it('forgets the ADR record of a build that no longer starts now — a Ready again stacked it, or its cut failed', () => {
    const stale = { projectKey: 'B2', branch: 'proj/B2', commit: '', pushed: false, why: 'not committed onto proj/B2: offline', files: [], at: 'T' }
    const kept = { projectKey: 'B1', branch: 'proj/B1', commit: 'abc', pushed: true, why: '', files: [], at: 'T' }
    const r = record({ builds: [row('B1'), row('B2', { startsNow: false, upstream: 'B1' }), row('B3', { cut: 'failed', branch: '', cutWhy: 'boom' })], adrs: [kept, stale, { ...stale, projectKey: 'B3' }] })
    expect(readyIssues(r)).toEqual([{ key: 'B3', message: 'branch not cut: boom' }])
    expect(adrsOf(r, 'B2')).toBeNull()
    expect(adrsOf(r, 'B1')).toEqual(kept)
    expect(mergeAdrs(r.adrs, [], adrBuilds(r.builds))).toEqual([kept])
  })

  it('says when the session never started, or finished without committing ADRs', () => {
    expect(readyIssues(record({ sessionWhy: 'herdr is down', builds: [row('B1')] }))).toEqual([{ key: '', message: 'No readying session: herdr is down' }])
    expect(readyIssues(record({ finishedAt: 'T2', builds: [row('B1')] }))).toEqual([
      { key: '', message: 'no ADRs were committed' },
    ])
  })

  it('names each source the session finished without amending — and a plan with no builds wants no ADRs', () => {
    const r = record({ finishedAt: 'T2', sources: [source('TICK-3'), source('TICK-7', '')], amended: [{ ticketId: 'id-TICK-3', ticketKey: 'TICK-3', docKey: 'DOC-5', described: false, at: 'T' }] })
    expect(readyIssues(r)).toEqual([{ key: '', message: 'TICK-7 on PROJ-4 was not amended with what C-TICK-7 decided' }])
    // While the session works, nothing is flagged yet.
    expect(readyIssues({ ...r, finishedAt: null })).toEqual([])
  })

  it('lets the session amend only a source it listed, and only while it is open', () => {
    const r = record({ sources: [source('TICK-3')] })
    expect(amendProblem(r, { id: 'id-TICK-3', key: 'TICK-3', status: 'in_progress' }, false)).toBeNull()
    expect(amendProblem(r, { id: 'id-TICK-3', key: 'TICK-3', status: 'merged' }, true)).toMatchObject({ status: 409, why: expect.stringContaining('only a source still open') })
    expect(amendProblem(r, { id: 'id-TICK-9', key: 'TICK-9', status: 'todo' }, false)).toMatchObject({ status: 400, why: expect.stringContaining('its sources are TICK-3') })
  })

  it('holds off a second readying while branches are being cut, until the mark is stale', () => {
    const at = Date.parse('2026-12-03T10:00:00Z')
    expect(cuttingNow(record({ cuttingSince: '2026-12-03T10:00:00Z' }), at + 60_000)).toBe(true)
    expect(cuttingNow(record({ cuttingSince: '2026-12-03T10:00:00Z' }), at + READY_CUT_STALE_MS)).toBe(false)
    expect(cuttingNow(record(), at)).toBe(false)
  })

  it('round-trips through the store, dropping what is not a record', () => {
    const r = record({
      builds: [row('B1', { slot: { value: '1', why: 'w', at: 'T' } })],
      session: { agent: 'a', paneId: 'p', startedAt: 'T' },
      sources: [source('TICK-3')],
      amended: [{ ticketId: 'id-TICK-3', ticketKey: 'TICK-3', docKey: 'DOC-5', described: true, at: 'T' }],
    })
    expect(coercePlanReady(JSON.parse(JSON.stringify(r)))).toEqual(r)
    // A record from before the amendments reads with none.
    expect(coercePlanReady({ startedAt: 'T', builds: [], sources: [{ ticketKey: 'x' }] })).toMatchObject({ sources: [], amended: [] })
    // A record from when only the first build carried the ADRs held one object.
    const one = { projectKey: 'B1', branch: 'proj/B1', commit: 'abc', pushed: true, why: '', files: [{ path: 'docs/adr/0001-a.md', docKey: 'DOC-7' }], at: 'T' }
    expect(coercePlanReady({ startedAt: 'T', builds: [], adrs: one })?.adrs).toEqual([one])
    expect(coercePlanReady({ startedAt: 'T', builds: [], adrs: null })?.adrs).toEqual([])
    expect(coercePlanReady({ startedAt: 'T', builds: [], adrs: [one, { branch: 'x' }] })?.adrs).toEqual([one])
    expect(coercePlanReady(null)).toBeNull()
    expect(coercePlanReady({ builds: [] })).toBeNull()
    expect(coercePlanReady({ startedAt: 'T', builds: [{ key: 'x' }, row('B1', { cut: 'bogus' as never })] })?.builds).toEqual([row('B1', { cut: 'skipped' })])
  })
})

describe('the ticketplan:ready prompt', () => {
  it('is a project-level Plan hand-off on both sides', () => {
    expect(SERVER_PROMPT_KINDS).toContain('ticketplan:ready')
    expect(TICKET_PROMPT_KINDS).not.toContain('ticketplan:ready')
    expect(PROMPT_KIND_META['ticketplan:ready']).toMatchObject({ group: 'Plan', level: 'project' })
  })

  it('points the session at the readying endpoints and has it ask nothing', () => {
    const text = resolvePlanReadyPrompt({ key: 'PROJ-1', title: 'Cart plan', repo: '~/code/cart', integrationBranch: '', prompts: {} } as never, {})
    expect(text).toContain('/api/projects/PROJ-1/ticket-plan/ready')
    expect(text).toContain('/ticket-plan/ready/adrs')
    // A 409 is never a reason to re-path an ADR a build already carries (TICK-1292).
    expect(text).toContain('never renumber or re-path an ADR to get past a 409')
    expect(text).toContain('when the codebase keeps an ADR index')
    expect(text).toContain('send it with one row per new ADR')
    expect(text).toContain('with rows only added, at the place the index\'s own rule gives')
    expect(text).not.toContain('/ticket-plan/ready/slot')
    expect(text).toContain('each build takes one when its run starts')
    expect(text).toContain('/ticket-plan/ready/report')
    expect(text).not.toContain('AskUserQuestion')
    expect(text).toContain('/ticket-plan/ready/amend')
    expect(resolvePlanReadyPrompt({ key: 'PROJ-1', title: 'T', repo: '/r', integrationBranch: '', prompts: { 'ticketplan:ready': 'ready {projectKey}' } } as never, {})).toBe('ready PROJ-1')
  })
})

// ── The git half: ADRs onto the first build, a stacked build syncs them in ──

describe('ADRs committed onto the first build reach a stacked build through Sync', () => {
  let repo: string
  let origin: string
  const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const git = (...args: string[]) => gitIn(repo, ...args)

  beforeEach(() => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'plan-ready-')))
    origin = join(root, 'origin.git')
    repo = join(root, 'clone')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
    execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' })
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    git('config', 'commit.gpgsign', 'false')
    git('checkout', '-q', '-b', 'main')
    writeFileSync(join(repo, 'app.txt'), 'app\n')
    git('add', 'app.txt')
    git('commit', '-q', '-m', 'init')
    git('push', '-q', 'origin', 'main')
    // The plan's builds, cut the way jTicket cuts them: empty, pushed, the second stacked on the first.
    git('branch', 'proj/first', 'main')
    git('push', '-q', '--set-upstream', 'origin', 'proj/first:proj/first')
    git('branch', 'proj/second', 'proj/first')
    git('push', '-q', '--set-upstream', 'origin', 'proj/second:proj/second')
  })

  const adrs = [
    { path: 'docs/adr/0001-slots.md', content: '# Slots\n\nFrom https://jticket.local/docs/DOC-7\n' },
    { path: 'docs/adr/0002-branches.md', content: '# Branches\n\nFrom DOC-9\n' },
  ]

  it('commits onto a branch checked out nowhere, pushes it, and a retry is a no-op', async () => {
    const out = await commitFilesOnBranch(repo, 'proj/first', adrs, 'PROJ-1 docs(adr): the plan')
    expect(out).toMatchObject({ ok: true, written: ['docs/adr/0001-slots.md', 'docs/adr/0002-branches.md'], unchanged: [], worktree: null })
    expect(git('show', 'proj/first:docs/adr/0001-slots.md')).toContain('DOC-7')
    expect(git('log', '-1', '--format=%s', 'proj/first')).toBe('PROJ-1 docs(adr): the plan')
    // The main checkout is untouched.
    expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(git('status', '--porcelain')).toBe('')
    expect(await pushBranch(repo, 'proj/first')).toEqual({ ok: true, why: '' })
    expect(gitIn(origin, 'rev-parse', 'proj/first')).toBe(git('rev-parse', 'proj/first'))

    expect(await commitFilesOnBranch(repo, 'proj/first', adrs, 'again')).toMatchObject({ ok: true, commit: '', written: [], unchanged: adrs.map((a) => a.path) })
    expect(await commitFilesOnBranch(repo, 'proj/first', [{ path: adrs[0]!.path, content: 'other' }], 'clash')).toMatchObject({ ok: false, reason: 'exists' })
    expect(await commitFilesOnBranch(repo, 'proj/none', adrs, 'x')).toMatchObject({ ok: false, reason: 'missing' })
    // A comma in a path is just a character.
    expect(await commitFilesOnBranch(repo, 'proj/first', [{ path: 'docs/adr/0003-a,b.md', content: 'DOC-7\n' }], 'comma')).toMatchObject({ ok: true, written: ['docs/adr/0003-a,b.md'] })
    expect(git('show', 'proj/first:docs/adr/0003-a,b.md')).toBe('DOC-7')
  })

  it('moves a clean worktree holding the branch along, and refuses a dirty one', async () => {
    const wt = join(repo, '..', 'wt-first')
    git('worktree', 'add', '-q', wt, 'proj/first')
    mkdirSync(join(wt, 'scratch'), { recursive: true })
    writeFileSync(join(wt, 'scratch', 'x.txt'), 'dirty\n')
    expect(await commitFilesOnBranch(repo, 'proj/first', adrs, 'x')).toMatchObject({ ok: false, reason: 'dirty-worktree' })
    execFileSync('rm', ['-r', join(wt, 'scratch')])
    const out = await commitFilesOnBranch(repo, 'proj/first', adrs, 'x')
    expect(out).toMatchObject({ ok: true, worktree: wt })
    expect(gitIn(wt, 'status', '--porcelain')).toBe('')
    expect(gitIn(wt, 'show', 'HEAD:docs/adr/0002-branches.md')).toContain('DOC-9')
  })

  it('a stacked build carries the ADRs after a sync from upstream', async () => {
    await commitFilesOnBranch(repo, 'proj/first', adrs, 'PROJ-1 docs(adr): the plan')
    await pushBranch(repo, 'proj/first')
    const plan = planSync({ integrationBase: 'proj/first', defaultBranch: 'main', upstream: { merged: false, why: '' } as never })
    expect(plan.case).toBe('upstream-open')
    const out = await mergeIntoBranch(repo, { branch: 'proj/second', plan, message: 'sync' })
    expect(out).toMatchObject({ ok: true, kind: 'fast-forward' })
    expect(git('show', 'proj/second:docs/adr/0001-slots.md')).toContain('DOC-7')
    expect(git('show', 'proj/second:docs/adr/0002-branches.md')).toContain('DOC-9')
  })
})
