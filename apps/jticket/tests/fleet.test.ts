import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkFleetParams,
  checkFleetRecord,
  cleanFleetRecord,
  cleanFleetState,
  commandLine,
  exitFromLog,
  findFleetEnv,
  fleetEnvOfProject,
  fleetRunArgv,
  joinFleet,
  liveLinks,
  parseComposeLine,
  parseFleetOutput,
  sortComposeLines,
  statusFromServices,
  type FleetAction,
  type FleetEnvironment,
} from '../app/utils/fleet'
import { PROMPT_KIND_META, resolveFleetSetupPrompt } from '../app/utils/prompts'
import { buildFleetRecord, fleetRecordState, introspectFleet, readContractState } from '../server/utils/fleet'
import { composeLogArgs, followFleetLog, tailFile, type LogBatch } from '../server/utils/fleetLogs'

const env = (over: Record<string, unknown> = {}) => ({ id: 'slot-1', name: 'slot 1', ...over })
const clean = (environments: unknown[]) => {
  const res = cleanFleetState({ environments })
  if (!res.ok) throw new Error(res.error)
  return res.environments
}

describe('the state a codebase reports', () => {
  it('fills in what was left out, and reads a place nothing is in as free', () => {
    const [used, free] = clean([env({ branch: 'proj/x', status: 'up', dirty: 2 }), env({ id: 'slot-2', exists: false })])
    expect(used).toMatchObject({ id: 'slot-1', kind: '', exists: true, status: 'up', dirty: 2, services: [], logs: [], actions: [], children: [] })
    expect(free).toMatchObject({ exists: false, status: 'free', dirty: null })
  })

  it('keeps ids unique across the fleet, children included', () => {
    const res = cleanFleetState({ environments: [env({ children: [env({ id: 'a' })] }), env({ id: 'a' })] })
    expect(res).toMatchObject({ ok: false })
    expect(!res.ok && res.error).toContain('used twice')
  })

  it('nests one level only', () => {
    const res = cleanFleetState({ environments: [env({ children: [env({ id: 'a', children: [env({ id: 'b' })] })] })] })
    expect(!res.ok && res.error).toContain('nests one level')
  })

  it("refuses a log source that takes jTicket's own id, or names no compose project", () => {
    expect(cleanFleetState({ environments: [env({ logs: [{ id: 'job', kind: 'file', path: 'x.log' }] })] })).toMatchObject({ ok: false })
    expect(cleanFleetState({ environments: [env({ logs: [{ id: 'c', kind: 'compose', project: '--help' }] })] })).toMatchObject({ ok: false })
    const [e] = clean([env({ logs: [{ id: 'c', kind: 'compose', project: 'app-slot-1' }, { id: 'dev', label: 'dev server', kind: 'file', path: 'dev.log' }] })])
    expect(e!.logs).toEqual([
      { id: 'c', label: 'c', kind: 'compose', project: 'app-slot-1', service: '' },
      { id: 'dev', label: 'dev server', kind: 'file', path: 'dev.log' },
    ])
  })

  it('refuses an action whose id or parameter could not be passed safely', () => {
    expect(cleanFleetState({ environments: [env({ actions: [{ id: '--force' }] })] })).toMatchObject({ ok: false })
    expect(cleanFleetState({ environments: [env({ actions: [{ id: 'go', params: [{ name: 'x', type: 'choice' }] }] })] })).toMatchObject({ ok: false })
  })

  it('says what is wrong when the output is not the contract at all', () => {
    expect(cleanFleetState({ slots: [] })).toEqual({ ok: false, error: 'the state is not {"environments": [...]}' })
  })

  it('reads JSON through a banner before it', () => {
    expect(parseFleetOutput('> tool@1.0 state\n{"environments": []}\n')).toEqual({ environments: [] })
    expect(() => parseFleetOutput('nothing here')).toThrow()
  })

  it('finds a child with the root it sits under', () => {
    const envs = clean([env({ children: [env({ id: 'slot-1/a' })] })])
    expect(findFleetEnv(envs, 'slot-1/a')).toMatchObject({ env: { id: 'slot-1/a' }, root: { id: 'slot-1' } })
    expect(findFleetEnv(envs, 'nope')).toBeNull()
  })

  it('derives a status from services when none is given', () => {
    expect(statusFromServices([])).toBe('unknown')
    expect(statusFromServices([{ name: 'a', state: 'running', detail: '' }, { name: 'b', state: 'exited', detail: '' }])).toBe('partial')
    expect(statusFromServices([{ name: 'a', state: 'exited', detail: '' }])).toBe('down')
  })
})

describe('running an action', () => {
  const action = clean([
    env({
      actions: [
        {
          id: 'switch',
          params: [
            { name: 'branch', label: 'Branch', type: 'branch', required: true },
            { name: 'seed', type: 'boolean', default: true },
            { name: 'mode', type: 'choice', options: ['fast', 'full'] },
          ],
        },
      ],
    }),
  ])[0]!.actions[0] as FleetAction

  it('takes only the parameters the action declared', () => {
    expect(checkFleetParams(action, { branch: 'feat/x', seed: false, mode: 'fast' })).toEqual({ ok: true, values: { branch: 'feat/x', seed: false, mode: 'fast' } })
    expect(checkFleetParams(action, { branch: 'x', extra: 1 })).toMatchObject({ ok: false })
    expect(checkFleetParams(action, {})).toEqual({ ok: false, error: 'Branch is required' })
    expect(checkFleetParams(action, { branch: 'x', mode: 'slow' })).toMatchObject({ ok: false })
  })

  it('leaves an unset boolean at its default and an unset optional out', () => {
    expect(checkFleetParams(action, { branch: 'x' })).toEqual({ ok: true, values: { branch: 'x', seed: true } })
  })

  it('never lets a value be read as a flag', () => {
    expect(checkFleetParams(action, { branch: '--force' })).toMatchObject({ ok: false })
    expect(checkFleetParams(action, { branch: 'a\nb' })).toMatchObject({ ok: false })
  })

  it('fills the run template, parameters as one JSON argument', () => {
    const argv = fleetRunArgv(['./tool', 'run', '{env}', '{action}', '{params}'], { env: 'slot-1', action: 'switch', params: { branch: 'feat/x y' } })
    expect(argv).toEqual(['./tool', 'run', 'slot-1', 'switch', '{"branch":"feat/x y"}'])
    expect(commandLine(argv)).toBe(`./tool run slot-1 switch '{"branch":"feat/x y"}'`)
  })

  it("reads a job's result from the end of its log", () => {
    expect(exitFromLog('$ cmd\nworking\n\n[exit 0]\n')).toBe(0)
    expect(exitFromLog('$ cmd\nfailed\n\n[exit 3]\n')).toBe(3)
    expect(exitFromLog('$ cmd\nstill going\n')).toBeNull()
  })
})

describe('the fleet record', () => {
  it('needs a state command, and a run template that names the environment and the action', () => {
    expect(checkFleetRecord({})).toMatchObject({ ok: false })
    expect(checkFleetRecord({ state: ['./t', 'state'], run: ['./t', 'run'] })).toMatchObject({ ok: false })
    expect(checkFleetRecord({ state: ['./t', 'state'] })).toMatchObject({ ok: true, record: { run: [] } })
    expect(checkFleetRecord({ state: ['./t', 'state'], run: ['./t', '{env}', '{action}'], verified: true })).toMatchObject({ ok: true, record: { verified: true } })
  })

  it('coerces a stored record and drops one with no state command', () => {
    expect(cleanFleetRecord({ run: ['x'] })).toBeNull()
    expect(cleanFleetRecord({ state: ['a'], sources: [{ path: 'bin/x', hash: 'h' }, {}] })).toMatchObject({ state: ['a'], run: [], sources: [{ path: 'bin/x', hash: 'h' }] })
  })

  it('hashes its sources, and goes stale when one changes', () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-record-'))
    writeFileSync(join(repo, 'fleet.sh'), 'one')
    const built = buildFleetRecord(repo, { state: ['./fleet.sh', 'state'], sources: ['fleet.sh'] }, '2026-11-21T00:00:00.000Z')
    if (!built.ok) throw new Error(built.error)
    expect(fleetRecordState(repo, built.record)).toEqual({ state: 'ready', changed: [] })
    writeFileSync(join(repo, 'fleet.sh'), 'two')
    expect(fleetRecordState(repo, built.record)).toEqual({ state: 'stale', changed: ['fleet.sh'] })
    expect(fleetRecordState(repo, null)).toEqual({ state: 'missing', changed: [] })
    expect(buildFleetRecord(repo, { state: ['x'], sources: ['../outside'] }, '')).toMatchObject({ ok: false })
  })

  it("runs the state command in the repo and checks what it prints", async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-state-'))
    writeFileSync(join(repo, 'state.json'), JSON.stringify({ environments: [{ id: 'main', branch: 'master' }] }))
    const record = (state: string[]) => ({ state, run: [], locks: [], notes: '', sources: [], verified: false, author: '', updatedAt: '' })
    const ok = await readContractState(repo, record(['cat', 'state.json']))
    expect(ok).toMatchObject({ ok: true, environments: [{ id: 'main', branch: 'master' }] })
    const missing = await readContractState(repo, record(['cat', 'nope.json']))
    expect(missing.ok).toBe(false)
    writeFileSync(join(repo, 'state.json'), JSON.stringify({ environments: [{ id: 'bad id' }] }))
    const broken = await readContractState(repo, record(['cat', 'state.json']))
    expect(!broken.ok && broken.error).toContain('not a valid id')
  })
})

describe("the join to jTicket's records", () => {
  const envs = clean([
    env({ dir: '/r/.worktrees/slot-1', branch: 'proj/PROJ-1-build', children: [env({ id: 's/a', kind: 'sandbox', branch: 'tick/TICK-7-fix' }), env({ id: 's/b', branch: 'tick/tick-8-other' }), env({ id: 's/c', branch: 'scratch' })] }),
    env({ id: 'slot-2', dir: '/r/.worktrees/slot-2', branch: 'detached' }),
    env({ id: 'slot-3', exists: false }),
  ]) as FleetEnvironment[]
  const joined = joinFleet(envs, {
    projects: [
      { key: 'PROJ-1', title: 'Build', integrationBranch: 'proj/PROJ-1-build', done: false },
      { key: 'PROJ-2', title: 'Old', integrationBranch: 'proj/PROJ-2-old', done: true },
    ],
    tickets: [
      { key: 'TICK-7', title: 'Fix', status: 'merged', branch: 'tick/TICK-7-fix', projectKey: 'PROJ-1' },
      { key: 'TICK-8', title: 'Other', status: 'in_progress', branch: '', projectKey: 'PROJ-1' },
    ],
    links: [{ branch: 'proj/PROJ-2-old', path: '/r/.worktrees/slot-2/' }],
  })

  it('names the project whose integration branch an environment holds', () => {
    expect(joined[0]!.project).toEqual({ key: 'PROJ-1', title: 'Build', done: false })
    expect(fleetEnvOfProject(joined, 'PROJ-1')?.id).toBe('slot-1')
  })

  it('falls back to the worktree link that names its directory', () => {
    expect(joined[1]!.project?.key).toBe('PROJ-2')
    expect(joined[1]!.flags).toEqual(['PROJ-2 is done — this environment still holds its branch'])
  })

  it("names a child's ticket by its branch, or by the key written into it", () => {
    const [a, b, c] = joined[0]!.children
    expect(a!.ticket).toMatchObject({ key: 'TICK-7', finished: true })
    expect(a!.flags).toEqual(['TICK-7 is merged — this sandbox is a leftover'])
    expect(b!.ticket).toMatchObject({ key: 'TICK-8', finished: false })
    expect(b!.flags).toEqual([])
    expect(c!.ticket).toBeNull()
  })

  it('flags nothing on a free place', () => {
    expect(joined[2]).toMatchObject({ project: null, ticket: null, flags: [] })
  })

  it('keeps only the worktree links git still agrees with', () => {
    const links = [
      { branch: 'proj/PROJ-2-old', path: '/r/.worktrees/slot-2', linkedAt: '2026-11-20' },
      { branch: 'proj/PROJ-5-next', path: '/r/.worktrees/slot-2/', linkedAt: '2026-12-01' },
      { branch: 'proj/PROJ-6-gone', path: '/r/.worktrees/slot-3', linkedAt: '2026-12-02' },
    ]
    const worktrees = [
      { path: '/r', branch: 'master' },
      { path: '/r/.worktrees/slot-2', branch: 'proj/PROJ-5-next' },
      { path: '/r/.worktrees/slot-4', branch: 'proj/PROJ-6-gone' },
    ]
    // PROJ-2 left slot 2 long ago, and PROJ-6's branch sits elsewhere now.
    expect(liveLinks(links, worktrees)).toEqual([links[1]])
    expect(liveLinks(links, [])).toEqual([])
    // A detached worktree holds no branch, so no link stands for it.
    expect(liveLinks([{ branch: '', path: '/r/.worktrees/slot-2' }], [{ path: '/r/.worktrees/slot-2', branch: '' }])).toEqual([])
  })

  it("names no project on a slot that moved on from the one its old link names", () => {
    const moved = clean([env({ id: 'slot-2', kind: 'slot', dir: '/r/.worktrees/slot-2', branch: 'email-sender' })]) as FleetEnvironment[]
    const input = {
      projects: [{ key: 'PROJ-2', title: 'Old', integrationBranch: 'proj/PROJ-2-old', done: true }],
      tickets: [],
    }
    const stale = [{ branch: 'proj/PROJ-2-old', path: '/r/.worktrees/slot-2' }]
    const links = liveLinks(stale, [{ path: '/r/.worktrees/slot-2', branch: 'email-sender' }])
    expect(joinFleet(moved, { ...input, links })[0]).toMatchObject({ project: null, flags: [] })
  })
})

describe('compose logs on one timeline', () => {
  it('sorts a batch by docker timestamp and keeps untimed lines with the line before', () => {
    const rows = sortComposeLines(
      ['db-1   | 2026-11-21T10:00:02.000000000Z second', 'app-1  | 2026-11-21T10:00:01.000000000Z first', '  at stack (file.ts)', 'app-1  | 2026-11-21T10:00:03.000000000Z third'].map(parseComposeLine),
    )
    expect(rows.map((r) => r.text.replace(/^\S+\s+/, ''))).toEqual(['app           | first', '  at stack (file.ts)', 'db            | second', 'app           | third'])
    expect(rows[0]!.ts).toBe('2026-11-21T10:00:01.000000000Z')
  })

  it('follows one service without its prefix, and resumes from a timestamp instead of a tail', () => {
    const source = { id: 'db', label: 'db', kind: 'compose' as const, project: 'app-slot-1', service: 'db' }
    expect(composeLogArgs(source, { tail: 200, follow: true })).toEqual(['compose', '-p', 'app-slot-1', 'logs', '--no-color', '--timestamps', '--follow', '--tail', '200', '--no-log-prefix', 'db'])
    expect(composeLogArgs({ ...source, service: '' }, { tail: 200, since: '2026-11-21T10:00:01Z', follow: true })).toEqual(['compose', '-p', 'app-slot-1', 'logs', '--no-color', '--timestamps', '--follow', '--since', '2026-11-21T10:00:01Z'])
  })
})

describe('following a log file', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  it('opens with the tail, appends what is written, and starts over when the file is replaced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-log-'))
    const file = join(dir, 'dev.log')
    writeFileSync(file, 'one\ntwo\nthree\n')
    expect(tailFile(file, 2)).toEqual(['two', 'three'])

    const batches: LogBatch[] = []
    const follower = followFleetLog(dir, { id: 'dev', label: 'dev', kind: 'file', path: 'dev.log' }, { tail: 2, resume: '', push: (b) => batches.push(b) })
    try {
      expect(batches).toEqual([{ lines: ['two', 'three'], cursor: '14', reset: true }])
      appendFileSync(file, 'four\nfi')
      await wait(700)
      expect(batches[1]).toEqual({ lines: ['four'], cursor: '19', reset: false })
      appendFileSync(file, 've\n')
      await wait(700)
      expect(batches[2]).toMatchObject({ lines: ['five'], reset: false })
      writeFileSync(file, 'fresh\n')
      await wait(700)
      expect(batches[3]).toEqual({ lines: ['fresh'], cursor: '6', reset: true })
    } finally {
      follower.stop()
    }
  })

  it('resumes from a cursor instead of replaying the tail', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-log-'))
    const file = join(dir, 'job.log')
    writeFileSync(file, 'one\ntwo\n')
    const batches: LogBatch[] = []
    const follower = followFleetLog(dir, { id: 'j', label: 'j', kind: 'file', path: file }, { tail: 50, resume: '4', push: (b) => batches.push(b) })
    try {
      await wait(700)
      expect(batches).toEqual([{ lines: ['two'], cursor: '8', reset: false }])
    } finally {
      follower.stop()
    }
  })
})

describe('the fleet jTicket sees by itself', () => {
  it('lists git worktrees, a worktree inside another as its child', async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-git-')))
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    git(repo, 'init', '-q', '-b', 'master')
    writeFileSync(join(repo, '.gitignore'), '.worktrees/\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'init')
    mkdirSync(join(repo, '.worktrees'))
    git(repo, 'worktree', 'add', '-q', '-b', 'proj/one', '.worktrees/slot-1')
    git(repo, 'worktree', 'add', '-q', '-b', 'tick/TICK-1-x', '.worktrees/slot-1/.worktrees/tick-1')
    git(repo, 'worktree', 'add', '-q', '-b', 'side', '.worktrees/side')
    writeFileSync(join(repo, '.worktrees', 'side', 'new.txt'), 'x')

    const envs = await introspectFleet(repo)
    expect(envs.map((e) => [e.id, e.kind, e.branch, e.children.map((c) => c.branch)])).toEqual([
      ['main', 'main', 'master', []],
      ['wt:.worktrees/side', 'worktree', 'side', []],
      ['wt:.worktrees/slot-1', 'worktree', 'proj/one', ['tick/TICK-1-x']],
    ])
    expect(envs[1]!.dirty).toBe(1)
    expect(envs.every((e) => e.actions.length === 0)).toBe(true)
    // What it reports holds the same contract a codebase's own state does.
    expect(cleanFleetState({ environments: envs })).toMatchObject({ ok: true })
  })
})

describe('the fleet setup hand-off', () => {
  it("is a codebase-level kind that points at the contract, the guide and the record, and keeps the run template's placeholders as typed", () => {
    expect(PROMPT_KIND_META['fleet:setup']).toMatchObject({ level: 'codebase', group: 'Worktrees' })
    const prompt = resolveFleetSetupPrompt({ path: '/code/app' }, {})
    expect(prompt).toContain('http://localhost:43000/api/fleet/contract')
    expect(prompt).toContain('http://localhost:43000/api/fleet/record?repo=%2Fcode%2Fapp')
    expect(prompt).toContain('http://localhost:43000/api/repos/worktree?repo=%2Fcode%2Fapp')
    expect(prompt).toContain('{env}, {action}, {params}')
    expect(resolveFleetSetupPrompt({ path: '/code/app', prompts: { 'fleet:setup': 'Ours: {repo}' } }, {})).toBe('Ours: /code/app')
  })
})
