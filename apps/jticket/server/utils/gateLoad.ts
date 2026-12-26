// What the machine was doing when a gate issue was reported — stamped by the
// server on every sighting, so nobody is asked: whether the codebase's
// machine lock (the first lock its fleet record's `locks` command lists — the
// one the Fleet page's summary names) was held or queued for, and how many
// agent sessions herdr saw working. The run's scope comes with the report.
//
// Never refuses and never slows a report: each part is read with a short
// deadline, and a part that can't be read in time — no fleet record, no
// locks command, herdr down — is left empty.
import { currentLocks } from './fleetLocks'
import { bridgeAgents } from './herdrBridge'
import { findKnownRepo, type Store } from './store'
import type { SightingLoad } from '../../app/utils/gateIssues'

/** How long a part may take before it is left empty. */
const PART_DEADLINE_MS = 1_500

function within<T>(p: Promise<T>, ms = PART_DEADLINE_MS): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    timer.unref?.()
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      },
    )
  })
}

/** The machine's load now, for the codebase at `repo` — the lock and the agents; the report's own scope is added by the caller. */
export async function machineLoad(store: Pick<Store, 'repos'>, repo: string): Promise<Omit<SightingLoad, 'scope'>> {
  const record = repo ? (findKnownRepo(store as Store, repo)?.fleet ?? null) : null
  const [locks, agents] = await Promise.all([
    record?.locks.length ? within(currentLocks(repo, record)) : Promise.resolve(null),
    within(bridgeAgents()),
  ])
  let lock: SightingLoad['lock'] = ''
  if (locks?.ok) {
    const main = locks.locks[0]
    lock = !main ? '' : main.waiting.length ? 'queued' : main.holder ? 'held' : 'free'
  }
  return { lock, agents: agents ? agents.filter((a) => a.agent_status === 'working').length : null }
}
