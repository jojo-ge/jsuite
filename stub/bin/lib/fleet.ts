import type { AppFile } from './app.js'
import type { EnvironmentStatus, SandboxStatus, StatusProbes } from './slot-status.js'
import { environmentProject, environmentUrl, portsFor, readAppFile } from './app.js'
import { devLogFile } from './slot.js'
import { readEnvironments, REAL_PROBES } from './slot-status.js'
import { Refusal } from './stack-commands.js'

/**
 * The app's environments in jTicket's Fleet contract
 * (`GET http://localhost:43000/api/fleet/contract`), for `bin/fleet.ts
 * state`: the main checkout, slots 1 to 4 (a free one as a place with
 * nothing in it yet) and each one's sandboxes as its children, each with its
 * branch, status, services, log sources and the actions valid right now.
 *
 * It is read with `readEnvironments`, the reader `slot list` prints, so Fleet
 * and the terminal never disagree. Everything here is pure but
 * `readFleetState`, which reads.
 *
 * An action's id names the `slot` command it stands for (`slot up <n>`,
 * `slot destroy-sandbox <n> <slug>`), and `fleetSlotCommand` turns one into
 * that command's arguments for `bin/fleet.ts run`.
 */

export type FleetStatus = 'up' | 'partial' | 'down' | 'free' | 'unknown'

export interface FleetParam {
  name: string
  label: string
  type: 'text' | 'branch' | 'boolean'
  required?: boolean
  default?: boolean
  help?: string
}

export interface FleetAction {
  id: string
  label: string
  danger?: boolean
  confirm?: string
  params?: FleetParam[]
}

export type FleetLog
  = | { id: string, label: string, kind: 'file', path: string }
    | { id: string, label: string, kind: 'compose', project: string, service?: string }

/**
 * An environment as the `slot` commands address it: environment n (0 the main
 * checkout, 1 to 4 a slot) and, for a sandbox, its slug. Not a contract field:
 * jTicket keeps only the contract's and echoes back only the id, so
 * `fleetSlotCommand` finds the environment by id and reads its target here,
 * never out of the id string.
 */
export interface SlotTarget {
  n: number
  slug?: string
}

export interface FleetEnvironment {
  id: string
  target: SlotTarget
  name: string
  kind: 'main' | 'slot' | 'sandbox' | 'leftover'
  exists: boolean
  dir: string
  branch: string
  dirty?: number
  status: FleetStatus
  summary: string
  url: string
  facts: { label: string, value: string }[]
  services: { name: string, state: string, detail: string }[]
  logs: FleetLog[]
  actions: FleetAction[]
  children?: FleetEnvironment[]
}

/**
 * Environment n's id and its target, built together: the id is `main` or
 * `slot-<n>`, and a sandbox's is its home's id, `/` and its slug.
 */
function envIdentity(target: SlotTarget): { id: string, target: SlotTarget } {
  const home = target.n === 0 ? 'main' : `slot-${target.n}`
  return { id: target.slug === undefined ? home : `${home}/${target.slug}`, target }
}

type Services = EnvironmentStatus['services']

const running = (services: Services, name: string): boolean => services.some(s => s.service === name && s.state === 'running')

const upCount = (states: string[]): number => states.filter(s => s === 'running').length

/** Up when every state is running, partial when some are, down when none is or there is nothing to run. */
function fleetStatusOf(states: string[]): FleetStatus {
  const up = upCount(states)
  return up && up === states.length ? 'up' : up ? 'partial' : 'down'
}

/** The stack's states: its containers', or one stopped stack when it has none. */
function stackStates(e: EnvironmentStatus): string[] {
  return e.services.length ? e.services.map(s => s.state) : ['stopped']
}

/** What an environment's status counts: its stack, and a slot's dev server as one more. */
function environmentStates(e: EnvironmentStatus): string[] {
  return [...stackStates(e), ...(e.n === 0 ? [] : [e.dev.running ? 'running' : 'stopped'])]
}

/** "2 of 3 containers up", or "no containers". */
function containersSummary(services: Services, none = 'no containers'): string {
  if (!services.length)
    return none
  return `${upCount(services.map(s => s.state))} of ${services.length} container${services.length === 1 ? '' : 's'} up`
}

/** The services as the contract names their fields. */
function fleetServices(services: Services): FleetEnvironment['services'] {
  return services.map(s => ({ name: s.service, state: s.state, detail: s.status }))
}

/** A compose project's log, every service on one timeline. */
function allContainersLog(project: string): FleetLog {
  return { id: 'containers', label: 'all containers', kind: 'compose', project }
}

const FORCE: FleetParam = { name: 'force', label: 'Even with uncommitted work in it', type: 'boolean' }

/**
 * What can be done to an environment now. A stack that is all up offers no
 * start and a stopped one no stop; migrate, seed and switch run in the `app`
 * container against the database, so they wait for both to be running.
 */
export function environmentActions(e: EnvironmentStatus): FleetAction[] {
  if (!e.exists) {
    return [{
      id: 'create',
      label: 'Create',
      params: [
        { name: 'branch', label: 'Branch', type: 'branch', help: 'Left empty, the slot is detached: at the ref below when one is given, else at the main checkout\'s HEAD.' },
        { name: 'from', label: 'Start a new branch from', type: 'branch', help: 'Only for a branch that does not exist yet.' },
        { name: 'seed', label: 'Seed the dev database', type: 'boolean', default: true },
      ],
    }]
  }
  // One rule, `fleetStatusOf`, for the status Fleet shows and the stack's
  // actions: Stop stack stops what that status counts, so it is offered unless
  // the status is down; Start stack starts the stack, so it is offered unless
  // the stack is up — and a stack shown up is never offered a start.
  const dbReady = running(e.services, 'app') && running(e.services, 'db')
  const stack: FleetAction[] = [
    ...(fleetStatusOf(stackStates(e)) === 'up' ? [] : [{ id: 'up', label: 'Start stack' }]),
    ...(fleetStatusOf(environmentStates(e)) !== 'down'
      ? [{ id: 'down', label: 'Stop stack', confirm: e.n === 0 ? 'Stop the main stack? Its data is kept.' : `Stop ${e.name}'s containers and dev server? Its data is kept.` }]
      : []),
  ]
  const database: FleetAction[] = dbReady
    ? [
        { id: 'migrate', label: 'Run migrations' },
        { id: 'seed', label: 'Seed dev database', confirm: `Drop every table of ${e.name}'s dev database, migrate and seed it?` },
      ]
    : []
  if (e.n === 0)
    return [...stack, ...database]
  return [
    ...stack,
    ...(e.dev.running
      ? [{ id: 'dev-restart', label: 'Restart dev server' }, { id: 'dev-stop', label: 'Stop dev server' }]
      : [{ id: 'dev-start', label: 'Start dev server' }]),
    { id: 'sync', label: 'Sync dependencies' },
    ...database,
    ...(dbReady
      ? [{
          id: 'switch',
          label: 'Switch branch',
          confirm: `Switch ${e.name} to another branch? A project may live here: its integration branch is what the slot is on now.`,
          params: [{ name: 'branch', label: 'Branch', type: 'branch', required: true } satisfies FleetParam],
        }]
      : []),
    {
      id: 'destroy',
      label: 'Destroy slot',
      danger: true,
      confirm: `Destroy ${e.name}: its dev server, its databases, its worktree and every sandbox cut in it. Branches are kept. This cannot be undone.`,
      params: [FORCE],
    },
  ]
}

function sandboxEnvironment(home: EnvironmentStatus, sb: SandboxStatus): FleetEnvironment {
  return {
    ...envIdentity({ n: home.n, slug: sb.slug }),
    name: sb.slug,
    kind: sb.dir ? 'sandbox' : 'leftover',
    exists: true,
    dir: sb.dir ?? '',
    // A detached sandbox is on no branch, and jTicket joins environments by branch.
    branch: sb.branch === null || sb.branch === 'detached' ? '' : sb.branch,
    status: fleetStatusOf(sb.services.map(s => s.state)),
    summary: [
      sb.dir ? (sb.branch === null ? 'no git worktree' : '') : 'no directory, only Docker objects',
      sb.branch === 'detached' ? 'detached' : '',
      containersSummary(sb.services),
    ].filter(Boolean).join(' · '),
    url: '',
    facts: [{ label: 'compose project', value: sb.project }],
    services: fleetServices(sb.services),
    logs: sb.services.length ? [allContainersLog(sb.project)] : [],
    actions: [{
      id: 'destroy-sandbox',
      label: 'Destroy sandbox',
      danger: true,
      confirm: `Destroy the sandbox ${sb.slug}: its containers, its test database and its worktree. The branch is kept.`,
      params: [FORCE],
    }],
  }
}

/** One environment of `readEnvironments` in the contract's shape; `mainRoot` places a slot's dev log. */
function fleetEnvironment(app: AppFile, mainRoot: string, e: EnvironmentStatus): FleetEnvironment {
  const identity = envIdentity({ n: e.n })
  const ports = portsFor(app.portBase, e.n)
  const url = environmentUrl(app.name, e.n)
  const portFacts = Object.entries(ports).map(([service, port]) => ({ label: `${service} port`, value: String(port) }))
  if (!e.exists) {
    return {
      ...identity,
      name: e.name,
      kind: 'slot',
      exists: false,
      dir: e.dir,
      branch: '',
      status: 'free',
      summary: `free: a second full checkout with its own databases and dev server, at ${url}`,
      url: '',
      facts: portFacts,
      services: [],
      logs: [],
      actions: environmentActions(e),
      children: [],
    }
  }
  const project = environmentProject(app.name, e.n)
  const devWord = e.n === 0 ? 'app' : 'dev'
  const dev = e.dev.ready ? `${devWord} ready` : e.dev.running ? `${devWord} starting` : `${devWord} stopped`
  return {
    ...identity,
    name: e.name,
    kind: e.n === 0 ? 'main' : 'slot',
    exists: true,
    dir: e.dir,
    // Detached, it is on no branch: jTicket joins environments by branch, so it gets none, and the commit's branches go in a fact.
    branch: e.git && !e.git.detached ? e.git.branch : '',
    ...(e.git ? { dirty: e.git.dirty } : {}),
    status: fleetStatusOf(environmentStates(e)),
    summary: `${containersSummary(e.services, '0 containers up')} · ${dev}`,
    url,
    facts: [
      ...portFacts,
      ...(e.dev.pid ? [{ label: 'dev pid', value: String(e.dev.pid) }] : []),
      ...(e.git?.detached ? [{ label: 'branch', value: e.git.branch }] : []),
      ...(e.git ? [{ label: 'at', value: `${e.git.sha} ${e.git.subject}`.trim().slice(0, 80) }] : []),
    ],
    services: fleetServices(e.services),
    logs: [
      ...(e.n === 0 ? [] : [{ id: 'dev', label: 'dev server', kind: 'file' as const, path: devLogFile(mainRoot, e.n) }]),
      ...(e.services.length ? [allContainersLog(project)] : []),
      ...e.services.map(s => ({ id: `svc:${s.service}`, label: s.service, kind: 'compose' as const, project, service: s.service })),
    ],
    actions: environmentActions(e),
    children: e.sandboxes.map(sb => sandboxEnvironment(e, sb)),
  }
}

/** Pure. A whole `readEnvironments` read as the JSON `state` prints. */
export function fleetState(app: AppFile, mainRoot: string, environments: EnvironmentStatus[]): { environments: FleetEnvironment[] } {
  return { environments: environments.map(e => fleetEnvironment(app, mainRoot, e)) }
}

/** The fleet now: `readEnvironments` of the app at `mainRoot`, in the contract's shape. */
export async function readFleetState(mainRoot: string, probes: StatusProbes = REAL_PROBES): Promise<{ environments: FleetEnvironment[] }> {
  return fleetState(readAppFile(mainRoot), mainRoot, await readEnvironments(mainRoot, probes))
}

/** The action ids `environmentActions` offers, each the `slot` command it stands for. */
export const FLEET_ACTION_IDS = ['up', 'down', 'dev-start', 'dev-stop', 'dev-restart', 'sync', 'migrate', 'seed', 'switch', 'destroy', 'create', 'destroy-sandbox'] as const

export type FleetActionId = typeof FLEET_ACTION_IDS[number]

/** A parameter's value as `run` was handed it, checked against what its action declares. */
type ParamValues = Record<string, string | boolean>

/** The `slot` arguments of each action, from its environment and its checked parameters. */
const SLOT_ARGS: Record<FleetActionId, (n: string, p: ParamValues, slug: string) => string[]> = {
  'up': n => ['up', n],
  'down': n => ['down', n],
  'dev-start': n => ['dev-start', n],
  'dev-stop': n => ['dev-stop', n],
  'dev-restart': n => ['dev-restart', n],
  'sync': n => ['sync', n],
  'migrate': n => ['migrate', n],
  'seed': n => ['seed', n],
  'switch': (n, p) => ['switch', n, p.branch as string],
  // No branch is a detached slot, at `from` when it is given; the dev database is seeded unless seed is false.
  'create': (n, p) => ['create', n, ...(p.branch ? [p.branch as string] : []), ...(p.from ? ['--from', p.from as string] : []), ...(p.seed === false ? ['--no-seed'] : [])],
  // jTicket has asked already, so --yes; uncommitted work is lost only with force, else `slot` refuses it.
  'destroy': (n, p) => ['destroy', n, '--yes', ...(p.force === true ? ['--force'] : [])],
  'destroy-sandbox': (n, p, slug) => ['destroy-sandbox', n, slug, '--yes', ...(p.force === true ? ['--force'] : [])],
}

/** The environment with this id, a child included, in the fleet as it stands. */
function findEnvironment(environments: FleetEnvironment[], id: string): FleetEnvironment | undefined {
  for (const e of environments) {
    if (e.id === id)
      return e
    const child = e.children?.find(c => c.id === id)
    if (child)
      return child
  }
  return undefined
}

/**
 * The action's parameters, each checked against its declaration: only the
 * names it declares, a boolean for a boolean, a string for text and a branch,
 * nothing that starts with `-`, a branch `isRef` accepts, and every required
 * one there. An empty string is a value not given.
 */
function checkParams(action: FleetAction, given: Record<string, unknown>, isRef: (ref: string) => boolean): ParamValues {
  const declared = new Map((action.params ?? []).map(p => [p.name, p]))
  const unknown = Object.keys(given).filter(name => !declared.has(name))
  if (unknown.length)
    throw new Refusal(`${action.id} takes no ${unknown.join(', ')}${declared.size ? `; it takes ${[...declared.keys()].join(', ')}` : ''}.`, 2)
  const values: ParamValues = {}
  for (const param of declared.values()) {
    const value = given[param.name]
    if (value === undefined || value === null || value === '') {
      if (param.required)
        throw new Refusal(`${action.id} needs ${param.name}.`, 2)
      continue
    }
    if (param.type === 'boolean') {
      if (typeof value !== 'boolean')
        throw new Refusal(`${param.name} is true or false, not ${JSON.stringify(value)}.`, 2)
      values[param.name] = value
      continue
    }
    if (typeof value !== 'string')
      throw new Refusal(`${param.name} is text, not ${JSON.stringify(value)}.`, 2)
    if (value.startsWith('-'))
      throw new Refusal(`${param.name} may not start with "-": ${value}.`, 2)
    if (param.type === 'branch' && !isRef(value))
      throw new Refusal(`${param.name} "${value}" is not a valid branch name.`, 2)
    values[param.name] = value
  }
  return values
}

/**
 * Pure. The `slot` command's arguments for one Fleet action (`./<app> slot
 * <these>`), for `bin/fleet.ts run`: the environment and the action must be in
 * the fleet as it stands now (`fleetState`), so a stopped stack cannot be
 * stopped and a free slot cannot be seeded, and the parameters are checked
 * against the action's declaration. `isRef` says whether a branch name is
 * well formed (`git check-ref-format`). A refusal throws a `Refusal`, code 2.
 */
export function fleetSlotCommand(
  state: { environments: FleetEnvironment[] },
  envId: string,
  actionId: string,
  params: Record<string, unknown>,
  isRef: (ref: string) => boolean,
): string[] {
  const environment = findEnvironment(state.environments, envId)
  if (!environment)
    throw new Refusal(`there is no environment "${envId}" in the fleet now; it has ${state.environments.flatMap(e => [e.id, ...(e.children ?? []).map(c => c.id)]).join(', ')}.`, 2)
  const action = environment.actions.find(a => a.id === actionId)
  if (!action)
    throw new Refusal(`${environment.name} offers no "${actionId}" now; it offers ${environment.actions.map(a => a.id).join(', ') || 'nothing'}.`, 2)
  if (!(FLEET_ACTION_IDS as readonly string[]).includes(action.id))
    throw new Refusal(`"${action.id}" has no slot command.`, 2)
  const { n, slug } = environment.target
  return SLOT_ARGS[action.id as FleetActionId](String(n), checkParams(action, params, isRef), slug ?? '')
}
