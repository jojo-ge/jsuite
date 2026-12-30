// The session that asks a graph's questions before its run starts the first
// build, in herdr: one Opus 5.6 session on skill `jgraph-questions` (prompt kind
// `graph:questions`), in a tab of the codebase's own workspace named
// `G-4 · questions`. When it is due, what it reads and what its report must
// hold are graphRun.ts and app/utils/graphQuestions.ts; this file only
// dispatches it and closes its pane.
import type { Graph } from '../../app/utils/graphs'
import type { GraphQuestionsSession } from '../../app/utils/graphQuestions'
import { herdrJson, invalidateHerdrState } from './herdr'
import { dispatchCodebaseSession, graphQuestionsPrompt } from './herdrDispatch'
import { GRAPH_QUESTIONS_EFFORT, GRAPH_QUESTIONS_MODEL } from './models'
import { closeCodebaseTabs } from './monitorSessions'
import { findKnownRepo, type Store } from './store'

const questionsTab = (graph: Pick<Graph, 'key'>) => `${graph.key} · questions`

/** Send it. An earlier one's tab goes first, busy or not: the run knows no other session (it was called gone, or jTicket stopped while sending it). Throws when herdr can't start it. */
export async function sendGraphQuestions(store: Store, graph: Graph): Promise<GraphQuestionsSession> {
  await closeCodebaseTabs(new Set([questionsTab(graph)]), { evenIfBusy: true })
  const { agent, paneId, sessionId } = await dispatchCodebaseSession(findKnownRepo(store, graph.repo) ?? { path: graph.repo }, questionsTab(graph), graphQuestionsPrompt(store, graph), {
    agent: `graph-questions-${graph.key}`,
    role: 'graph-questions',
    model: GRAPH_QUESTIONS_MODEL,
    effort: GRAPH_QUESTIONS_EFFORT,
  })
  return { agent, paneId, sessionId }
}

/** Stop pressed while it asks: its pane goes, whatever it is doing. Best-effort, never throws. */
export async function closeQuestionsPane(paneId: string): Promise<void> {
  try {
    await herdrJson(['pane', 'close', paneId])
    invalidateHerdrState()
  } catch { /* already gone, or herdr down: the run is off either way */ }
}
