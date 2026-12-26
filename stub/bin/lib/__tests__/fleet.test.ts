import type { FleetAction } from '../fleet.js'
import type { EnvironmentStatus, SandboxStatus, StatusProbes } from '../slot-status.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { environmentActions, FLEET_ACTION_IDS, fleetSlotCommand, fleetState, readFleetState } from '../fleet.js'
import { devLogFile, slotDir } from '../slot.js'
import { GIT_STATUS_ARGS, PS_ARGS, VOLUME_ARGS } from '../slot-status.js'
import { SANDBOX_ENV_MARK } from '../wt.js'

const mainRoot = '/repo/brain'

const UP = [
  { service: 'app', state: 'running', status: 'Up 2 hours' },
  { service: 'db', state: 'running', status: 'Up 2 hours (healthy)' },
  { service: 'db-test', state: 'running', status: 'Up 2 hours (healthy)' },
]
const STOPPED = UP.map(s => ({ ...s, state: 'exited', status: 'Exited (0) 3 minutes ago' }))

/** One environment as `readEnvironments` gives it: slot n of an app named brain on base 21000, made, its stack up and its dev server ready. */
function env(n: number, over: Partial<EnvironmentStatus> = {}): EnvironmentStatus {
  return {
    n,
    name: n === 0 ? 'main' : `slot ${n}`,
    dir: n === 0 ? mainRoot : slotDir(mainRoot, n),
    exists: true,
    project: n === 0 ? 'brain' : `brain-slot-${n}`,
    url: n === 0 ? 'https://brain.local' : `https://wt${n}.brain.local`,
    ports: { app: 21000 + 10 * n, db: 21001 + 10 * n, dbTest: 21002 + 10 * n },
    git: { branch: n === 0 ? 'main' : `feat/notes-${n}`, detached: false, sha: 'abc1234', subject: 'A commit', dirty: 0 },
    services: n === 0 ? [...UP, { service: 'caddy', state: 'running', status: 'Up 2 hours' }] : UP,
    dev: n === 0 ? { running: true, ready: true, pid: null } : { running: true, ready: true, pid: 4242 },
    sandboxes: [],
    ...over,
  }
}

function free(n: number): EnvironmentStatus {
  return env(n, { exists: false, git: null, services: [], dev: { running: false, ready: false, pid: null } })
}

function sandbox(slug: string, over: Partial<SandboxStatus> = {}): SandboxStatus {
  return {
    slug,
    dir: path.join(mainRoot, '.worktrees', 'slot-1', '.worktrees', slug),
    project: `brain-wt-${slug}`,
    branch: `tick/${slug}`,
    services: [{ service: 'app', state: 'running', status: 'Up' }, { service: 'db-test', state: 'running', status: 'Up' }],
    ...over,
  }
}

const ids = (actions: { id: string }[]): string[] => actions.map(a => a.id)

describe('fleetState', () => {
  const state = fleetState(mainRoot, [
    env(0),
    env(1, { sandboxes: [sandbox('tick-7'), sandbox('tick-8', { dir: null, branch: null, services: [] })] }),
    env(2),
    free(3),
    free(4),
  ])
  const [main, slot1, , slot3] = state.environments

  it('lists the main checkout and slots 1 to 4, each slot\'s sandboxes as its children', () => {
    expect(state.environments.map(e => [e.id, e.kind, e.exists, e.status])).toEqual([
      ['main', 'main', true, 'up'],
      ['slot-1', 'slot', true, 'up'],
      ['slot-2', 'slot', true, 'up'],
      ['slot-3', 'slot', false, 'free'],
      ['slot-4', 'slot', false, 'free'],
    ])
    expect(slot1!.children!.map(c => [c.id, c.kind, c.branch, c.status])).toEqual([
      ['slot-1/tick-7', 'sandbox', 'tick/tick-7', 'up'],
      ['slot-1/tick-8', 'leftover', '', 'down'],
    ])
    expect(slot1!.children!.every(c => c.children === undefined)).toBe(true)
  })

  it('gives each environment its branch, status and services', () => {
    expect(slot1).toMatchObject({ branch: 'feat/notes-1', dirty: 0, dir: slotDir(mainRoot, 1), summary: '3 of 3 containers up · dev ready' })
    expect(slot1!.services).toEqual(UP.map(s => ({ name: s.service, state: s.state, detail: s.status })))
    expect(main!.summary).toBe('4 of 4 containers up · app ready')
  })

  it('gives a detached checkout no branch, and names the branches on its commit in a fact', () => {
    const detached = fleetState(mainRoot, [env(1, { git: { branch: 'detached at main, fix/note-7', detached: true, sha: 'abc1234', subject: 'A commit', dirty: 2 } })]).environments[0]!
    expect(detached).toMatchObject({ branch: '', dirty: 2 })
    expect(detached.facts.slice(3)).toEqual([
      { label: 'dev pid', value: '4242' },
      { label: 'branch', value: 'detached at main, fix/note-7' },
      { label: 'at', value: 'abc1234 A commit' },
    ])
    const sb = fleetState(mainRoot, [env(1, { sandboxes: [sandbox('pool-1', { branch: 'detached' })] })]).environments[0]!.children![0]!
    expect(sb).toMatchObject({ branch: '', summary: 'detached · 2 of 2 containers up' })
  })

  it('says how the dev server and the containers stand', () => {
    const summary = (over: Partial<EnvironmentStatus>, n = 1) => fleetState(mainRoot, [env(n, over)]).environments[0]!.summary
    expect(summary({ dev: { running: true, ready: false, pid: 4242 } })).toBe('3 of 3 containers up · dev starting')
    expect(summary({ services: STOPPED, dev: { running: false, ready: false, pid: null } })).toBe('0 of 3 containers up · dev stopped')
    expect(summary({ services: [UP[1]!] })).toBe('1 of 1 container up · dev ready')
    expect(summary({ services: [], dev: { running: false, ready: false, pid: null } }, 0)).toBe('0 containers up · app stopped')
    const sandboxes = fleetState(mainRoot, [env(1, { sandboxes: [sandbox('a', { branch: null }), sandbox('b', { dir: null, branch: null, services: [] })] })]).environments[0]!.children!
    expect(sandboxes.map(s => s.summary)).toEqual(['no git worktree · 2 of 2 containers up', 'no directory, only Docker objects · no containers'])
    expect(fleetState(mainRoot, [env(0)]).environments[0]!.facts.map(f => f.label)).toEqual(['app port', 'db port', 'dbTest port', 'at'])
  })

  it('shows the ports, the address and the compose project the read gives', () => {
    expect(main!.url).toBe('https://brain.local')
    expect(slot1!.url).toBe('https://wt1.brain.local')
    expect(slot1!.facts.slice(0, 3)).toEqual([
      { label: 'app port', value: '21010' },
      { label: 'db port', value: '21011' },
      { label: 'dbTest port', value: '21012' },
    ])
  })

  // `slot list` prints the same read, so Fleet works none of it out again:
  // whatever the reader says an environment's ports, address and project are, Fleet shows.
  it('works out no port, address or compose project of its own', () => {
    const read = { ports: { web: 5173, cache: 6379 }, url: 'https://elsewhere.test', project: 'another-project' }
    const other = fleetState(mainRoot, [env(2, read)]).environments[0]!
    expect(other.url).toBe('https://elsewhere.test')
    expect(other.facts.slice(0, 2)).toEqual([{ label: 'web port', value: '5173' }, { label: 'cache port', value: '6379' }])
    expect(other.facts.map(f => f.label)).not.toContain('app port')
    expect(other.logs.flatMap(l => l.kind === 'compose' ? [l.project] : [])).toEqual(['another-project', 'another-project', 'another-project', 'another-project'])
    const unmade = fleetState(mainRoot, [{ ...free(3), ...read }]).environments[0]!
    expect(unmade.summary).toContain('at https://elsewhere.test')
    expect(unmade.facts).toEqual([{ label: 'web port', value: '5173' }, { label: 'cache port', value: '6379' }])
  })

  it('lists the log sources: the main stack\'s containers and each service, a slot\'s dev log too, a sandbox\'s containers, none for a free slot', () => {
    expect(main!.logs).toEqual([
      { id: 'containers', label: 'all containers', kind: 'compose', project: 'brain' },
      ...['app', 'db', 'db-test', 'caddy'].map(s => ({ id: `svc:${s}`, label: s, kind: 'compose', project: 'brain', service: s })),
    ])
    expect(slot1!.logs.map(l => l.id)).toEqual(['dev', 'containers', 'svc:app', 'svc:db', 'svc:db-test'])
    expect(slot1!.logs[0]).toEqual({ id: 'dev', label: 'dev server', kind: 'file', path: devLogFile(mainRoot, 1) })
    expect(slot1!.children![0]!.logs).toEqual([{ id: 'containers', label: 'all containers', kind: 'compose', project: 'brain-wt-tick-7' }])
    expect(slot1!.children![1]!.logs).toEqual([])
    expect(slot3!.logs).toEqual([])
  })

  it('offers a free slot only create, with a branch, a ref to start from and whether to seed', () => {
    expect(slot3!.actions).toEqual([{
      id: 'create',
      label: 'Create',
      params: [
        expect.objectContaining({ name: 'branch', type: 'branch' }),
        expect.objectContaining({ name: 'from', type: 'branch' }),
        expect.objectContaining({ name: 'seed', type: 'boolean', default: true }),
      ],
    }])
  })
})

describe('environmentActions', () => {
  it('offers a running slot stop, not start, and the dev server\'s restart and stop', () => {
    expect(ids(environmentActions(env(1)))).toEqual(['down', 'dev-restart', 'dev-stop', 'sync', 'migrate', 'seed', 'switch', 'destroy'])
  })

  it('offers a stopped stack start and not stop, and nothing that needs its database', () => {
    const stopped = env(1, { services: STOPPED, dev: { running: false, ready: false, pid: null } })
    expect(ids(environmentActions(stopped))).toEqual(['up', 'dev-start', 'sync', 'destroy'])
    const never = env(2, { services: [], dev: { running: false, ready: false, pid: null } })
    expect(ids(environmentActions(never))).toEqual(['up', 'dev-start', 'sync', 'destroy'])
  })

  it('offers a half-up stack both start and stop', () => {
    const half = env(1, { services: [UP[0]!, STOPPED[1]!, UP[2]!], dev: { running: false, ready: false, pid: null } })
    expect(ids(environmentActions(half))).toEqual(['up', 'down', 'dev-start', 'sync', 'destroy'])
  })

  it('offers stop while only the dev server runs', () => {
    expect(ids(environmentActions(env(1, { services: STOPPED })))).toEqual(['up', 'down', 'dev-restart', 'dev-stop', 'sync', 'destroy'])
  })

  it('offers the main stack start or stop, and migrate and seed while its app and database run', () => {
    expect(ids(environmentActions(env(0)))).toEqual(['down', 'migrate', 'seed'])
    expect(ids(environmentActions(env(0, { services: STOPPED })))).toEqual(['up'])
    expect(ids(environmentActions(env(0, { services: [] })))).toEqual(['up'])
  })

  // The status shown and the stack actions offered come from one rule: whatever
  // a container's state counts as, an environment shown up offers no Start
  // stack and one shown down no Stop stack.
  it('offers start and stop as the status Fleet shows says, whatever state the containers are in', () => {
    const states = ['running', 'restarting', 'paused', 'created', 'removing', 'exited', 'dead']
    const mixes = [[], ...states.flatMap(a => [[a], ...states.map(b => [a, b])])]
    const devs = [{ running: false, ready: false, pid: null }, { running: true, ready: true, pid: 4242 }]
    for (const mix of mixes) {
      const services = mix.map((state, i) => ({ service: `svc-${i}`, state, status: state }))
      const [main, ...slots] = fleetState(mainRoot, [env(0, { services }), ...devs.map((dev, i) => env(i + 1, { services, dev }))]).environments
      const offers = (e: typeof main) => ({ mix, status: e!.status, start: ids(e!.actions).includes('up'), stop: ids(e!.actions).includes('down') })
      // The main checkout's status is its containers' alone: it decides both.
      expect(offers(main)).toEqual({ mix, status: main!.status, start: main!.status !== 'up', stop: main!.status !== 'down' })
      // A slot's status counts its dev server too, which Stop stack also stops;
      // Start stack starts the containers, so it is offered as on main.
      for (const slot of slots)
        expect(offers(slot)).toEqual({ mix, status: slot!.status, start: offers(main).start, stop: slot!.status !== 'down' })
      expect(slots.some(s => s.status === 'up' && ids(s.actions).includes('up'))).toBe(false)
    }
  })

  it('shows a slot with no containers and its dev server running partial, offering start and stop', () => {
    const slot = fleetState(mainRoot, [env(1, { services: [] })]).environments[0]!
    expect(slot.status).toBe('partial')
    expect(ids(slot.actions).filter(id => id === 'up' || id === 'down')).toEqual(['up', 'down'])
  })

  it('marks every destroy dangerous, asks first, and offers force', () => {
    const state = fleetState(mainRoot, [env(1, { sandboxes: [sandbox('tick-7')] })])
    const slot = state.environments[0]!
    const destroys = [slot.actions.find(a => a.id === 'destroy')!, slot.children![0]!.actions.find(a => a.id === 'destroy-sandbox')!]
    for (const action of destroys) {
      expect(action.danger).toBe(true)
      expect(action.confirm).toMatch(/^Destroy /)
      expect(action.params).toEqual([{ name: 'force', label: 'Even with uncommitted work in it', type: 'boolean' }])
    }
    expect(slot.actions.filter(a => a.danger).map(a => a.id)).toEqual(['destroy'])
  })
})

describe('readFleetState', () => {
  let root = ''
  afterEach(() => {
    if (root)
      fs.rmSync(root, { recursive: true, force: true })
  })

  it('reads through readEnvironments, with the app file\'s ports and names', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-')))
    fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ name: 'notes', portBase: 23400 }))
    fs.mkdirSync(path.join(slotDir(root, 2), '.worktrees', 'tick-9'), { recursive: true })
    fs.writeFileSync(path.join(slotDir(root, 2), '.worktrees', 'tick-9', '.env'), `${SANDBOX_ENV_MARK}\n`)
    const asked: string[][] = []
    const probes: StatusProbes = {
      docker: async (args) => {
        asked.push(args)
        const out = args === PS_ARGS
          ? ['notes\tdb\trunning\tUp', 'notes-slot-2\tdb\texited\tExited (0)', 'notes-wt-tick-9\tdb-test\trunning\tUp', 'other\tdb\trunning\tUp'].join('\n')
          : ''
        return { status: 0, stdout: out, stderr: '' }
      },
      git: async (dir, args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel')
          return fs.realpathSync(dir)
        if (args === GIT_STATUS_ARGS)
          return `# branch.oid abc1234def5678\n# branch.head ${dir === root ? 'main' : 'feat/notes-2'}\n? stray.md\n`
        if (args[0] === 'branch' && args[1] === '--show-current')
          return dir.endsWith('tick-9') ? 'tick/9' : ''
        return ''
      },
      portOpen: async () => false,
      pidAlive: () => false,
    }
    const { environments } = await readFleetState(root, probes)
    expect(asked).toEqual([PS_ARGS, VOLUME_ARGS])
    expect(environments.map(e => [e.id, e.exists, e.branch, e.dirty, e.status])).toEqual([
      ['main', true, 'main', 1, 'up'],
      ['slot-1', false, '', undefined, 'free'],
      ['slot-2', true, 'feat/notes-2', 1, 'down'],
      ['slot-3', false, '', undefined, 'free'],
      ['slot-4', false, '', undefined, 'free'],
    ])
    const slot2 = environments[2]!
    expect(slot2.url).toBe('https://wt2.notes.local')
    expect(slot2.facts[0]).toEqual({ label: 'app port', value: '23420' })
    expect(slot2.facts.at(-1)).toEqual({ label: 'at', value: 'abc1234' })
    expect(slot2.children!.map(c => [c.id, c.branch, c.status])).toEqual([['slot-2/tick-9', 'tick/9', 'up']])
    expect(ids(slot2.actions)).toEqual(['up', 'dev-start', 'sync', 'destroy'])
  })
})

describe('fleetSlotCommand', () => {
  const NOT_RUNNING = { running: false, ready: false, pid: null }
  // Every kind of place, in each state that offers a different set of actions.
  const fleet = fleetState(mainRoot, [
    env(0),
    env(1, { sandboxes: [sandbox('tick-7')] }),
    env(2, { services: STOPPED, dev: NOT_RUNNING }),
    free(3),
    env(4, { services: STOPPED, sandboxes: [sandbox('tick-9', { dir: path.join(mainRoot, '.worktrees', 'tick-9') })] }),
  ])
  const stoppedMain = fleetState(mainRoot, [env(0, { services: STOPPED, sandboxes: [sandbox('tick-5')] })])
  const okRef = (ref: string) => !ref.includes('..') && !ref.includes(' ')
  const command = (envId: string, action: string, params: Record<string, unknown> = {}, state = fleet) => fleetSlotCommand(state, envId, action, params, okRef)
  const refusal = (envId: string, action: string, params: Record<string, unknown> = {}, state = fleet) => {
    try {
      command(envId, action, params, state)
    }
    catch (error) {
      return { message: (error as Error).message, code: (error as { code?: number }).code }
    }
    throw new Error(`${envId} ${action} was not refused`)
  }

  // Every action with the one `slot` command it stands for: [environment, action, params, `slot` arguments].
  const MAPPING: [string, string, Record<string, unknown>, string[], typeof fleet?][] = [
    ['main', 'up', {}, ['up', '0'], stoppedMain],
    ['main', 'down', {}, ['down', '0']],
    ['main', 'migrate', {}, ['migrate', '0']],
    ['main', 'seed', {}, ['seed', '0']],
    ['main/tick-5', 'destroy-sandbox', {}, ['destroy-sandbox', '0', 'tick-5', '--yes'], stoppedMain],
    ['slot-2', 'up', {}, ['up', '2']],
    ['slot-1', 'down', {}, ['down', '1']],
    ['slot-2', 'dev-start', {}, ['dev-start', '2']],
    ['slot-1', 'dev-stop', {}, ['dev-stop', '1']],
    ['slot-1', 'dev-restart', {}, ['dev-restart', '1']],
    ['slot-2', 'sync', {}, ['sync', '2']],
    ['slot-1', 'migrate', {}, ['migrate', '1']],
    ['slot-1', 'seed', {}, ['seed', '1']],
    ['slot-1', 'switch', { branch: 'fix/note-7-x' }, ['switch', '1', 'fix/note-7-x']],
    ['slot-2', 'destroy', {}, ['destroy', '2', '--yes']],
    ['slot-2', 'destroy', { force: true }, ['destroy', '2', '--yes', '--force']],
    ['slot-3', 'create', {}, ['create', '3']],
    ['slot-3', 'create', { branch: 'feature', seed: true }, ['create', '3', 'feature']],
    ['slot-3', 'create', { branch: 'feat/notes-9', from: 'main', seed: false }, ['create', '3', 'feat/notes-9', '--from', 'main', '--no-seed']],
    ['slot-3', 'create', { branch: '', from: 'main' }, ['create', '3', '--from', 'main']],
    ['slot-1/tick-7', 'destroy-sandbox', {}, ['destroy-sandbox', '1', 'tick-7', '--yes']],
    ['slot-4/tick-9', 'destroy-sandbox', { force: true }, ['destroy-sandbox', '4', 'tick-9', '--yes', '--force']],
  ]

  it.each(MAPPING)('%s %s %j is `slot %s`', (envId, action, params, args, state) => {
    expect(command(envId, action, params, state ?? fleet)).toEqual(args)
  })

  it('covers every action an environment can offer, and offers none it cannot run', () => {
    expect(new Set(MAPPING.map(([, action]) => action))).toEqual(new Set(FLEET_ACTION_IDS))
    const offered = [...fleet.environments, ...stoppedMain.environments].flatMap(e => [e, ...(e.children ?? [])]).flatMap(e => e.actions.map(a => a.id))
    expect(new Set(offered)).toEqual(new Set(FLEET_ACTION_IDS))
  })

  // The type holds the two lists in step: `check`'s typecheck fails on an
  // action whose id has no `slot` command, so the state never offers a button
  // that `run` would refuse.
  it('takes no action whose id has no slot command: it does not compile', () => {
    // @ts-expect-error 'restart-all' is not one of FLEET_ACTION_IDS
    const unknown: FleetAction = { id: 'restart-all', label: 'Restart everything' }
    expect(FLEET_ACTION_IDS).not.toContain(unknown.id)
  })

  it('offers each kind of place the actions the Fleet decisions list for it', () => {
    const offers = (id: string, state = fleet) => [...state.environments, ...state.environments.flatMap(e => e.children ?? [])].find(e => e.id === id)!.actions.map(a => a.id)
    expect(new Set([...offers('main'), ...offers('main', stoppedMain)])).toEqual(new Set(['up', 'down', 'migrate', 'seed']))
    expect(new Set([...offers('slot-1'), ...offers('slot-2')])).toEqual(new Set(['up', 'down', 'dev-start', 'dev-stop', 'dev-restart', 'sync', 'migrate', 'seed', 'switch', 'destroy']))
    expect(offers('slot-3')).toEqual(['create'])
    expect(offers('slot-1/tick-7')).toEqual(['destroy-sandbox'])
  })

  it('refuses an environment that is not in the fleet now', () => {
    for (const envId of ['slot-5', 'slot-1/tick-8', 'main/tick-7', 'nope', ''])
      expect(refusal(envId, 'up'), envId).toEqual({ message: expect.stringMatching(/^there is no environment ".*" in the fleet now; it has main, slot-1, slot-1\/tick-7, slot-2/), code: 2 })
  })

  it('refuses an action the environment does not offer now', () => {
    expect(refusal('slot-1', 'up')).toEqual({ message: 'slot 1 offers no "up" now; it offers down, dev-restart, dev-stop, sync, migrate, seed, switch, destroy.', code: 2 })
    expect(refusal('slot-2', 'down').message).toMatch(/^slot 2 offers no "down" now/)
    expect(refusal('slot-2', 'seed').message).toMatch(/^slot 2 offers no "seed" now/)
    expect(refusal('slot-3', 'up').message).toBe('slot 3 offers no "up" now; it offers create.')
    expect(refusal('slot-1', 'create').message).toMatch(/^slot 1 offers no "create" now/)
    expect(refusal('main', 'destroy').message).toMatch(/^main offers no "destroy" now/)
    expect(refusal('main', 'dev-start').message).toMatch(/^main offers no "dev-start" now/)
    expect(refusal('main', 'seed', {}, stoppedMain).message).toMatch(/^main offers no "seed" now/)
    expect(refusal('slot-1', 'destroy-sandbox').message).toMatch(/^slot 1 offers no "destroy-sandbox" now/)
    expect(refusal('slot-1/tick-7', 'destroy').message).toMatch(/^tick-7 offers no "destroy" now/)
    expect(refusal('slot-1', 'rm -rf').message).toMatch(/^slot 1 offers no "rm -rf" now/)
  })

  it('refuses parameters the action does not declare, of the wrong type, starting with "-", or a branch git would not take', () => {
    expect(refusal('slot-1', 'down', { force: true })).toEqual({ message: 'down takes no force.', code: 2 })
    expect(refusal('slot-2', 'destroy', { yes: true }).message).toBe('destroy takes no yes; it takes force.')
    expect(refusal('slot-2', 'destroy', { force: 'yes' }).message).toBe('force is true or false, not "yes".')
    expect(refusal('slot-3', 'create', { seed: 'no' }).message).toBe('seed is true or false, not "no".')
    expect(refusal('slot-3', 'create', { branch: 7 }).message).toBe('branch is text, not 7.')
    expect(refusal('slot-3', 'create', { branch: '--orphan' }).message).toBe('branch may not start with "-": --orphan.')
    expect(refusal('slot-3', 'create', { from: '-f' }).message).toBe('from may not start with "-": -f.')
    expect(refusal('slot-3', 'create', { branch: 'a..b' }).message).toBe('branch "a..b" is not a valid branch name.')
    expect(refusal('slot-1', 'switch', { branch: 'has space' }).message).toBe('branch "has space" is not a valid branch name.')
  })

  it('refuses a switch with no branch to switch to', () => {
    expect(refusal('slot-1', 'switch')).toEqual({ message: 'switch needs branch.', code: 2 })
    expect(refusal('slot-1', 'switch', { branch: '' }).message).toBe('switch needs branch.')
  })

  it('gives every environment its slot target, a sandbox its home\'s number and its slug', () => {
    const targets = fleet.environments.flatMap(e => [e, ...(e.children ?? [])]).map(e => [e.id, e.target])
    expect(targets).toEqual([
      ['main', { n: 0 }],
      ['slot-1', { n: 1 }],
      ['slot-1/tick-7', { n: 1, slug: 'tick-7' }],
      ['slot-2', { n: 2 }],
      ['slot-3', { n: 3 }],
      ['slot-4', { n: 4 }],
      ['slot-4/tick-9', { n: 4, slug: 'tick-9' }],
    ])
  })

  it('takes the slot and the slug from the environment\'s target, never out of its id', () => {
    // Ids of another shape: no `slot-` prefix, and a `/` inside a sandbox's part.
    // Parsing them would hand `slot` environment 0 or NaN, or the slug cut at its `/`.
    const reshaped = { environments: fleet.environments.map(e => ({
      ...e,
      id: `env:${e.id}`,
      children: e.children?.map(c => ({ ...c, id: `env:${c.id}/kept/whole` })),
    })) }
    expect(command('env:slot-2', 'up', {}, reshaped)).toEqual(['up', '2'])
    expect(command('env:main', 'migrate', {}, reshaped)).toEqual(['migrate', '0'])
    expect(command('env:slot-1/tick-7/kept/whole', 'destroy-sandbox', {}, reshaped)).toEqual(['destroy-sandbox', '1', 'tick-7', '--yes'])
  })

  it('passes --force to a destroy only when force is true, so `slot` refuses uncommitted work otherwise', () => {
    expect(command('slot-2', 'destroy', { force: false })).not.toContain('--force')
    expect(command('slot-1/tick-7', 'destroy-sandbox', { force: false })).not.toContain('--force')
    expect(command('slot-1/tick-7', 'destroy-sandbox', { force: true })).toContain('--force')
  })
})
