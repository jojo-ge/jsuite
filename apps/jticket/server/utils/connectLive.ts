// One connect session per project (TICK-1853). Before a cut, a chosen slot, the
// slot gate or the Connect worktree button starts one, it asks herdr whether
// one is out already — and then tells that one the slot instead: two sessions
// switching slots for one branch undo each other. The one out is never closed:
// that can cut a slot switch half way.
import { connectSessionsOut, connectUpdateText } from '../../app/utils/slotGate'
import type { Project } from './store'

export interface ToldConnect {
  /** The session that is out. */
  agent: string
  /** Why it could not be told; '' = it was. */
  why: string
}

/**
 * Tell the project's connect session, when herdr lists one, which slot it is
 * now. null = none is out (or herdr can't be asked): start one. One that has
 * stopped is told too, and takes the work up again; when that fails it is as
 * good as gone, so the answer is null.
 */
export async function tellConnectSession(project: Pick<Project, 'key' | 'integrationBranch' | 'vars'>, slotVar: string, settled: string): Promise<ToldConnect | null> {
  const byName = await herdrAgents()
  const out = byName ? connectSessionsOut(project.key, byName.keys()) : []
  if (!out.length) return null
  const stopped = (name: string) => ['idle', 'done'].includes(byName!.get(name) ?? '')
  const agent = out.find((a) => !stopped(a)) ?? out.at(-1)!
  // herdr types nothing into a session with a question open.
  if (byName!.get(agent) === 'blocked') return { agent, why: `${project.key}'s connect session (${agent}) is asking you something — answer it in its herdr pane` }
  try {
    await submitPrompt(agent, connectUpdateText({
      projectKey: project.key,
      branch: project.integrationBranch.trim(),
      slotVar,
      value: (project.vars?.[slotVar] ?? '').trim(),
      settled,
    }))
    return { agent, why: '' }
  } catch (err: any) {
    if (stopped(agent)) return null
    const text = String(err?.statusMessage || err?.message || err).trim().slice(0, 200)
    return { agent, why: `${project.key}'s connect session (${agent}) is out and could not be told: ${text}` }
  }
}
