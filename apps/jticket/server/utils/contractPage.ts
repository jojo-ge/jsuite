// The contract writer, on the server: a contract build's page (its decisions
// and the operator's answers), the session that prepares it and reads their
// words, and what the last answer sets going. The rules are
// app/utils/contractPage.ts.
//
// The page is .data/jticket/contracts/<project id>.json; `project.contract` is
// its summary, written with it. Every write of either goes through savePage or
// updateSummary, in one synchronous read-change-write, like the store's own.
//
// One session per contract (prompt kind `contract:write`, skill `jcontract`):
// sent when a run reaches the contract — the build's own (advanceAutoLoop,
// autoLoop.ts) or a graph's (its `decide` step, graphRun.ts) — or by the
// tab's button. It stays until the last decision is settled, so the operator's
// words reach one that knows the contract; when it is gone another is sent,
// and reads from GET …/contract what there is to do.
import { createError } from 'h3'
import {
  actOnPage,
  allSettled,
  answersMarkdown,
  answerTexts,
  changedSince,
  changeTicket,
  contractFacts,
  contractPhase,
  contractStep,
  contractTick,
  decisionsDue,
  newContractPage,
  newSummary,
  onlyAsking,
  openAsks,
  openChanges,
  pickOf,
  readAnswer,
  readContractContent,
  sessionWork,
  summaryOf,
  withAnswers,
  YOU_STOPPED,
  type ContractAct,
  type ContractAsk,
  type ContractPageState,
  type ContractSummary,
  type ContractView,
} from '../../app/utils/contractPage'
import { CHANGE_LABEL, CONTRACT_LABEL, DECISIONS_LABEL } from '../../app/utils/contractMarks'
import { graphOfProject } from '../../app/utils/graphs'
import { downstreamBuilds } from '../../app/utils/graphRun'
import { isDraftTicket } from '../../app/utils/ticketDraft'
import { herdrAgents } from './autoLoop'
import { readContractPage, writeContractPage } from './contractFile'
import { contractPath } from './contractGate'
import { herdrJson, invalidateHerdrState, submitPrompt } from './herdr'
import { contractPrompt, dispatchProjectSession } from './herdrDispatch'
import { findByRef } from './ids'
import { CONTRACT_EFFORT, CONTRACT_MODEL } from './models'
import { mintTicket } from './reviewTickets'
import { newSessionId } from './sessions'
import { isFinishedStatus, loadStore, now, saveStore, stampCompletion, type Project, type Store, type Ticket } from './store'

const conflict = (statusMessage: string) => createError({ statusCode: 409, statusMessage })
const errText = (err: any): string => String(err?.statusMessage ?? err?.message ?? err).replace(/\s+/g, ' ').trim().slice(0, 300)

function projectOf(store: Store, ref: string | undefined): Project {
  const project = findByRef(store.projects, ref)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return project
}
const ticketsOf = (store: Store, project: Pick<Project, 'id'>): Ticket[] => store.tickets.filter((t) => t.projectId === project.id && !isDraftTicket(t))

/** The page and its summary, written together with whatever else changed in the store. */
function savePage(store: Store, project: Project, page: ContractPageState): void {
  writeContractPage(project.id, page)
  project.contract = summaryOf(project.contract ?? newSummary(), page)
  project.updatedAt = now()
  saveStore(store)
}

function updateSummary(projectId: string, change: (s: ContractSummary) => Partial<ContractSummary>): void {
  const store = loadStore()
  const project = store.projects.find((p) => p.id === projectId)
  if (!project) return
  const before = project.contract ?? newSummary()
  project.contract = { ...before, ...change(before), rev: before.rev + 1 }
  saveStore(store)
}

// ── Reading it (GET …/contract, GET …/contract/asks) ────────────────────────

export function contractView(ref: string | undefined): ContractView {
  const store = loadStore()
  const project = projectOf(store, ref)
  const mine = ticketsOf(store, project)
  const page = readContractPage(project.id)
  const facts = contractFacts(mine)
  const summary = project.contract ?? null
  const ticket = mine.find((t) => t.labels.includes(DECISIONS_LABEL) && !isFinishedStatus(t.status)) ?? mine.find((t) => t.labels.includes(DECISIONS_LABEL))
  const hit = graphOfProject(store.graphs, project.id)
  const member = (id: string | null | undefined) => store.projects.find((p) => p.id === id)
  return {
    project: { id: project.id, key: project.key, title: project.title, description: project.description },
    ticket: ticket ? { key: ticket.key, status: ticket.status } : null,
    page,
    summary,
    phase: contractPhase(summary, facts),
    facts,
    changes: openChanges(mine),
    work: sessionWork(summary ?? newSummary()),
    blocked: prepareBlocker(project, mine),
    tickets: mine.map((t) => ({ key: t.key, title: t.title, status: t.status })),
    branch: project.integrationBranch.trim(),
    graph: hit ? { key: hit.graph.key, title: hit.graph.title } : null,
    lanes: hit ? downstreamBuilds(hit.graph, hit.node.id).map((n) => ({ key: member(n.projectId)?.key ?? '', title: member(n.projectId)?.title ?? n.title })) : [],
    earlier: (hit?.graph.nodes ?? []).flatMap((n) => {
      const p = n.projectId && n.projectId !== project.id ? member(n.projectId) : undefined
      const other = p?.contract?.settledAt ? readContractPage(p.id) : null
      return p && other ? [{ key: p.key, title: p.title, answers: answersMarkdown(other) }] : []
    }),
  }
}

/** An ask as the session reads it: with the question, its answers, the one they took, and the question of each gap. */
type ContractAskView = Omit<ContractAsk, 'gaps'> & { question: string; story: string; picks: Array<{ id: string; name: string; say: string }>; pick: string; gaps: Array<{ id: string; question: string; value: string }> }

/** The operator's words that wait to be read. */
export function contractAsks(ref: string | undefined): { asks: ContractAskView[] } {
  const project = projectOf(loadStore(), ref)
  const page = readContractPage(project.id)
  return {
    asks: openAsks(page).map((a) => {
      const d = page!.decisions.find((x) => x.id === a.decision)!
      const pick = pickOf(page!, d.id)
      return {
        ...a,
        question: d.question,
        story: d.story,
        picks: d.picks.map(({ id, name, say }) => ({ id, name, say })),
        pick: pick?.id ?? '',
        gaps: Object.entries(a.gaps).map(([id, value]) => ({ id, question: pick?.gaps.find((g) => g.id === id)?.question ?? '', value })),
      }
    }),
  }
}

/** Why the page can't be prepared now ('' = it can). */
function prepareBlocker(project: Project, mine: readonly Ticket[]): string {
  if (project.share && project.share.side !== 'creator') return `${project.key} is shared with you — its creator decides its contract`
  if (!project.repo.trim()) return `${project.key} has no codebase to read`
  if (project.contract?.preparedAt) return 'the decisions are ready'
  if (!mine.some((t) => t.labels.includes(DECISIONS_LABEL) && !isFinishedStatus(t.status))) return `${project.key} has no open ticket labelled ${DECISIONS_LABEL}`
  if (!decisionsDue(mine)) return 'the ticket the decisions are settled on is still blocked'
  return ''
}

// ── What the session sends ──────────────────────────────────────────────────

const bodyOf = (raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw createError({ statusCode: 400, statusMessage: 'send a JSON object' })
  return raw as Record<string, unknown>
}
const answered = (s: ContractSummary): ContractSummary => ({ ...s, tries: 0, reminders: 0, problem: '' })

/**
 * PUT …/contract {session, why, decisions, clashes, base}: the page, prepared.
 * 400 with every problem in `data.problems` while it isn't whole; 409 from a
 * session that is not the one out, once the operator has begun on the page
 * (it is changed with a reading from then on), or once it is settled.
 */
export function putContractPage(ref: string | undefined, raw: unknown): { ok: true; decisions: number; url: string } {
  const body = bodyOf(raw)
  const store = loadStore()
  const project = projectOf(store, ref)
  const out = project.contract?.session
  if (!out || out.sessionId !== body.session) throw conflict(out ? `another session is preparing ${project.key}'s contract — stop here` : `no session is out on ${project.key}'s contract: it was cancelled — stop here`)
  const mine = ticketsOf(store, project)
  if (!decisionsDue(mine)) throw conflict(`${project.key} has no open decisions to prepare — stop here`)
  const before = readContractPage(project.id)
  if (before && project.contract?.preparedAt && (before.talk.length || before.decisions.some((d) => contractStep(before, d.id) !== 'answer'))) {
    throw conflict(`the operator has begun on this page: change it with POST /api/projects/${project.key}/contract/reading {change}, when they ask for something`)
  }
  const { content, problems } = readContractContent(body)
  const keys = new Set(mine.map((t) => t.key))
  for (const d of content.decisions) for (const t of d.tickets) if (!keys.has(t)) problems.push(`decisions.${d.id}.tickets: ${t} is no ticket of ${project.key}`)
  if (problems.length) throw createError({ statusCode: 400, statusMessage: `the page isn't whole: ${problems.slice(0, 5).join(' · ')}${problems.length > 5 ? ` · and ${problems.length - 5} more (data.problems)` : ''}`.slice(0, 900), data: { problems } })
  const page = newContractPage(content, now(), before)
  project.contract = answered(project.contract!)
  settleOr(store, project, page)
  return { ok: true, decisions: content.decisions.length, url: contractPath(project.key) }
}

/**
 * POST …/contract/reading {decision, ask, pick | own | gaps | unsure, clashes?,
 * reply?, source?, change?}: what the operator's words mean, the reply to
 * them, and what the page becomes for them (readAnswer).
 */
export function postContractReading(ref: string | undefined, raw: unknown): { ok: true; late: boolean } {
  const body = bodyOf(raw)
  const store = loadStore()
  const project = projectOf(store, ref)
  const page = readContractPage(project.id)
  if (!page) throw conflict(`${project.key}'s contract isn't prepared yet`)
  const read = readAnswer(page, body, new Set(ticketsOf(store, project).map((t) => t.key)))
  if (typeof read === 'string') throw createError({ statusCode: 400, statusMessage: read.slice(0, 900) })
  if (read.late) return { ok: true, late: true }
  project.contract = answered(project.contract ?? newSummary())
  settleOr(store, project, read.page)
  return { ok: true, late: false }
}

// ── What the operator does ──────────────────────────────────────────────────

/** POST …/contract/act {decision, do, …}: one act of the operator's (ContractAct). */
export function actOnContract(ref: string | undefined, raw: unknown): ContractView {
  const body = bodyOf(raw)
  const store = loadStore()
  const project = projectOf(store, ref)
  const page = readContractPage(project.id)
  if (!page || !project.contract?.preparedAt) throw conflict(`${project.key}'s contract isn't prepared yet`)
  if (project.doneAt) throw conflict(`${project.key} is marked done — reopen it to change its contract`)
  const next = actOnPage(page, String(body.decision ?? ''), body as unknown as ContractAct, now())
  if (typeof next === 'string') throw createError({ statusCode: 400, statusMessage: next })
  settleOr(store, project, next)
  const waited = new Set(openAsks(page).map((a) => a.decision + a.ask))
  if (openAsks(next).some((a) => !waited.has(a.decision + a.ask))) void workOn(project.id)
  return contractView(project.id)
}

/** After a write: every decision settled hands the answers over; one open again after that opens the ticket again. */
function settleOr(store: Store, project: Project, page: ContractPageState): void {
  // A question about a contract that is settled holds nothing up.
  if (onlyAsking(page)) return savePage(store, project, page)
  const at = now()
  const ticket = ticketsOf(store, project).find((t) => t.labels.includes(DECISIONS_LABEL))
  if (allSettled(page)) return handOver(store, project, page, at)
  if (page.settledAt && ticket) {
    setStatus(ticket, 'todo', at)
    page = { ...page, settledAt: '' }
  }
  savePage(store, project, page)
}

function setStatus(ticket: Ticket, status: Ticket['status'], at: string): void {
  ticket.completedAt = stampCompletion(ticket, status, at)
  ticket.status = status
  ticket.updatedAt = at
}

/**
 * Every decision settled: the answers become the decisions ticket's
 * resolution, go into the description of each of the build's open agent
 * tickets, and the ticket is done — which is what lets the run go on. When
 * agents had begun on the code and an answer is another than it was, one
 * ticket is filed that changes the code, and the approval waits behind it.
 */
function handOver(store: Store, project: Project, page: ContractPageState, at: string): void {
  const mine = ticketsOf(store, project)
  const ticket = mine.find((t) => t.labels.includes(DECISIONS_LABEL))
  const changed = changedSince(page)
  const begun = contractFacts(mine).started
  if (ticket) {
    ticket.resolution = answersMarkdown(page) || 'The plan left nothing open: there was nothing to decide.'
    if (!isFinishedStatus(ticket.status)) setStatus(ticket, 'done', at)
  }
  for (const t of mine) {
    if (t.status !== 'todo' || t.labels.includes('hitl') || t.labels.includes(CHANGE_LABEL)) continue
    t.description = withAnswers(t.description, page, t.key, ticket?.key ?? project.key)
    t.updatedAt = at
  }
  if (begun && changed.length) {
    const change = mintTicket(store, project, { ...changeTicket(page, changed), type: 'task', labels: ['afk', CHANGE_LABEL] }, at)
    for (const a of mine.filter((t) => t.labels.includes(CONTRACT_LABEL))) {
      a.blockedBy = [...a.blockedBy, change.id]
      if (isFinishedStatus(a.status)) setStatus(a, 'todo', at)
      a.updatedAt = at
    }
  }
  savePage(store, project, { ...page, settledAt: at, handedOver: answerTexts(page) })
  void endSession(project.id)
}

// ── The session ─────────────────────────────────────────────────────────────

/** POST …/contract/prepare — the tab's button: send the agent now, or again after a problem. */
export async function prepareContract(ref: string | undefined): Promise<ContractView> {
  const store = loadStore()
  const project = projectOf(store, ref)
  const blocked = prepareBlocker(project, ticketsOf(store, project))
  const s = project.contract ?? newSummary()
  if (blocked && sessionWork(s) !== 'read') throw conflict(blocked)
  if (s.session && !s.problem) throw conflict(`an agent is already on ${project.key}'s contract (${s.session.agent})`)
  await endSession(project.id)
  updateSummary(project.id, () => ({ tries: 0, reminders: 0, problem: '' }))
  await workOn(project.id)
  return contractView(project.id)
}

/** DELETE …/contract — stop its session. What is prepared and answered stays; no other is sent until the button is pressed. */
export async function cancelContract(ref: string | undefined): Promise<ContractView> {
  const project = projectOf(loadStore(), ref)
  if (!project.contract?.session) throw conflict(`no agent is on ${project.key}'s contract`)
  const work = sessionWork(project.contract)
  await endSession(project.id)
  if (work) updateSummary(project.id, () => ({ problem: YOU_STOPPED }))
  return contractView(project.id)
}

/** Take the session off the page and close its pane, best-effort. */
async function endSession(projectId: string): Promise<void> {
  const session = loadStore().projects.find((p) => p.id === projectId)?.contract?.session
  if (!session) return
  updateSummary(projectId, () => ({ session: null }))
  if (!session.paneId) return
  try {
    await herdrJson(['pane', 'close', session.paneId])
    invalidateHerdrState()
  } catch { /* closed by hand already */ }
}

/** Contracts a session is being told or sent for right now. */
const busy = new Set<string>()

/**
 * Get a contract's open work done: tell the session that is out, or send one.
 * A failure to send is the operator's to know: it becomes the page's problem.
 */
async function workOn(projectId: string): Promise<void> {
  if (busy.has(projectId)) return
  busy.add(projectId)
  try {
    const store = loadStore()
    const project = store.projects.find((p) => p.id === projectId)
    const s = project && (project.contract ?? newSummary())
    const work = s && sessionWork(s)
    if (!project || !work) return
    if (s.session) {
      const agents = await herdrAgents()
      // One just started isn't listed yet; it reads what there is to do itself.
      if (!agents || (!agents.has(s.session.agent) && Date.now() - Date.parse(s.session.startedAt) < 60_000)) return
      if (agents.has(s.session.agent)) {
        // One that can't be told (it stopped on a question of its own) is reminded by the tick, then given up on.
        await submitPrompt(s.session.agent, contractNudge(project.key, work)).catch((err) => console.error(`[jticket] ${s.session!.agent} could not be told:`, errText(err)))
        return updateSummary(projectId, () => ({ toldAt: now() }))
      }
    }
    await send(projectId)
  } finally {
    busy.delete(projectId)
  }
}

async function send(projectId: string): Promise<void> {
  await endSession(projectId)
  const store = loadStore()
  const project = store.projects.find((p) => p.id === projectId)
  if (!project) return
  // Minted first: the prompt tells the session its id, and the page comes back under it.
  const sessionId = newSessionId()
  try {
    const { agent, paneId } = await dispatchProjectSession(project, 'contract', contractPrompt(store, project, sessionId), {
      model: CONTRACT_MODEL,
      effort: CONTRACT_EFFORT,
      session: { role: 'contract' },
      sessionId,
    })
    const at = now()
    updateSummary(projectId, (s) => ({ session: { agent, paneId, sessionId, startedAt: at }, tries: s.tries + 1, toldAt: at, reminders: 0, problem: '' }))
  } catch (err) {
    console.error(`[jticket] could not send an agent to ${project.key}'s contract:`, errText(err))
    updateSummary(projectId, () => ({ problem: `The agent couldn't be started: ${errText(err)}` }))
  }
}

/** What a live session is typed when there is something for it: one line, no command. */
export function contractNudge(projectKey: string, work: 'prepare' | 'read'): string {
  const api = `http://localhost:43000/api/projects/${projectKey}/contract`
  return work === 'read'
    ? `The operator typed something on the Contract tab and is waiting. GET ${api}/asks now and answer each with POST ${api}/reading, as the jcontract skill's step "Read their words" says.`
    : `${projectKey}'s contract page isn't in yet. Finish it and PUT it to ${api}; what stopped you is not the operator's to answer in this pane.`
}

/**
 * One tick for one contract: send, remind or give up on its session.
 * `wanted` = a run stands before its decisions. Never throws.
 */
export async function advanceContract(projectId: string, wanted: boolean): Promise<void> {
  try {
    const project = loadStore().projects.find((p) => p.id === projectId)
    const s = project && (project.contract ?? newSummary())
    if (!project || !s || busy.has(projectId) || !sessionWork(s) || s.problem) return
    const agents = s.session ? await herdrAgents() : null
    const status = s.session && agents ? agents.get(s.session.agent) : undefined
    const seen = !agents ? null : status === undefined ? 'gone' : status === 'working' ? 'busy' : 'stopped'
    const step = contractTick(s, { wanted, seen, now: Date.now() })
    if (step === 'send') {
      if (wanted && !project.repo.trim()) return updateSummary(projectId, () => ({ problem: `${project.key} has no codebase to read.` }))
      busy.add(projectId)
      await send(projectId).finally(() => busy.delete(projectId))
    } else if (step === 'remind') {
      updateSummary(projectId, (x) => ({ reminders: x.reminders + 1 }))
      await workOn(projectId)
    } else if (step === 'give-up') {
      updateSummary(projectId, () => ({
        problem: s.preparedAt ? 'The agent stopped before it had read what you typed.' : 'The agent stopped before the decisions were ready.',
      }))
    }
  } catch (err) {
    console.error(`[jticket] contract tick failed for ${projectId}:`, err)
  }
}

/** The contracts with a session out or words waiting, whether or not a run stands before them: the tick's list. */
export const contractsToAdvance = (store: Pick<Store, 'projects'>): string[] =>
  store.projects.filter((p) => p.contract && (p.contract.session || p.contract.asking) && !p.contract.problem && sessionWork(p.contract)).map((p) => p.id)
