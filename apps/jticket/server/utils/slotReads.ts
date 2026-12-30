// A codebase's slots as they are now, for whoever is choosing one: the fleet
// read once, the facts about its projects and graph runs taken off the store,
// and the rules of app/utils/fleetSlots.ts over both. readSlots is the only
// caller of slotCandidates (tests/slotReads.test.ts holds the server to it), so
// a new slot rule reaches every asker from here.
//
// The fleet read takes seconds and runs the codebase's own command; the store
// moves meanwhile. So readSlots answers `choose`, to be called on the store the
// caller is about to write, in the same breath: two runs starting together
// then never take the same slot.
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { findSlot, guideSlotVar, noSlotsWhy, slotCandidates, slotValuesFor, type MainCheckout, type SlotChoice, type SlotLease, type SlotOptions, type SlotProject } from '../../app/utils/fleetSlots'
import { slotHolders } from '../../app/utils/graphSlots'
import { refusedSlots } from '../../app/utils/slotGate'
import type { FleetEnvView } from '../../app/utils/fleet'
import { expandHome } from './github'
import { findKnownRepo, loadStore, type Project, type Store } from './store'

/** How long whoever asks waits on the fleet's state command. */
const FLEET_WAIT_MS = 20_000

/**
 * Its run is on but has no slot yet, and the last one let go of the slot its
 * variable still names: until the check settles one, it claims none. Counted
 * as running there it would hold up the very run it waits for.
 */
const slotless = (p: Project): boolean => !!p.auto?.enabled && !!p.auto.slotGate?.released && !p.auto.slotGate.settled

/** The tickets being worked on: a shipped project with one has not let go of its slot. */
export const ticketsInProgress = (store: Partial<Pick<Store, 'tickets'>>) => (store.tickets ?? []).filter((t) => t.status === 'in_progress')

/** The projects with a ticket in progress, by id. */
const workingProjects = (store: Partial<Pick<Store, 'tickets'>>): Set<string | null> => new Set(ticketsInProgress(store).map((t) => t.projectId))

/**
 * One project as the slot rules read it. Whoever asks about a slot's holder —
 * is its run on in it, has it let go of it? — asks this, never `auto` itself:
 * a run that is on but slotless holds nothing.
 */
export const slotProject = (store: Partial<Pick<Store, 'tickets'>>, p: Project, working = workingProjects(store)): SlotProject => ({
  key: p.key,
  done: !!p.doneAt,
  vars: p.vars ?? null,
  running: !!p.auto?.enabled && !p.auto.queue && !slotless(p),
  shipped: slotless(p) || (!p.auto?.enabled && !!p.auto?.shipped?.ok),
  working: working.has(p.id),
  chosen: !p.auto?.enabled && !!p.auto?.slotByHand,
  // Being refused changes neither running nor shipped: only its variable's claim goes, not the one its branch makes on a slot.
  refused: p.auto?.enabled ? refusedSlots(p.auto.slotGate) : [],
})

/** A codebase's projects as the slot rules read them. */
function slotProjects(store: Pick<Store, 'projects'> & Partial<Pick<Store, 'tickets'>>, repo: string): SlotProject[] {
  const working = workingProjects(store)
  return store.projects.filter((p) => p.repo === repo).map((p) => slotProject(store, p, working))
}

/** The slots the codebase's graph runs keep, each with the one run that has it. */
export const slotLeases = (store: Pick<Store, 'graphs'>, repo: string): SlotLease[] =>
  slotHolders(
    (store.graphs ?? [])
      .filter((g) => g.repo === repo && g.run?.enabled)
      .map((g) => ({ graph: g.key, startedAt: g.run!.startedAt, slots: g.run!.slots })),
  )

/** The variable a codebase's worktree guide reads a slot from ('' = it has no slots). */
export function repoSlotVar(store: Pick<Store, 'repos'>, repo: string): string {
  const path = repo ? expandHome(repo) : ''
  return path ? guideSlotVar(findKnownRepo(store as Store, path)?.worktreeGuide?.body) : ''
}

/** A path's real path; the path as given when it can't be resolved (or is ''). */
export function realOr(path: string): string {
  if (!path) return path
  try { return realpathSync(path) } catch { return path }
}

/** The codebase's main checkout — its root (as given and real) and default branch — which is never a slot. */
export function mainCheckoutOf(store: Store, repo: string): MainCheckout {
  let dir = ''
  try { dir = resolveRepoDir(repo) } catch { return {} }
  return { dirs: [...new Set([dir, realOr(dir)])], branch: findKnownRepo(store, expandHome(repo))?.defaultBranch ?? '' }
}

const git = (dir: string, args: string[]): Promise<boolean> =>
  new Promise((resolve) => execFile('git', ['--no-optional-locks', '-C', dir, ...args], { timeout: 5_000 }, (err) => resolve(!err)))

/** Which of the branches nothing owns are already in the default branch — so a slot holding one can be had. */
export async function landedBranches(dir: string, environments: readonly FleetEnvView[], defaultBranch: string): Promise<(branch: string) => boolean> {
  const base = defaultBranch.trim()
  const names = [...new Set(environments.filter((e) => e.exists && e.branch && !e.project && !e.ticket).map((e) => e.branch))]
  const landed = new Set<string>(base ? [base] : [])
  await Promise.all(names.filter((b) => b !== base && !b.startsWith('-')).map(async (b) => {
    if (!base) return
    for (const into of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
      if (await git(dir, ['merge-base', '--is-ancestor', `refs/heads/${b}`, into])) return void landed.add(b)
    }
  }))
  return (b) => landed.has(b)
}

export interface SlotsRead {
  /** '' = the codebase's guide names no slot variable. */
  slotVar: string
  /** Why there are no slots to choose from ('' = there are). */
  why: string
  /** The fleet's environments, [] when it couldn't be read. */
  environments: FleetEnvView[]
  /** Is this branch, which nothing owns, already in the default branch? */
  landed: (branch: string) => boolean
  /** The slots over this store, for a build or a graph. null when there are none. */
  choose: (store: Store, opts?: Pick<SlotOptions, 'exclude' | 'own' | 'graph'>) => SlotChoice | null
}

/** Read a codebase's slots, waiting on its fleet for `waitMs` at most. Never throws. */
export async function readSlots(repo: string, maxAgeMs = 1_500, waitMs = FLEET_WAIT_MS): Promise<SlotsRead> {
  const store = loadStore()
  const slotVar = repoSlotVar(store, repo)
  const none = (why: string, environments: FleetEnvView[] = []): SlotsRead => ({ slotVar, why, environments, landed: () => false, choose: () => null })
  if (!slotVar) return none("the codebase's worktree guide names no slot variable")
  try {
    const dir = resolveRepoDir(repo)
    const fleet = await Promise.race([getFleet(dir, maxAgeMs), new Promise<null>((r) => setTimeout(() => r(null), waitMs).unref?.())])
    if (!fleet) return none("the fleet didn't answer in time")
    if (fleet.source !== 'contract') return none(fleet.error ? `the codebase's fleet record can't be read: ${fleet.error}` : 'the codebase has no fleet record, so jTicket knows none of its slots')
    const main = mainCheckoutOf(store, repo)
    const environments = fleet.environments.map((e) => ({ ...e, dir: realOr(e.dir) }))
    const allowed = slotValuesFor(environments, slotVar, main)
    if (!allowed.length) return none(noSlotsWhy(environments, slotVar, main), environments)
    const landed = await landedBranches(dir, environments, main.branch ?? '')
    return {
      slotVar,
      why: '',
      environments,
      landed,
      choose: (s, opts = {}) => {
        // The marks as they are now, not as they were when the fleet was read.
        const marks = findKnownRepo(s, expandHome(repo))?.reservedSlots ?? []
        const envs = environments.map((e) => ({ ...e, reserved: marks.find((m) => m.env === e.id) ?? null }))
        return slotCandidates(envs, slotProjects(s, repo), slotVar, { allowed, leases: slotLeases(s, repo), landed, ...opts })
      },
    }
  } catch (err: any) {
    return none(`the fleet could not be read: ${String(err?.statusMessage ?? err?.message ?? err).slice(0, 200)}`)
  }
}

/**
 * Variables as the operator sent them for `project`, a slot among them named
 * by its value ('slot-1' → '1'), as every other path stores it. Left as sent
 * when it is the one set already, names no slot, or the fleet can't be read.
 */
export async function withSlotValue(project: Pick<Project, 'repo' | 'vars'>, vars: unknown): Promise<unknown> {
  const slotVar = repoSlotVar(loadStore(), project.repo)
  const sent = slotVar && vars && typeof vars === 'object' ? String((vars as Record<string, unknown>)[slotVar] ?? '').trim() : ''
  if (!sent || sent === project.vars?.[slotVar]) return vars
  const choice = (await readSlots(project.repo)).choose(loadStore())
  const slot = choice && findSlot(choice, sent)
  return slot ? { ...(vars as object), [slotVar]: slot.value } : vars
}
