// One connect session per project (TICK-1853). Before a cut, a chosen slot, the
// slot gate or the Connect worktree button starts one, it asks herdr whether
// one is out already — and then tells that one the slot instead: two sessions
// switching slots for one branch undo each other. The one out is never closed
// for a new one: that can cut a slot switch half way. Its pane closes once the
// branch is linked and it has stopped (jobPanes.ts).
import { connectSessionToTell, connectUpdateText } from '../../app/utils/slotGate'
import type { Project } from './store'

type Connecting = Pick<Project, 'key' | 'integrationBranch' | 'vars'>

export interface ToldConnect {
  /** The session that is out. */
  agent: string
  /** Why it could not be told; '' = it was. */
  why: string
}

/** Agent → when it was last told of a slot: a link from before that is not its answer. */
const told = new Map<string, string>()
export const connectToldAt = (agent: string): string => told.get(agent.toLowerCase()) ?? ''

/**
 * Tell the project's connect session, when herdr lists one, which slot it is
 * now. null = none is out (or herdr can't be asked): start one. One that has
 * stopped is told too, and takes the work up again; when that fails it is as
 * good as gone, so the answer is null.
 */
export async function tellConnectSession(project: Connecting, slotVar: string, settled: string): Promise<ToldConnect | null> {
  const byName = await herdrAgents()
  const out = byName ? connectSessionToTell(project.key, byName) : null
  if (!out) return null
  const { agent } = out
  const value = (project.vars?.[slotVar] ?? '').trim()
  // herdr types nothing into a session with a question open.
  if (out.asking) return { agent, why: `${project.key}'s connect session (${agent}) is asking you something in its herdr pane${value ? `, and hasn't been told ${slotVar} = ${value}` : ''} — answer it there` }
  try {
    told.set(agent.toLowerCase(), now())
    await submitPrompt(agent, connectUpdateText({
      projectKey: project.key,
      branch: project.integrationBranch.trim(),
      slotVar,
      value,
      settled,
    }))
    return { agent, why: '' }
  } catch (err: any) {
    if (out.stopped) return null
    const text = String(err?.statusMessage || err?.message || err).trim().slice(0, 200)
    return { agent, why: `${project.key}'s connect session (${agent}) is out and could not be told: ${text}` }
  }
}

const connecting = new Map<string, Promise<unknown>>()

/**
 * Have one session connect the project: the one out is told, else `start` runs.
 * One at a time for each project — a session is only listed once it is up, so
 * two askers at once would each find none.
 */
export async function connectOnce<T>(project: Connecting, slotVar: string, settled: string, start: () => Promise<T>): Promise<{ live: ToldConnect } | { live: null; started: T }> {
  return inTurn(project.key, async () => {
    const live = await tellConnectSession(project, slotVar, settled)
    return live ? { live } : { live: null, started: await start() }
  })
}

/** Run `fn` unless a connect session is being sent or told for the project; one asked for meanwhile waits for `fn`. */
export async function unlessConnecting(projectKey: string, fn: () => Promise<void>): Promise<void> {
  if (!connecting.has(projectKey)) await inTurn(projectKey, fn)
}

async function inTurn<T>(projectKey: string, fn: () => Promise<T>): Promise<T> {
  const before = connecting.get(projectKey)
  const mine = (async () => {
    await before?.catch(() => {})
    return fn()
  })()
  connecting.set(projectKey, mine)
  try {
    return await mine
  } finally {
    if (connecting.get(projectKey) === mine) connecting.delete(projectKey)
  }
}
