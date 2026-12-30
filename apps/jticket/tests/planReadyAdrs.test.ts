import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, Store, Ticket } from '../server/utils/store'
import type { PlanReady, ReadyBuild } from '../app/utils/planReady'

// A plan with several first builds commits its ADRs onto each of them
// (TICK-1262): commitPlanAdrs (server/utils/planReady.ts) over the real store
// in the per-worker throwaway data root and real throwaway git repos — a bare
// origin and its clone holding the builds' branches. Two builds start now
// (none upstream of the other), a third is stacked on the first and takes the
// ADRs in on Sync, so it gets no commit of its own. Nothing is stubbed but the
// repo resolver and the GitHub cache. The pure rules are tests/planReady.test.ts.

const BASE = 'https://jticket.local'

let storeMod: typeof import('../server/utils/store')
let ready: typeof import('../server/utils/planReady')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('newId', storeMod.newId)
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('forgetRepoGithub', () => {})
  vi.stubGlobal('JTICKET_PUBLIC', BASE)
  ready = await import('../server/utils/planReady')
})

let repo: string
let origin: string
const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const git = (...args: string[]) => gitIn(repo, ...args)
const oid = (ref: string) => git('rev-parse', ref)

function initRepos() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plan-ready-adrs-')))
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
  // Cut the way jTicket cuts them: two first builds off the default branch, the third stacked on the first.
  for (const [branch, from] of [['proj/a', 'main'], ['proj/b', 'main'], ['proj/c', 'proj/a']] as const) {
    git('branch', branch, from)
    git('push', '-q', 'origin', `${branch}:${branch}`)
  }
}

const proj = (store: Store, key: string, mode: string, over: Partial<Project> = {}): Project => {
  const ts = storeMod.now()
  const p = { id: storeMod.newId('proj'), key, title: `${key} title`, description: '', mode, repo, integrationBranch: '', integrationBase: '', share: null, prompts: {}, createdAt: ts, updatedAt: ts, ...over } as Project
  store.projects.push(p)
  return p
}

/** A decided Figure-out on the plan: its decision doc is what an ADR is written from. */
const decision = (store: Store, plan: Project, key: string, docKey: string): Ticket => {
  const ts = storeMod.now()
  const t = {
    id: storeMod.newId('tick'),
    key,
    title: `${key} title`,
    description: '',
    acceptanceCriteria: [],
    type: 'decision',
    status: 'done',
    projectId: plan.id,
    assignee: '',
    labels: ['hitl'],
    resolution: 'decided',
    blockedBy: [],
    comments: [],
    branch: '',
    prompt: '',
    promptMode: '',
    completedAt: ts,
    pickedUpAt: null,
    origin: '',
    owner: '',
    transfer: '',
    transferAt: '',
    createdAt: ts,
    updatedAt: ts,
    decisionDoc: { docId: `id-${docKey}`, docKey, documentKey: docKey.toLowerCase(), url: `${BASE}/e/${docKey.toLowerCase()}`, at: ts },
  } as Ticket
  store.tickets.push(t)
  return t
}

const buildRow = (p: Project, over: Partial<ReadyBuild> = {}): ReadyBuild => ({
  nodeId: `n-${p.key}`,
  projectId: p.id,
  key: p.key,
  title: p.title,
  upstream: '',
  startsNow: true,
  branch: p.integrationBranch,
  base: p.integrationBase ?? '',
  cut: 'cut',
  cutWhy: '',
  slot: null,
  connect: null,
  ...over,
})

function seed() {
  const store = storeMod.loadStore()
  store.projects = []
  store.tickets = []
  store.graphs = []
  const plan = proj(store, 'PROJ-1', 'plan')
  const a = proj(store, 'PROJ-2', 'standard', { integrationBranch: 'proj/a' })
  const b = proj(store, 'PROJ-3', 'standard', { integrationBranch: 'proj/b' })
  const c = proj(store, 'PROJ-4', 'standard', { integrationBranch: 'proj/c', integrationBase: 'proj/a' })
  decision(store, plan, 'TICK-1', 'DOC-7')
  decision(store, plan, 'TICK-2', 'DOC-9')
  const record: PlanReady = {
    startedAt: storeMod.now(),
    finishedAt: null,
    session: { agent: 'ready', paneId: 'p', startedAt: storeMod.now() },
    cuttingSince: null,
    sessionWhy: '',
    builds: [buildRow(a), buildRow(b), buildRow(c, { upstream: a.key, startsNow: false })],
    adrs: [],
    sources: [],
    amended: [],
    summary: '',
  }
  plan.ticketPlanReady = record
  storeMod.saveStore(store)
  return { plan, a, b, c }
}

const files = [
  { doc: 'DOC-7', path: 'docs/adr/0001-slots.md', content: `# Slots\n\nFrom ${BASE}/e/doc-7\n` },
  { doc: 'DOC-9', path: 'docs/adr/0002-branches.md', content: '# Branches\n\nFrom DOC-9\n' },
]
const recordOf = (planId: string) => storeMod.loadStore().projects.find((p) => p.id === planId)!.ticketPlanReady!

beforeEach(() => initRepos())

describe('commitPlanAdrs — every build that starts now carries the ADRs', () => {
  it('commits one ADR per decision doc onto each first build, pushes each, and records each — the stacked build gets none of its own', async () => {
    const { plan } = seed()
    const stackedBefore = oid('proj/c')
    const out = await ready.commitPlanAdrs(plan.key, { files })
    expect(out.ok).toBe(true)
    expect(out.builds.map((x) => [x.key, x.ok, x.written])).toEqual([
      ['PROJ-2', true, files.map((f) => f.path)],
      ['PROJ-3', true, files.map((f) => f.path)],
    ])
    for (const branch of ['proj/a', 'proj/b']) {
      expect(git('show', `${branch}:docs/adr/0001-slots.md`)).toContain('doc-7')
      expect(git('show', `${branch}:docs/adr/0002-branches.md`)).toContain('DOC-9')
      expect(gitIn(origin, 'rev-parse', branch)).toBe(oid(branch))
    }
    expect(git('log', '-1', '--format=%s', 'proj/b')).toBe('PROJ-3 docs(adr): the decisions of the plan PROJ-1')
    expect(oid('proj/c')).toBe(stackedBefore)

    const r = recordOf(plan.id)
    expect(r.adrs).toEqual([
      { projectKey: 'PROJ-2', branch: 'proj/a', commit: oid('proj/a'), pushed: true, why: '', files: [{ path: files[0]!.path, docKey: 'DOC-7' }, { path: files[1]!.path, docKey: 'DOC-9' }], at: expect.any(String) },
      { projectKey: 'PROJ-3', branch: 'proj/b', commit: oid('proj/b'), pushed: true, why: '', files: expect.any(Array), at: expect.any(String) },
    ])
    const { readyIssues } = await import('../app/utils/planReady')
    expect(readyIssues({ ...r, finishedAt: 'T', builds: r.builds.map((b) => ({ ...b, slot: { value: '', why: 'later', at: 'T' } })) }).filter((i) => i.message.startsWith('ADRs'))).toEqual([])
  })

  it('a retry commits nothing new onto a branch that already carries them, and keeps the commit that did', async () => {
    const { plan } = seed()
    await ready.commitPlanAdrs(plan.key, { files })
    const before = { a: oid('proj/a'), b: oid('proj/b') }
    const again = await ready.commitPlanAdrs(plan.key, { files })
    expect(again.ok).toBe(true)
    expect(again.builds.map((x) => [x.key, x.written, x.unchanged.length])).toEqual([
      ['PROJ-2', [], 2],
      ['PROJ-3', [], 2],
    ])
    expect({ a: oid('proj/a'), b: oid('proj/b') }).toEqual(before)
    expect(recordOf(plan.id).adrs.map((x) => [x.projectKey, x.commit])).toEqual([
      ['PROJ-2', before.a],
      ['PROJ-3', before.b],
    ])
  })

  it('a branch that got them earlier commits nothing new while one that missed them gets its commit', async () => {
    const { plan } = seed()
    // proj/a already carries them (an earlier readying, when it was the only first build).
    const { commitFilesOnBranch } = await import('../server/utils/branchCommit')
    await commitFilesOnBranch(repo, 'proj/a', files, 'earlier')
    const aBefore = oid('proj/a')
    const out = await ready.commitPlanAdrs(plan.key, { files })
    expect(out.builds.map((x) => [x.key, x.written.length])).toEqual([
      ['PROJ-2', 0],
      ['PROJ-3', 2],
    ])
    expect(oid('proj/a')).toBe(aBefore)
    expect(git('show', 'proj/b:docs/adr/0001-slots.md')).toContain('doc-7')
  })

  it('refuses a clash on any first build before writing onto either, naming the build', async () => {
    const { plan } = seed()
    const { commitFilesOnBranch } = await import('../server/utils/branchCommit')
    await commitFilesOnBranch(repo, 'proj/b', [{ path: files[0]!.path, content: 'something else' }], 'other')
    const aBefore = oid('proj/a')
    const err = await ready.commitPlanAdrs(plan.key, { files }).catch((e) => e)
    expect(err.statusCode).toBe(409)
    expect(err.statusMessage).toContain('proj/b (PROJ-3)')
    expect(err.statusMessage).toContain(files[0]!.path)
    expect(oid('proj/a')).toBe(aBefore)
    expect(recordOf(plan.id).adrs).toEqual([])
  })

  // TICK-1292: a rerun that rewords its ADRs — or, told by a 409 to pick other
  // paths, renumbers them — used to commit a second set onto the builds that
  // carried the first. A decision already recorded on a build keeps that ADR.
  const reworded = [
    { doc: 'DOC-7', path: 'docs/adr/0003-slots-again.md', content: `# Slots, reworded\n\nFrom ${BASE}/e/doc-7\n` },
    { doc: 'DOC-9', path: 'docs/adr/0002-branches.md', content: '# Branches, reworded\n\nFrom DOC-9\n' },
  ]
  const adrFilesOn = (branch: string) => git('ls-tree', '-r', '--name-only', branch, 'docs/adr').split('\n').filter(Boolean)

  it('a rerun with reworded or renumbered ADRs reuses the ones a build carries: no second set, no 409', async () => {
    const { plan } = seed()
    await ready.commitPlanAdrs(plan.key, { files })
    const before = { a: oid('proj/a'), b: oid('proj/b') }
    const again = await ready.commitPlanAdrs(plan.key, { files: reworded })
    expect(again.ok).toBe(true)
    expect(again.reused).toEqual([
      { doc: 'DOC-7', path: files[0]!.path, from: 'PROJ-2' },
      { doc: 'DOC-9', path: files[1]!.path, from: 'PROJ-2' },
    ])
    expect(again.builds.map((x) => [x.key, x.written, x.unchanged.length])).toEqual([
      ['PROJ-2', [], 2],
      ['PROJ-3', [], 2],
    ])
    expect({ a: oid('proj/a'), b: oid('proj/b') }).toEqual(before)
    for (const branch of ['proj/a', 'proj/b']) expect(adrFilesOn(branch)).toEqual(files.map((f) => f.path))
    const rows = [{ path: files[0]!.path, docKey: 'DOC-7' }, { path: files[1]!.path, docKey: 'DOC-9' }]
    expect(recordOf(plan.id).adrs.map((x) => x.files)).toEqual([rows, rows])
  })

  it('after a round that reached only one build, a reworded rerun gives the other the same ADRs, at the same paths', async () => {
    const { plan } = seed()
    // The first round reached proj/a alone: proj/b's commit failed (a dirty worktree holds it).
    const wt = join(realpathSync(mkdtempSync(join(tmpdir(), 'plan-ready-wt-'))), 'b')
    git('worktree', 'add', '-q', wt, 'proj/b')
    writeFileSync(join(wt, 'app.txt'), 'dirty\n')
    const first = await ready.commitPlanAdrs(plan.key, { files })
    expect(first.builds.map((x) => [x.key, x.ok])).toEqual([
      ['PROJ-2', true],
      ['PROJ-3', false],
    ])
    git('worktree', 'remove', '--force', wt)

    const again = await ready.commitPlanAdrs(plan.key, { files: reworded })
    expect(again.ok).toBe(true)
    expect(again.builds.map((x) => [x.key, x.written.length, x.unchanged.length])).toEqual([
      ['PROJ-2', 0, 2],
      ['PROJ-3', 2, 0],
    ])
    for (const f of files) expect(`${git('show', `proj/b:${f.path}`)}\n`).toBe(f.content)
    expect(adrFilesOn('proj/b')).toEqual(files.map((f) => f.path))
  })

  it('a build whose copy was edited since keeps it, beside a sibling with the original — no 409 a retry cannot get past', async () => {
    const { plan } = seed()
    await ready.commitPlanAdrs(plan.key, { files })
    // Someone edits the first ADR on proj/a: rewrite the blob through a plain commit.
    const scratch = join(realpathSync(mkdtempSync(join(tmpdir(), 'plan-ready-edit-'))), 'a')
    git('worktree', 'add', '-q', scratch, 'proj/a')
    writeFileSync(join(scratch, files[0]!.path), `# Slots, edited on the build\n\nFrom ${BASE}/e/doc-7\n`)
    gitIn(scratch, 'commit', '-q', '-am', 'edit the ADR')
    git('worktree', 'remove', '--force', scratch)
    const before = { a: oid('proj/a'), b: oid('proj/b') }

    const again = await ready.commitPlanAdrs(plan.key, { files: reworded })
    expect(again.ok).toBe(true)
    expect(again.builds.map((x) => [x.key, x.written])).toEqual([
      ['PROJ-2', []],
      ['PROJ-3', []],
    ])
    expect({ a: oid('proj/a'), b: oid('proj/b') }).toEqual(before)
    expect(git('show', `proj/a:${files[0]!.path}`)).toContain('edited on the build')
    expect(`${git('show', `proj/b:${files[0]!.path}`)}\n`).toBe(files[0]!.content)
  })

  it('a recorded path that now holds something else, not linking to the decision, is not taken for its ADR', async () => {
    const { plan } = seed()
    const { commitFilesOnBranch } = await import('../server/utils/branchCommit')
    await commitFilesOnBranch(repo, 'proj/a', [{ path: 'docs/adr/0009-other.md', content: '# Something else\n' }], 'other')
    const store = storeMod.loadStore()
    const p = store.projects.find((x) => x.id === plan.id)!
    // A failed round recorded DOC-7 at that path; the path holds another file now.
    p.ticketPlanReady!.adrs = [{ projectKey: 'PROJ-2', branch: 'proj/a', commit: '', pushed: false, why: 'not committed onto proj/a: …', files: [{ path: 'docs/adr/0009-other.md', docKey: 'DOC-7' }], at: 'T' }]
    storeMod.saveStore(store)
    const out = await ready.commitPlanAdrs(plan.key, { files })
    expect(out.reused).toEqual([])
    expect(out.builds.map((x) => x.written)).toEqual([files.map((f) => f.path), files.map((f) => f.path)])
  })

  it('a recorded ADR gone from every branch is not reused: what is sent goes on', async () => {
    const { plan } = seed()
    const store = storeMod.loadStore()
    const p = store.projects.find((x) => x.id === plan.id)!
    // A record pointing at a path no branch holds (the branches were reset since).
    p.ticketPlanReady!.adrs = [{ projectKey: 'PROJ-2', branch: 'proj/a', commit: 'gone', pushed: true, why: '', files: [{ path: 'docs/adr/0009-gone.md', docKey: 'DOC-7' }], at: 'T' }]
    storeMod.saveStore(store)
    const out = await ready.commitPlanAdrs(plan.key, { files })
    expect(out.reused).toEqual([])
    expect(out.builds.map((x) => x.written)).toEqual([files.map((f) => f.path), files.map((f) => f.path)])
  })

  it('records a failed commit or push on its own build, with why, and readies the other all the same', async () => {
    const { plan, b } = seed()
    // origin's proj/b moved on without us: our push of it is not a fast-forward.
    git('branch', 'elsewhere', 'proj/b')
    const theirs = git('commit-tree', '-p', 'elsewhere', '-m', 'someone else', `${oid('elsewhere')}^{tree}`)
    git('push', '-q', 'origin', `${theirs}:refs/heads/proj/b`)
    git('branch', '-D', 'elsewhere')

    const out = await ready.commitPlanAdrs(plan.key, { files })
    expect(out.ok).toBe(false)
    expect(out.builds.map((x) => [x.key, x.ok])).toEqual([
      ['PROJ-2', true],
      ['PROJ-3', false],
    ])
    const r = recordOf(plan.id)
    const [ra, rb] = r.adrs
    expect(ra).toMatchObject({ projectKey: 'PROJ-2', pushed: true, why: '' })
    expect(rb).toMatchObject({ projectKey: 'PROJ-3', branch: 'proj/b', commit: oid('proj/b'), pushed: false })
    expect(rb!.why).toMatch(/^committed onto proj\/b, but the push to origin failed/)
    const { readyIssues } = await import('../app/utils/planReady')
    expect(readyIssues(r).filter((i) => i.message.startsWith('ADRs'))).toEqual([{ key: b.key, message: `ADRs: ${rb!.why}` }])

    // A build whose branch is gone from the clone: not committed, with why.
    git('branch', '-D', 'proj/a')
    const second = await ready.commitPlanAdrs(plan.key, { files })
    expect(second.builds[0]).toMatchObject({ key: 'PROJ-2', ok: false })
    expect(recordOf(plan.id).adrs[0]).toMatchObject({ projectKey: 'PROJ-2', commit: '', pushed: false, why: 'not committed onto proj/a: proj/a is not in this clone' })
  })

  // TICK-1862: an ADR with no row in the codebase's index turned the base of every ticket branch red.
  const REGISTER = 'docs/adr/README.md'
  const index = '# ADRs\n\n| # | Decision |\n|---|---|\n| [0000](0000-first.md) | First |\n\nHow to add one.\n'
  const withRows = (...names: string[]) => index.replace('| First |\n', `| First |\n${names.map((n) => `| [${n.slice(0, 4)}](${n}) | ${n} |\n`).join('')}`)
  const sentIndex = { path: REGISTER, content: withRows('0001-slots.md', '0002-branches.md') }
  async function seedWithIndex() {
    const seeded = seed()
    const { commitFilesOnBranch } = await import('../server/utils/branchCommit')
    for (const branch of ['proj/a', 'proj/b']) await commitFilesOnBranch(repo, branch, [{ path: REGISTER, content: index }], 'index')
    return { ...seeded, before: { a: oid('proj/a'), b: oid('proj/b') } }
  }

  it('commits the register with the ADRs in one commit, in place of the copy each branch holds', async () => {
    const { plan, before } = await seedWithIndex()
    const out = await ready.commitPlanAdrs(plan.key, { files, register: sentIndex })
    expect(out.ok).toBe(true)
    for (const [branch, was] of [['proj/a', before.a], ['proj/b', before.b]] as const) {
      expect(oid(`${branch}^`)).toBe(was)
      expect(git('diff', '--name-only', was, branch).split('\n').sort()).toEqual([...files.map((f) => f.path), REGISTER].sort())
      expect(`${git('show', `${branch}:${REGISTER}`)}\n`).toBe(sentIndex.content)
      expect(gitIn(origin, 'rev-parse', branch)).toBe(oid(branch))
    }
    // The record counts ADRs; the register is not one.
    expect(recordOf(plan.id).adrs[0]!.files).toHaveLength(2)

    const after = oid('proj/a')
    const again = await ready.commitPlanAdrs(plan.key, { files, register: sentIndex })
    expect(again.builds.map((x) => x.written)).toEqual([[], []])
    expect(oid('proj/a')).toBe(after)
  })

  it('refuses a register outside the repo, or a second extra file, naming what is wrong and committing nothing', async () => {
    const { plan, before } = await seedWithIndex()
    const refusal = (body: object) => ready.commitPlanAdrs(plan.key, body).then(() => null, (e) => e)
    expect(await refusal({ files, register: { ...sentIndex, path: '../README.md' } })).toMatchObject({ statusCode: 400, statusMessage: '../README.md: no empty, . or .. segments' })
    expect(await refusal({ files, register: { ...sentIndex, path: '/etc/README.md' } })).toMatchObject({ statusCode: 400, statusMessage: '/etc/README.md: give the path relative to the repo root' })
    expect(await refusal({ files, register: [sentIndex, { path: 'docs/README.md', content: 'x' }] })).toMatchObject({ statusCode: 400, statusMessage: 'register is one file { path, content }, not a list — 2 sent' })
    expect(await refusal({ files: [...files, { path: 'docs/README.md', content: 'x' }], register: sentIndex })).toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('docs/README.md names no decision doc'),
    })
    expect({ a: oid('proj/a'), b: oid('proj/b') }).toEqual(before)
  })

  it('refuses a register that loses a row a branch holds, naming the build, before writing onto either', async () => {
    const { plan, before } = await seedWithIndex()
    const { commitFilesOnBranch } = await import('../server/utils/branchCommit')
    await commitFilesOnBranch(repo, 'proj/b', [{ path: REGISTER, content: withRows('0009-theirs.md'), replace: true }], 'their row')
    const err = await ready.commitPlanAdrs(plan.key, { files, register: sentIndex }).catch((e) => e)
    expect(err.statusCode).toBe(409)
    expect(err.statusMessage).toContain('0009-theirs.md')
    expect(err.statusMessage).toContain('proj/b (PROJ-3)')
    expect(oid('proj/a')).toBe(before.a)
  })

  it('refuses a row for an ADR set aside for the one already committed; the row for the kept one goes on', async () => {
    const { plan } = await seedWithIndex()
    await ready.commitPlanAdrs(plan.key, { files })
    const err = await ready.commitPlanAdrs(plan.key, { files: reworded, register: { path: REGISTER, content: withRows('0003-slots-again.md', '0002-branches.md') } }).catch((e) => e)
    expect(err.statusCode).toBe(409)
    expect(err.statusMessage).toContain('has a row for 0003-slots-again.md')
    expect(err.statusMessage).toContain(`DOC-7 at ${files[0]!.path}`)
    const out = await ready.commitPlanAdrs(plan.key, { files: reworded, register: sentIndex })
    expect(out.builds.map((x) => x.written)).toEqual([[REGISTER], [REGISTER]])
  })

  it('409s with no build that starts now and has a branch', async () => {
    const { plan } = seed()
    const store = storeMod.loadStore()
    const p = store.projects.find((x) => x.id === plan.id)!
    p.ticketPlanReady!.builds = p.ticketPlanReady!.builds.map((b) => ({ ...b, startsNow: false }))
    storeMod.saveStore(store)
    await expect(ready.commitPlanAdrs(plan.key, { files })).rejects.toMatchObject({ statusCode: 409 })
  })
})
