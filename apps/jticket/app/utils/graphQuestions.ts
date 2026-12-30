// The questions a graph's run asks before its first build starts (DOC-415,
// Decision 3; DOC-420, Decision 2): "before the run starts ask, while the run
// is happening dont ask". One session puts the open HITL tickets of the builds
// the run will still start to the operator, writes each answer on its ticket
// and makes that ticket AFK. Nothing is done for any build until it reports.
//
// Which tickets those are is questionTickets (graphRun.ts): the one function
// that says whether a session is due and that the session reads its list from.
// This file is the rest — the session's record on the run, what the tick does
// about it, and what its report must hold.
//
// Pure: no Nuxt, no I/O — tests/graphQuestions.test.ts.
import { AGENT_GONE_MS } from './autoLoop'
import { CONTRACT_LABEL, DECISIONS_LABEL, RELEASE_LABEL } from './contractMarks'
import { isReproduction } from './deploys'
import { ADVISORY_LABEL } from './reviewFindings'

/** What the session reported, by ticket key. */
export interface GraphQuestionsReport {
  at: string
  /** Answered in words: a comment on each, and each is AFK now. */
  answered: string[]
  /** Asked, and skipped by the operator: still HITL. */
  skipped: string[]
  /** Not asked, needing the operator's hands: still HITL. */
  handsOn: string[]
  summary: string
}

/** The session that asks, as herdr started it. */
export interface GraphQuestionsSession {
  agent: string
  paneId: string
  sessionId: string
}

/** The questions of a run that had some to ask when it started. */
export interface GraphRunQuestions {
  /** Its session, kept once it has reported or gone; null = not sent yet. */
  session: (GraphQuestionsSession & { since: string }) | null
  /** The session went without a report, or couldn't be sent: Retry sends another. */
  hold: { detail: string; at: string } | null
  /** Set = the questions are over and the first build may start. */
  report: GraphQuestionsReport | null
}

/** A ticket to ask about. */
export interface GraphQuestion {
  key: string
  title: string
  /** Its build's key. */
  project: string
}

/** The questions as the graph's page and the Running card read them. */
export interface GraphQuestionsNow {
  /** The tickets still to ask about — with no run on, those a start would ask about. */
  tickets: GraphQuestion[]
  /** Where they stand, in one line, while a run stands on them ('' = it doesn't). */
  text: string
  held: boolean
  /** The herdr agent that asks now, '' = none. */
  agent: string
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const keysOf = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((k): k is string => typeof k === 'string' && !!k.trim()).map((k) => k.trim()))] : [])

export const newGraphRunQuestions = (): GraphRunQuestions => ({ session: null, hold: null, report: null })

/** Off the disk — null for a run that asks nothing, and for one stored before runs asked: it has started. */
export function coerceGraphRunQuestions(raw: any): GraphRunQuestions | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw.session
  const h = raw.hold
  const r = raw.report
  return {
    session: s && typeof s === 'object' && str(s.agent) ? { agent: str(s.agent), paneId: str(s.paneId), sessionId: str(s.sessionId), since: str(s.since) } : null,
    hold: h && typeof h === 'object' ? { detail: str(h.detail), at: str(h.at) } : null,
    report: r && typeof r === 'object' ? { at: str(r.at), answered: keysOf(r.answered), skipped: keysOf(r.skipped), handsOn: keysOf(r.handsOn), summary: str(r.summary) } : null,
  }
}

/** The run still has its questions to ask, or an answer to wait for: no build is touched. */
export const questionsOpen = (q: GraphRunQuestions | null | undefined): q is GraphRunQuestions => !!q && !q.report

/**
 * May this open HITL ticket be put to the operator? Not a review's advisory
 * note, which the graph never waits for; not one paused by hand, parked on
 * purpose; not a reproduction, which no answer turns into an agent's work; not a
 * contract's decisions, settled on its Contract tab when the run gets there, nor its approval, given once the contract is written, nor a release check,
 * which holds a pull request and no build.
 */
export function mayAsk(ticket: { labels?: readonly string[] }): boolean {
  const labels = ticket.labels ?? []
  return ![ADVISORY_LABEL, 'paused', DECISIONS_LABEL, CONTRACT_LABEL, RELEASE_LABEL].some((l) => labels.includes(l)) && !isReproduction({ labels })
}

/** What the tick does about the questions. */
export type GraphQuestionsStep =
  /** Nothing to ask, or it has reported: the builds go on. */
  | 'none'
  /** Tickets to ask about, and no session yet. */
  | 'send'
  /** No session yet, and nothing left to ask: over. */
  | 'settle'
  /** Its session is out. */
  | 'wait'
  /** Its session is gone with no report. */
  | 'gone'
  /** Held until Retry. */
  | 'held'

/**
 * `due` = how many tickets questionTickets gives now; `agents` = the sessions
 * herdr lists, null when it can't be asked — one just sent may not be listed
 * yet, so it is not called gone in its first minute. One held as gone that
 * reports after all still counts.
 */
export function questionsStep(q: GraphRunQuestions | null | undefined, due: number, agents: { has: (name: string) => boolean } | null, now: number): GraphQuestionsStep {
  if (!questionsOpen(q)) return 'none'
  if (q.hold) return 'held'
  if (!q.session) return due ? 'send' : 'settle'
  return agents && !agents.has(q.session.agent) && now - Date.parse(q.session.since) >= AGENT_GONE_MS ? 'gone' : 'wait'
}

/** Where the questions stand, in one line — the strip, the Running card and the builds that wait for them ('' = they are over). */
export function questionsText(q: GraphRunQuestions | null | undefined): string {
  if (!questionsOpen(q)) return ''
  if (q.hold) return q.hold.detail
  return q.session
    ? 'asking before the start: a session puts the open HITL tickets to you in its pane, and the first build starts once it reports back'
    : 'asking before the start: a session is being sent to put the open HITL tickets to you'
}

/** A ticket as the report's check reads it. */
export interface ReportedTicket {
  key: string
  /** Still the human's to work (waitsOnHuman), and open. */
  hitl: boolean
  /** A comment was written on it since the session went out. */
  commented: boolean
}

/**
 * The session's report, or why it doesn't hold: it names every ticket it was
 * sent for that is still HITL, as skipped or hands-on, and an answered one
 * reads AFK and carries its answer as a comment — the first build starts on
 * this. `asked` = every ticket it may name; `due` = those still to be asked
 * about now.
 */
export function readQuestionsReport(
  raw: unknown,
  at: string,
  asked: readonly string[],
  due: readonly string[],
  ticket: (key: string) => ReportedTicket | null,
): { report: GraphQuestionsReport; problem: '' } | { report: null; problem: string } {
  const bad = (problem: string) => ({ report: null, problem })
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const known = ['answered', 'skipped', 'handsOn', 'summary']
  const stray = Object.keys(body).filter((k) => !known.includes(k))
  if (stray.length) return bad(`unknown field${stray.length === 1 ? '' : 's'} ${stray.join(', ')} — send {answered, skipped, handsOn, summary?}, each of the first three a list of ticket keys`)
  for (const k of ['answered', 'skipped', 'handsOn']) if (body[k] !== undefined && !Array.isArray(body[k])) return bad(`${k} is a list of ticket keys`)
  const answered = keysOf(body.answered)
  const skipped = keysOf(body.skipped)
  const handsOn = keysOf(body.handsOn)
  const named = [...answered, ...skipped, ...handsOn]
  const twice = named.filter((k, i) => named.indexOf(k) !== i)
  if (twice.length) return bad(`${twice.join(', ')} named twice — a ticket is answered, skipped or hands-on`)
  const unknown = named.filter((k) => !asked.includes(k) && !due.includes(k))
  if (unknown.length) return bad(`${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not among the tickets this run asks about`)
  const stillHitl = answered.filter((k) => ticket(k)?.hitl)
  if (stillHitl.length) return bad(`${stillHitl.join(', ')} still ${stillHitl.length === 1 ? 'reads' : 'read'} HITL — change an answered ticket to AFK, or name it under skipped or handsOn`)
  const silent = answered.filter((k) => !ticket(k)?.commented)
  if (silent.length) return bad(`${silent.join(', ')} ${silent.length === 1 ? 'has' : 'have'} no comment with the question and its answer — write it, then report again`)
  const left = due.filter((k) => !named.includes(k))
  if (left.length) return bad(`${left.join(', ')} ${left.length === 1 ? 'is' : 'are'} still HITL and not in the report — name each under skipped or handsOn`)
  return { report: { at, answered, skipped, handsOn, summary: str(body.summary).trim().slice(0, 500) }, problem: '' }
}
