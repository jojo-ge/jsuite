// The contract writer: a contract build's open decisions, prepared by an agent
// and settled by the operator on the build's Contract tab, before anything of
// the contract is written as code.
//
//   1. A run reaches a contract (its ticket labelled `contract:decisions`, HITL)
//      and one session on skill `jcontract` prepares the page: why the contract
//      is needed, and each decision with its example, answers and endings.
//   2. The operator walks through it. A prepared answer responds at once. What
//      they type is read by that session (ContractAsk): an answer, a question
//      it replies to, or an objection it changes the page for (readAnswer).
//      It never settles, unsettles or removes a decision: it proposes.
//   3. The last answer closes the ticket: the answers go onto the contract's
//      tickets and the run goes on. Then the contract is written and approved.
//
// A run of the build starts nothing before that (decisionsDue).
//
// The page is a file of its own (server/utils/contractPage.ts). The project
// carries only its summary (ContractSummary): agents read projects, and a page
// is long.
//
// Pure: no Nuxt, no I/O — tests/contractPage.test.ts.
import { CHANGE_LABEL, CONTRACT_LABEL, DECISIONS_LABEL } from './contractMarks'

// ── The page, as the session writes it ──────────────────────────────────────

/** A fact and where it stands: a DOC, ADR or TICK key, or a file. */
export interface ContractFact {
  text: string
  source: string
}

export interface ContractExample {
  who: string
  story: string
  today: string
  after: string
}

/** Why the contract is needed, in real terms: the tab's first page. */
export interface ContractWhy {
  title: string
  lead: string
  problem: Array<ContractFact & { head: string }>
  /** One sentence worth remembering; '' = none. */
  pull: string
  examples: ContractExample[]
  /** Which builds share it, and what goes wrong when nobody agrees first. */
  shared: string
  risks: Array<ContractFact & { head: string }>
  /** What this contract does not settle. */
  not: string
}

/** The one thing beside a question while it is open — picked for this decision, or left out. */
export type ContractBlock =
  | { kind: 'steps' | 'clocks' | 'differs'; columns: string[]; rows: string[][]; hot: number | null }
  | { kind: 'rule'; text: string; source: string; so: string }
  | { kind: 'stakes'; worst: string; later: string }

export const CONTRACT_BLOCKS: Record<ContractBlock['kind'], { name: string; use: string }> = {
  steps: { name: 'Step by step', use: 'two devices, or a phone and the server, each know something different' },
  clocks: { name: 'Two clocks', use: 'the answer depends on what time it is in two places' },
  differs: { name: 'Same and different', use: 'the question is whether two things should share their rules' },
  rule: { name: 'You already decided', use: 'an earlier decision limits this one, or says the opposite' },
  stakes: { name: 'If we get it wrong', use: 'the answer is hard to change later' },
}

/** Something the answer leaves open. The big ones are asked, one at a time; the small ones are filled in and listed. */
export interface ContractGap {
  id: string
  question: string
  /** The session's own choice. */
  value: string
  big: boolean
  alternatives: string[]
  why: string
}

export interface ContractPick {
  id: string
  name: string
  /** What it means, in a sentence the operator can agree to. */
  say: string
  /** How the example ends for the person in it. */
  ending: string
  /** What it costs; '' = nothing worth stopping for. */
  catch: string
  /** An earlier decision of the operator's that this answer goes against. */
  conflict: ContractFact | null
  recommended: boolean
  /** The lines of the contract this answer writes. */
  code: Array<{ file: string; text: string }>
  gaps: ContractGap[]
}

export interface ContractDecision {
  id: string
  group: string
  title: string
  context: string
  question: string
  /** Who the example is about, and the example. */
  who: string
  story: string
  known: ContractFact[]
  picks: ContractPick[]
  block: ContractBlock | null
  /** The tickets that wait for this answer, by key. */
  tickets: string[]
}

/** Two answers that can't both stand. `open` = the decision asked again. */
export interface ContractClash {
  id: string
  when: Record<string, string>
  open: string
  text: string
}

export interface ContractContent {
  why: ContractWhy
  decisions: ContractDecision[]
  clashes: ContractClash[]
  /** What the contract holds whatever is answered. */
  base: Array<{ file: string; text: string }>
}

// ── The operator's side of it ───────────────────────────────────────────────

export interface ContractAnswer {
  /** Their own words; '' when they picked. */
  text: string
  pick: string
  /** They let the agent choose. */
  byAgent: boolean
  /** The pick is what they meant, its catch included. */
  accepted: boolean
  settled: boolean
  /** Their words, with the session now; null = not waiting. */
  ask: ContractWords | null
  /** What the session said when their words fit no answer. */
  unsure: string
  /** Why the session would leave this question out, for them to say yes or no to; '' = it stays. */
  leave: string
  /** They said that this question is to be asked: it kept its place, or came back. */
  keep: boolean
  gaps: Record<string, ContractGapAnswer>
  note: string
}

/** Words that wait to be read. */
export interface ContractWords {
  /** When they were sent. Names them, so a late reading of older words is dropped. */
  id: string
  text: string
  /** `answer` = to the question; `aside` = beside an answer that stands meanwhile; `gap` = what goes in its gaps. */
  about: 'answer' | 'aside' | 'gap'
  /** With `gap`: their value for each. */
  gaps: Record<string, string>
  /** With `gap`: they pressed Settle, so it is settled once the values hold. */
  settle: boolean
}

export interface ContractGapAnswer {
  value: string
  ok: boolean
  /** Their own words, when the session read them as something else, or found a catch: `value` waits for their yes. */
  said?: string
  catch?: string
}

/** Something they said about a decision, and what the session replied. */
export interface ContractTalk {
  id: string
  decision: string
  you: string
  reply: string
  /** Where the reply stands: a DOC, ADR or TICK key, or a file; '' = nowhere. */
  source: string
  /** The decisions it added or rewrote for it. */
  changed: string[]
}

/** A decision the operator took off the page, whole, so that it can come back. */
export interface ContractLeftOut {
  decision: ContractDecision
  why: string
  at: number
}

export interface ContractPageState extends ContractContent {
  preparedAt: string
  answers: Record<string, ContractAnswer>
  /** Oldest first. */
  talk: ContractTalk[]
  leftOut: ContractLeftOut[]
  /** The clashes they accepted, by id. */
  clashesKept: string[]
  /** Every decision settled, and the answers handed to the contract's tickets; '' = not now. */
  settledAt: string
  /** Each answer as it was handed over, to tell what a later change changed. */
  handedOver: Record<string, string>
}

/** The session out on a page. */
export interface ContractSession {
  agent: string
  paneId: string
  sessionId: string
  startedAt: string
}

/** What the project carries of its page: enough for a list, a run and a page to know whose turn it is. */
export interface ContractSummary {
  /** Moves with every write, so an open tab knows to read again. */
  rev: number
  session: ContractSession | null
  /** Sessions sent out in a row that ended with their work undone. */
  tries: number
  /** When its session was last told of something to do, or reminded. */
  toldAt: string
  reminders: number
  /** Why no agent is at work though one is needed; '' = nothing is wrong. */
  problem: string
  preparedAt: string
  settled: number
  total: number
  /** Decisions whose words wait to be read. */
  asking: number
  settledAt: string
}

export const newSummary = (): ContractSummary => ({ rev: 0, session: null, tries: 0, toldAt: '', reminders: 0, problem: '', preparedAt: '', settled: 0, total: 0, asking: 0, settledAt: '' })

export const newAnswer = (): ContractAnswer => ({ text: '', pick: '', byAgent: false, accepted: false, settled: false, ask: null, unsure: '', leave: '', keep: false, gaps: {}, note: '' })

// ── Reading what a session sends ────────────────────────────────────────────

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const list = (v: unknown): any[] => (Array.isArray(v) ? v : [])
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {})
const ID = /^[a-z][a-z0-9-]*$/

type Say = (where: string, what: string) => void

function facts(v: unknown): ContractFact[] {
  return list(v).map((x) => ({ text: str(obj(x).text), source: str(obj(x).source) })).filter((x) => x.text)
}
const headed = (v: unknown) => list(v).map((x) => ({ head: str(obj(x).head), text: str(obj(x).text), source: str(obj(x).source) })).filter((x) => x.head && x.text)
const snippets = (v: unknown) => list(v).map((x) => ({ file: str(obj(x).file), text: typeof obj(x).text === 'string' ? obj(x).text.replace(/\s+$/, '') : '' })).filter((x) => x.file && x.text)

function cleanWhy(raw: unknown, say: Say): ContractWhy {
  const r = obj(raw)
  const why: ContractWhy = {
    title: str(r.title),
    lead: str(r.lead),
    problem: headed(r.problem),
    pull: str(r.pull),
    examples: list(r.examples).map((x) => ({ who: str(obj(x).who), story: str(obj(x).story), today: str(obj(x).today), after: str(obj(x).after) })),
    shared: str(r.shared),
    risks: headed(r.risks),
    not: str(r.not),
  }
  if (!why.title || !why.lead) say('why', 'needs a title and a lead')
  if (!why.problem.length) say('why.problem', 'needs at least one {head, text, source}')
  if (!why.shared) say('why.shared', 'says which builds share this contract, and why they agree on it first')
  if (!why.examples.length) say('why.examples', 'needs a real person: {who, story, today, after}')
  why.examples.forEach((x, i) => {
    if (!x.who || !x.story || !x.today || !x.after) say(`why.examples[${i}]`, 'needs who, story, today and after')
  })
  return why
}

function cleanBlock(raw: unknown, where: string, say: Say): ContractBlock | null {
  if (raw == null) return null
  const r = obj(raw)
  const kind = str(r.kind) as ContractBlock['kind']
  if (kind === 'rule') {
    const b = { kind, text: str(r.text), source: str(r.source), so: str(r.so) }
    if (!b.text || !b.source) say(where, 'a rule needs text and source')
    return b
  }
  if (kind === 'stakes') {
    const b = { kind, worst: str(r.worst), later: str(r.later) }
    if (!b.worst || !b.later) say(where, 'stakes needs worst and later')
    return b
  }
  if (kind === 'steps' || kind === 'clocks' || kind === 'differs') {
    const columns = list(r.columns).map(str)
    const rows = list(r.rows).map((x) => list(x).map(str))
    if (!columns.length || !rows.length) say(where, `${kind} needs columns and rows`)
    if (rows.some((x) => x.length !== columns.length + 1)) say(where, `each row is its label and one cell for each of the ${columns.length} columns`)
    return { kind, columns, rows, hot: Number.isInteger(r.hot) && rows[r.hot] ? r.hot : null }
  }
  say(where, `kind is one of ${Object.keys(CONTRACT_BLOCKS).join(', ')}, or leave the block out`)
  return null
}

function cleanPick(raw: unknown, where: string, say: Say): ContractPick {
  const r = obj(raw)
  const conflict = r.conflict == null ? null : { text: str(obj(r.conflict).text), source: str(obj(r.conflict).source) }
  const pick: ContractPick = {
    id: str(r.id),
    name: str(r.name),
    say: str(r.say),
    ending: str(r.ending),
    catch: str(r.catch),
    conflict,
    recommended: r.recommended === true,
    code: snippets(r.code),
    gaps: list(r.gaps).map((g) => ({ id: str(obj(g).id), question: str(obj(g).question), value: str(obj(g).value), big: obj(g).big === true, alternatives: list(obj(g).alternatives).map(str).filter(Boolean), why: str(obj(g).why) })),
  }
  if (!ID.test(pick.id)) say(where, 'needs an id: lower-case letters, digits and hyphens')
  if (!pick.name || !pick.say) say(where, 'needs a name and say')
  if (!pick.ending) say(where, 'needs an ending: how the example ends for the person in it')
  if (conflict && (!conflict.text || !conflict.source)) say(`${where}.conflict`, 'needs text and source')
  const gapIds = new Set<string>()
  for (const g of pick.gaps) {
    if (!ID.test(g.id) || gapIds.has(g.id)) say(`${where}.gaps`, `needs an id of its own for each gap (${g.id || 'one has none'})`)
    gapIds.add(g.id)
    if (!g.question || !g.value) say(`${where}.gaps.${g.id}`, 'needs a question, and your own choice as value')
    if (g.big && !g.alternatives.length) say(`${where}.gaps.${g.id}`, 'a big gap needs at least one alternative')
  }
  return pick
}

function cleanDecisions(raw: unknown, place: string, say: Say): ContractDecision[] {
  const decisions = list(raw).map((x, i): ContractDecision => {
    const d = obj(x)
    const id = str(d.id)
    const where = `${place}.${id || i}`
    const out: ContractDecision = {
      id,
      group: str(d.group) || 'Decisions',
      title: str(d.title),
      context: str(d.context),
      question: str(d.question),
      who: str(d.who),
      story: str(d.story),
      known: facts(d.known),
      picks: list(d.picks).map((p, n) => cleanPick(p, `${where}.picks.${str(obj(p).id) || n}`, say)),
      block: cleanBlock(d.block, `${where}.block`, say),
      tickets: list(d.tickets).map(str).filter(Boolean),
    }
    if (!ID.test(id)) say(where, 'needs an id: lower-case letters, digits and hyphens')
    if (!out.title || !out.context || !out.question) say(where, 'needs a title, a context and a question')
    if (!out.who || !out.story) say(where, 'needs an example: who it is about, and the story')
    if (out.picks.length < 2) say(where, 'needs at least two answers — with one there is nothing to decide')
    if (new Set(out.picks.map((p) => p.id)).size !== out.picks.length) say(where, 'two answers share an id')
    if (out.picks.filter((p) => p.recommended).length !== 1) say(where, 'recommends exactly one answer')
    return out
  })
  if (new Set(decisions.map((d) => d.id)).size !== decisions.length) say(place, 'two decisions share an id')
  return decisions
}

/** What a session sent as the page, cleaned — and everything wrong with it, by place. Nothing is kept while a problem stands. */
export function readContractContent(raw: unknown): { content: ContractContent; problems: string[] } {
  const problems: string[] = []
  const say: Say = (where, what) => problems.push(`${where}: ${what}`)
  const r = obj(raw)
  const why = cleanWhy(r.why, say)
  if (!Array.isArray(r.decisions)) say('decisions', 'is a list ([] when the plan leaves nothing open)')
  const decisions = cleanDecisions(r.decisions, 'decisions', say)
  const byId = new Map(decisions.map((d) => [d.id, d]))
  return { content: { why, decisions, clashes: cleanClashes(r.clashes, byId, say), base: snippets(r.base) }, problems }
}

function cleanClashes(raw: unknown, byId: ReadonlyMap<string, ContractDecision>, say: Say): ContractClash[] {
  return list(raw).map((x, i) => {
    const c = obj(x)
    const when = Object.fromEntries(Object.entries(obj(c.when)).map(([k, v]) => [k, str(v)]))
    const where = `clashes[${i}]`
    if (Object.keys(when).length < 2) say(where, 'when names an answer of at least two decisions')
    for (const [d, p] of Object.entries(when)) if (!byId.get(d)?.picks.some((q) => q.id === p)) say(where, `${d}: ${p} is no answer on this page`)
    const open = str(c.open)
    if (!(open in when)) say(where, 'open is one of the decisions in when')
    const text = str(c.text)
    if (!text) say(where, 'needs a text: why the two do not fit')
    return { id: Object.entries(when).sort(([a], [b]) => a.localeCompare(b)).map((e) => e.join('=')).join('+'), when, open, text }
  })
}

/** The answer a decision keeps when it is written again: all of it while the question and the answer they took stand as they were. */
function kept(old: ContractAnswer | undefined, was: ContractDecision | undefined, d: ContractDecision): ContractAnswer {
  if (!old) return newAnswer()
  const pick = d.picks.find((p) => p.id === old.pick)
  const wasPick = was?.picks.find((p) => p.id === old.pick)
  const same = pick && wasPick && was!.question === d.question && pick.say === wasPick.say && pick.gaps.map((g) => g.id).join() === wasPick.gaps.map((g) => g.id).join()
  return same ? { ...old, ask: null, leave: '' } : { ...newAnswer(), note: old.note, keep: old.keep }
}

/** A page just prepared: nothing answered. Answers to a question that stayed as it was are kept. */
export function newContractPage(content: ContractContent, at: string, before: ContractPageState | null = null): ContractPageState {
  const answers = Object.fromEntries(content.decisions.map((d) => [d.id, kept(before?.answers[d.id], before?.decisions.find((x) => x.id === d.id), d)]))
  return { ...content, preparedAt: at, answers, talk: before?.talk ?? [], leftOut: before?.leftOut ?? [], clashesKept: [], settledAt: '', handedOver: before?.handedOver ?? {} }
}

// ── What is next ────────────────────────────────────────────────────────────

export type ContractStep = 'answer' | 'reading' | 'leave' | 'closest' | 'check' | 'clash' | 'gap' | 'ready' | 'settled'

const decisionOf = (page: ContractContent, id: string) => page.decisions.find((d) => d.id === id)
export const answerOf = (page: Pick<ContractPageState, 'answers'>, id: string): ContractAnswer => page.answers[id] ?? newAnswer()
export const pickOf = (page: ContractPageState, id: string): ContractPick | null => decisionOf(page, id)?.picks.find((p) => p.id === answerOf(page, id).pick) ?? null

/** The clashes that stand between the answers as they are, and were not accepted. */
export function openClashes(page: ContractPageState): ContractClash[] {
  return page.clashes.filter((c) => !page.clashesKept.includes(c.id) && Object.entries(c.when).every(([d, p]) => answerOf(page, d).pick === p))
}
export const clashOn = (page: ContractPageState, id: string): ContractClash | null => openClashes(page).find((c) => c.open === id) ?? null

/** The big gaps, asked one at a time. */
export const bigGaps = (page: ContractPageState, id: string): ContractGap[] => pickOf(page, id)?.gaps.filter((g) => g.big) ?? []
export const smallGaps = (page: ContractPageState, id: string): ContractGap[] => pickOf(page, id)?.gaps.filter((g) => !g.big) ?? []
/** The gap to fill now: a big one, or any whose words came back with something to agree to. */
export const openGap = (page: ContractPageState, id: string): ContractGap | null => pickOf(page, id)?.gaps.find((g) => { const x = answerOf(page, id).gaps[g.id]; return !x?.ok && (g.big || !!x?.said) }) ?? null

/** The one thing a decision asks for now. The only place that decides it. */
export const contractStep = (page: ContractPageState, id: string): ContractStep => (answerOf(page, id).ask ? 'reading' : stepBeside(page, id))

/** …and what it asks for apart from words that wait to be read. */
export function stepBeside(page: ContractPageState, id: string): ContractStep {
  const a = answerOf(page, id)
  if (a.leave) return 'leave'
  if (!a.pick) return a.unsure ? 'closest' : 'answer'
  if (!a.accepted) return 'check'
  if (clashOn(page, id)) return 'clash'
  if (a.settled) return 'settled'
  return openGap(page, id) ? 'gap' : 'ready'
}

export const isDecided = (page: ContractPageState, id: string): boolean => contractStep(page, id) === 'settled'
export type DecisionMark = 'open' | 'started' | 'clash' | 'settled'
export function decisionMark(page: ContractPageState, id: string): DecisionMark {
  const step = contractStep(page, id)
  return step === 'settled' ? 'settled' : step === 'clash' ? 'clash' : step === 'answer' ? 'open' : 'started'
}

/** The next decision to work on after `id`, round to the start; null when every one is settled. */
export function nextDecision(page: ContractPageState, id = ''): string | null {
  const ids = page.decisions.map((d) => d.id)
  const from = ids.indexOf(id) + 1
  return [...ids.slice(from), ...ids.slice(0, from)].find((x) => !isDecided(page, x)) ?? null
}
export const allSettled = (page: ContractPageState): boolean => page.decisions.every((d) => isDecided(page, d.id))
/** Something they said beside a contract that is settled: until a reply changes it, it stays settled. */
export const onlyAsking = (page: ContractPageState): boolean => !!page.settledAt && openAsks(page).length > 0 && page.decisions.every((d) => stepBeside(page, d.id) === 'settled')

/** What was said about a decision, and what was said elsewhere that changed it. Newest last. */
export const talkOn = (page: ContractPageState, id: string): ContractTalk[] => page.talk.filter((t) => t.decision === id || t.changed.includes(id))

/** The earlier decisions that some answer here goes against, once each: shown before the question is answered. */
export function conflictsOf(d: ContractDecision): ContractFact[] {
  const seen = new Set<string>()
  return d.picks.flatMap((p) => (p.conflict && !seen.has(p.conflict.text) && seen.add(p.conflict.text) ? [p.conflict] : []))
}

/** What the one panel beside a decision shows at this step. */
export type ContractPanel = 'block' | 'endings' | 'code'
export const panelFor = (step: ContractStep): ContractPanel => (step === 'answer' || step === 'reading' ? 'block' : step === 'gap' || step === 'ready' || step === 'settled' ? 'code' : 'endings')

// ── What the operator does ──────────────────────────────────────────────────

export type ContractAct =
  | { do: 'say'; text: string }
  /** A question or an objection, beside the answer as it stands. */
  | { do: 'ask'; text: string }
  /** Take that back. */
  | { do: 'unsay' }
  /** Yes or no to leaving the question out. */
  | { do: 'leave' }
  | { do: 'stay' }
  | { do: 'bringBack' }
  | { do: 'pick'; pick: string }
  | { do: 'choose' }
  | { do: 'accept' }
  | { do: 'gap'; gap: string; value: string }
  | { do: 'acceptGap'; gap: string }
  | { do: 'reopenGap'; gap: string }
  | { do: 'edit' }
  | { do: 'settle'; small?: Record<string, string> }
  | { do: 'keepClash'; clash: string }
  | { do: 'note'; text: string }

const TEXT_MAX = 2000

const words = (id: string, text: string, about: ContractWords['about'], gaps: Record<string, string> = {}): ContractWords => ({ id, text, about, gaps, settle: false })
/** One of the values the session offered for a gap: nothing to read. */
const isReady = (g: ContractGap, value: string): boolean => value === g.value || g.alternatives.includes(value)

/** Take an answer: its gaps filled with the session's own choices, none confirmed, and any clash it is part of open again. */
function take(page: ContractPageState, id: string, pick: ContractPick, more: Partial<ContractAnswer>): ContractPageState {
  const a = answerOf(page, id)
  return {
    ...page,
    clashesKept: page.clashesKept.filter((c) => !page.clashes.some((x) => x.id === c && id in x.when)),
    answers: { ...page.answers, [id]: { ...a, pick: pick.id, accepted: false, settled: false, ask: null, unsure: '', leave: '', byAgent: false, gaps: Object.fromEntries(pick.gaps.map((g) => [g.id, { value: g.value, ok: false }])), ...more } },
  }
}

/** One act of the operator's on one decision. A string is why it can't be done. */
export function actOnPage(page: ContractPageState, id: string, act: ContractAct, at: string): ContractPageState | string {
  const d = decisionOf(page, id)
  if (act.do === 'bringBack') {
    const out = page.leftOut.find((x) => x.decision.id === id)
    if (!out || d) return `${id || '(none named)'} was not left out`
    return { ...page, leftOut: page.leftOut.filter((x) => x !== out), decisions: page.decisions.toSpliced(out.at, 0, out.decision), answers: { ...page.answers, [id]: { ...newAnswer(), keep: true } } }
  }
  if (!d) return `there is no decision ${id || '(none named)'} on this page`
  const a = answerOf(page, id)
  const put = (more: Partial<ContractAnswer>): ContractPageState => ({ ...page, answers: { ...page.answers, [id]: { ...a, ...more } } })
  const pick = pickOf(page, id)
  switch (act.do) {
    case 'say': {
      const text = str(act.text).slice(0, TEXT_MAX)
      if (!text) return 'say what you want to happen'
      return put({ text, pick: '', accepted: false, settled: false, byAgent: false, unsure: '', leave: '', gaps: {}, ask: words(at, text, 'answer') })
    }
    case 'ask': {
      const text = str(act.text).slice(0, TEXT_MAX)
      if (!text) return 'say what you want to know, or what is wrong'
      return put({ ask: words(at, text, 'aside') })
    }
    case 'unsay':
      return put({ ask: null })
    case 'stay':
      return put({ leave: '', keep: true })
    case 'leave':
      if (!a.leave) return 'nobody proposed to leave this question out'
      return {
        ...page,
        decisions: page.decisions.filter((x) => x.id !== id),
        clashes: page.clashes.filter((c) => !(id in c.when)),
        answers: Object.fromEntries(Object.entries(page.answers).filter(([k]) => k !== id)),
        leftOut: [...page.leftOut, { decision: d, why: a.leave, at: page.decisions.indexOf(d) }],
      }
    case 'pick': {
      const p = d.picks.find((x) => x.id === act.pick)
      if (!p) return `${act.pick || '(none)'} is no answer to ${id}`
      // They read its ending as they picked it. A catch, or an earlier decision against it, still has to be seen.
      return take(page, id, p, { accepted: !p.catch && !p.conflict })
    }
    case 'choose':
      return take(page, id, d.picks.find((p) => p.recommended)!, { text: '', byAgent: true })
    case 'accept':
      return pick ? put({ accepted: true }) : 'there is no answer to accept yet'
    case 'gap': {
      const value = str(act.value).slice(0, TEXT_MAX)
      const g = pick?.gaps.find((x) => x.id === act.gap)
      if (!g) return `${act.gap || '(none)'} is no gap of this answer`
      if (!value) return 'the gap needs an answer'
      if (isReady(g, value)) return put({ gaps: { ...a.gaps, [g.id]: { value, ok: true } } })
      return put({ ask: words(at, value, 'gap', { [g.id]: value }) })
    }
    case 'acceptGap':
      if (!a.gaps[act.gap]) return `${act.gap || '(none)'} is no gap of this answer`
      return put({ gaps: { ...a.gaps, [act.gap]: { ...a.gaps[act.gap]!, ok: true } } })
    case 'reopenGap': {
      const g = pick?.gaps.find((x) => x.id === act.gap)
      if (!g) return `${act.gap || '(none)'} is no gap of this answer`
      return put({ settled: false, gaps: { ...a.gaps, [g.id]: { value: g.value, ok: false } } })
    }
    case 'edit':
      return put({ pick: '', accepted: false, settled: false, ask: null, unsure: '', leave: '', byAgent: false, gaps: {} })
    case 'settle': {
      const step = contractStep(page, id)
      if (step !== 'ready' && step !== 'settled') return 'this decision is not ready to settle yet'
      const gaps = { ...a.gaps }
      const own: Record<string, string> = {}
      for (const g of smallGaps(page, id)) {
        const value = str(act.small?.[g.id]).slice(0, TEXT_MAX)
        // Looked at only when they changed it: the rest stays named as the agent's choice.
        if (!value || value === gaps[g.id]?.value) continue
        if (isReady(g, value)) gaps[g.id] = { value, ok: true }
        else own[g.id] = value
      }
      if (!Object.keys(own).length) return put({ settled: true, gaps })
      return put({ gaps, ask: { ...words(at, Object.values(own).join(' · '), 'gap', own), settle: true } })
    }
    case 'keepClash':
      if (!openClashes(page).some((c) => c.id === act.clash)) return 'that clash is not open'
      return { ...page, clashesKept: [...page.clashesKept, act.clash] }
    case 'note':
      return put({ note: str(act.text).slice(0, TEXT_MAX) })
    default:
      return `unknown act: ${str((act as { do?: unknown }).do) || '(none)'}`
  }
}

// ── What the session reads in the operator's words ──────────────────────────

/** Words of the operator's that wait to be read. */
export interface ContractAsk {
  decision: string
  /** Sent back with the reading. */
  ask: string
  text: string
  about: ContractWords['about']
  /** They said that this question is to be asked. */
  keep: boolean
  gaps: Record<string, string>
}
export const openAsks = (page: ContractPageState | null): ContractAsk[] =>
  page ? page.decisions.flatMap((d) => { const { ask, keep } = answerOf(page, d.id); return ask ? [{ decision: d.id, ask: ask.id, text: ask.text, about: ask.about, keep, gaps: ask.gaps }] : [] }) : []

/**
 * The session's reading of their words. What they mean as an answer: `pick`
 * one of the prepared answers, `own` a new one written from their words,
 * `gaps` what goes in the gaps they filled, or `unsure`, a sentence that says
 * why none. Beside it, or alone: `reply`, to a question or an objection, and
 * `change`, what it changes on the page for it (changePage). A string is what
 * is wrong with it; `late` = those words were replaced meanwhile, and nothing
 * changes. `tickets` = the build's, by key.
 */
export function readAnswer(page: ContractPageState, raw: unknown, tickets: ReadonlySet<string> | null = null): { page: ContractPageState; late: boolean } | string {
  const r = obj(raw)
  const id = str(r.decision)
  if (!decisionOf(page, id)) return `there is no decision ${id || '(none named)'} on this page`
  const ask = answerOf(page, id).ask
  if (!ask || ask.id !== str(r.ask)) return { page, late: true }
  const problems: string[] = []
  const say: Say = (where, what) => problems.push(`${where}: ${what}`)
  // Words beside an answer that they can't place are a reply: the answer stands.
  const unsure = ask.about === 'answer' ? str(r.unsure) : ''
  const reply = str(r.reply) || (unsure ? '' : str(r.unsure))
  const put = (p: ContractPageState, more: Partial<ContractAnswer>): ContractPageState => ({ ...p, answers: { ...p.answers, [id]: { ...answerOf(p, id), ...more } } })

  let next = put(page, { ask: null })
  let changed: string[] = []
  if (r.change != null) {
    if (!reply) say('reply', 'says to them what you changed, and why')
    ;({ page: next, changed } = changePage(next, id, r.change, reply, say, tickets))
    if (problems.length) return problems.join('; ')
  }
  const d = decisionOf(next, id)!
  if (r.own != null) {
    const own = { ...cleanPick({ ...obj(r.own), id: 'own' }, 'own', say), recommended: false }
    const picks = [...d.picks.filter((p) => p.id !== 'own'), own]
    const decisions = next.decisions.map((x) => (x.id === id ? { ...x, picks } : x))
    // A new answer brings the clashes it is part of; those of an earlier one go with it.
    const added = cleanClashes(r.clashes, new Map(decisions.map((x) => [x.id, x])), say)
    if (problems.length) return problems.join('; ')
    const clashes = [...next.clashes.filter((c) => c.when[id] !== 'own' && !added.some((x) => x.id === c.id)), ...added]
    next = take({ ...next, decisions, clashes }, id, own, { text: ask.text })
  } else if (str(r.pick)) {
    const p = d.picks.find((x) => x.id === str(r.pick))
    if (!p) return `${str(r.pick)} is no answer to ${id}: ${d.picks.map((x) => x.id).join(', ')}`
    next = take(next, id, p, { text: ask.text })
  } else if (r.gaps != null) {
    if (ask.about !== 'gap') return 'gaps: they filled in no gap'
    const gaps = { ...answerOf(next, id).gaps }
    for (const [g, said] of Object.entries(ask.gaps)) {
      const x = obj(obj(r.gaps)[g])
      const value = str(x.value)
      if (!value) say(`gaps.${g}`, 'needs a value: their words as they are, or what they mean')
      // Their own words, and nothing to say about them: nothing to ask.
      else gaps[g] = value === said && !str(x.catch) ? { value, ok: true } : { value, ok: false, said, catch: str(x.catch) }
    }
    if (problems.length) return problems.join('; ')
    next = put(next, { gaps })
    if (ask.settle && stepBeside(next, id) === 'ready') next = put(next, { settled: true })
  } else if (unsure) {
    next = put(next, { unsure })
  } else if (reply) {
    // It was no answer, so the box is theirs again.
    if (ask.about === 'answer') next = put(next, { text: '' })
  } else {
    return `send ${ask.about === 'gap' ? `gaps (${Object.keys(ask.gaps).join(', ')}), ` : ''}pick (${d.picks.map((x) => x.id).join(', ')}), own, unsure, or a reply`
  }
  if (reply) next = { ...next, talk: [...next.talk, { id: ask.id, decision: id, you: ask.text, reply, source: str(r.source), changed }] }
  return { page: next, late: false }
}

/**
 * What the session changes on the page because of what they said about `id`:
 * `decisions` written again or new, whole (a new one comes after `id`),
 * `clashes` that brings, and `drop`, the questions it would leave out — which
 * the operator says yes or no to. A decision settled elsewhere is not touched.
 */
function changePage(page: ContractPageState, id: string, raw: unknown, reply: string, say: Say, tickets: ReadonlySet<string> | null): { page: ContractPageState; changed: string[] } {
  const c = obj(raw)
  const sent = cleanDecisions(c.decisions, 'change.decisions', say)
  const drop = list(c.drop).map(str)
  if (!sent.length && !drop.length) say('change', 'needs decisions, or drop')
  const closed = (x: string) => x !== id && !!decisionOf(page, x) && stepBeside(page, x) === 'settled'
  for (const d of sent) {
    const where = `change.decisions.${d.id}`
    if (closed(d.id)) say(where, 'is settled: tell them what to look at again, and they open it')
    if (page.leftOut.some((x) => x.decision.id === d.id)) say(where, 'was left out by them: a new question needs an id of its own')
    for (const t of d.tickets) if (tickets && !tickets.has(t)) say(`${where}.tickets`, `${t} is no ticket of this build`)
  }
  for (const x of drop) {
    if (!decisionOf(page, x)) say('change.drop', `there is no decision ${x || '(none named)'} on this page`)
    else if (closed(x)) say('change.drop', `${x} is settled: tell them what to look at again, and they open it`)
    else if (x !== id && answerOf(page, x).keep) say('change.drop', `they want ${x} asked: leave it on the page`)
    else if (page.handedOver[x]) say('change.drop', `agents build from the answer to ${x} already: write the question again instead`)
    else if (sent.some((d) => d.id === x)) say('change.drop', `${x} is written again in the same change`)
  }
  const added = sent.filter((d) => !decisionOf(page, d.id))
  const decisions = page.decisions.flatMap((x) => [sent.find((d) => d.id === x.id) ?? x, ...(x.id === id ? added : [])])
  const byId = new Map(decisions.map((d) => [d.id, d]))
  const brought = cleanClashes(c.clashes, byId, say)
  for (const k of brought) if (closed(k.open)) say(`clashes.${k.id}`, `${k.open} is settled: open one that is not`)
  const stands = (k: ContractClash) => Object.entries(k.when).every(([d, p]) => byId.get(d)?.picks.some((q) => q.id === p)) && !brought.some((x) => x.id === k.id)
  const answers = { ...page.answers }
  // Words of theirs that still wait on a question written again are read next.
  for (const d of sent) answers[d.id] = { ...kept(page.answers[d.id], decisionOf(page, d.id), d), ask: page.answers[d.id]?.ask ?? null }
  for (const x of drop) answers[x] = { ...answerOf(page, x), leave: reply }
  return { page: { ...page, decisions, answers, clashes: [...page.clashes.filter(stands), ...brought] }, changed: sent.map((d) => d.id) }
}

// ── The answers, handed on ──────────────────────────────────────────────────

/** One settled answer, whole: what a later change is compared with. */
export function answerText(page: ContractPageState, id: string): string {
  const pick = pickOf(page, id)
  if (!pick) return ''
  const a = answerOf(page, id)
  return [pick.say, ...pick.gaps.map((g) => `${g.question} ${a.gaps[g.id]?.value ?? g.value}`)].join('\n')
}

/** Every answer as it stands now, to keep beside the hand-over. */
export const answerTexts = (page: ContractPageState): Record<string, string> => Object.fromEntries(page.decisions.map((d) => [d.id, answerText(page, d.id)]))

/** The decisions whose answer is another than the one handed over. [] when nothing was handed over yet. */
export function changedSince(page: ContractPageState): ContractDecision[] {
  if (!Object.keys(page.handedOver).length) return []
  return page.decisions.filter((d) => (page.handedOver[d.id] ?? '') !== answerText(page, d.id))
}

export const ANSWERS_HEADING = '## Settled by the operator'
const ANSWERS_END = '<!-- /contract answers -->'

/** The answers as markdown, for the tickets that write the contract. `only` = these decisions. */
export function answersMarkdown(page: ContractPageState, only: readonly ContractDecision[] = page.decisions, leftOut: readonly ContractLeftOut[] = only === page.decisions ? page.leftOut : []): string {
  return [...only.map((d) => {
    const pick = pickOf(page, d.id)
    const a = answerOf(page, d.id)
    if (!pick) return ''
    const note = a.note ? [`- **Their note:** ${a.note.replace(/\s+/g, ' ')}`] : []
    return [
      `### ${d.title}`,
      d.question,
      '',
      `**${pick.say}**`,
      ...pick.gaps.map((g) => `- ${g.question} **${a.gaps[g.id]?.value ?? g.value}**${a.gaps[g.id]?.ok ? '' : " (the agent's choice)"}${a.gaps[g.id]?.catch ? ` They accept: ${a.gaps[g.id]!.catch}` : ''}`),
      ...(pick.conflict ? [`- **This replaces an earlier decision**${pick.conflict.source ? ` (${pick.conflict.source})` : ''}: ${pick.conflict.text} Follow the answer above, not that.`] : []),
      ...note,
      ...pick.code.flatMap((c) => ['', `\`${c.file}\``, '```', c.text, '```']),
    ].join('\n')
  }), ...leftOut.map((x) => `### Left out: ${x.decision.title}\n${x.decision.question}\n\nThe operator took this question off the contract. ${x.why}`)].filter(Boolean).join('\n\n')
}

/**
 * A ticket's description with the answers it builds on in a section of their
 * own at its end — replaced when it is there already. The decisions that name
 * the ticket, or every one when none does; `whole` = the ticket that holds them all.
 */
export function withAnswers(description: string, page: ContractPageState, ticket: string, whole: string): string {
  const at = description.indexOf(ANSWERS_HEADING)
  const end = description.indexOf(ANSWERS_END)
  const before = (at < 0 ? description : description.slice(0, at)).trimEnd()
  const after = at < 0 || end < at ? '' : description.slice(end + ANSWERS_END.length).trim()
  const named = page.decisions.filter((d) => d.tickets.includes(ticket))
  const out = page.leftOut.filter((x) => !named.length || x.decision.tickets.includes(ticket))
  if (!page.decisions.length && !out.length) return description
  const section = [
    ANSWERS_HEADING,
    `Build exactly this. The sentences decide; the code shows the shape. ${named.length && named.length < page.decisions.length ? `The contract's other answers are the resolution of ${whole}.` : ''}`.trim(),
    '',
    answersMarkdown(page, named.length ? named : page.decisions, out),
    '',
    ANSWERS_END,
  ].join('\n')
  return [before, section, after].filter(Boolean).join('\n\n')
}

/** The ticket that changes a contract already begun: what each answer was, and what it is now. */
export function changeTicket(page: ContractPageState, changed: readonly ContractDecision[]): { title: string; description: string; acceptanceCriteria: string[] } {
  return {
    title: `Change the contract: ${changed.map((d) => d.title).join(', ')}`,
    description: [
      'The operator changed an answer after the contract was begun. Change the contract, its stubs and its tests to the new answer; leave the rest as it is.',
      ...changed.map((d) => `### ${d.title}\n\n**It was:**\n\n${(page.handedOver[d.id] ?? '(not settled)').split('\n').map((l) => `> ${l}`).join('\n')}\n\n**It is now:**\n\n${answersMarkdown(page, [d]).split('\n').slice(1).join('\n')}`),
    ].join('\n\n'),
    acceptanceCriteria: changed.map((d) => `The contract does what is settled now for “${d.title}”, and nothing in it still does what was settled before.`),
  }
}

/** What the agent chose in the settled decisions, and the operator never looked at. */
export function agentChoices(page: ContractPageState): Array<{ decision: string; title: string; question: string; value: string }> {
  return page.decisions.filter((d) => isDecided(page, d.id)).flatMap((d) => {
    const a = answerOf(page, d.id)
    return (pickOf(page, d.id)?.gaps ?? []).flatMap((g) => (a.gaps[g.id]?.ok ? [] : [{ decision: d.id, title: d.title, question: g.question, value: a.gaps[g.id]?.value ?? g.value }]))
  })
}

// ── The contract so far ─────────────────────────────────────────────────────

export interface ContractFile {
  file: string
  /** In page order: what holds anyway (`decision` ''), then each answer's lines. `text` '' = still open. */
  parts: Array<{ decision: string; title: string; text: string }>
}

/** The code the answers have written, file by file. A decision with no answer stands where its recommended answer would. */
export function contractFiles(page: ContractPageState): ContractFile[] {
  const files = new Map<string, ContractFile>()
  const add = (file: string, part: ContractFile['parts'][number]) => {
    const f = files.get(file) ?? { file, parts: [] }
    f.parts.push(part)
    files.set(file, f)
  }
  for (const s of page.base) add(s.file, { decision: '', title: '', text: s.text })
  for (const d of page.decisions) {
    const pick = pickOf(page, d.id)
    for (const s of (pick ?? d.picks.find((p) => p.recommended))?.code ?? []) add(s.file, { decision: d.id, title: d.title, text: pick ? s.text : '' })
  }
  return [...files.values()]
}

/** The tickets that wait for answers, each with the decisions still open. */
export function contractTickets(page: ContractPageState): Array<{ key: string; needs: string[]; waits: string[] }> {
  const keys = [...new Set(page.decisions.flatMap((d) => d.tickets))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return keys.map((key) => {
    const needs = page.decisions.filter((d) => d.tickets.includes(key)).map((d) => d.id)
    return { key, needs, waits: needs.filter((id) => !isDecided(page, id)) }
  })
}

// ── The session's work ──────────────────────────────────────────────────────

/** The page's own numbers on the project's summary. */
export function summaryOf(before: ContractSummary, page: ContractPageState | null): ContractSummary {
  return {
    ...before,
    rev: before.rev + 1,
    preparedAt: page?.preparedAt ?? '',
    settled: page?.decisions.filter((d) => isDecided(page, d.id)).length ?? 0,
    total: page?.decisions.length ?? 0,
    asking: openAsks(page).length,
    settledAt: page?.settledAt ?? '',
  }
}

/** What a session has to do on a page: 'prepare' it, 'read' the operator's words, or '' — nothing. */
export const sessionWork = (s: Pick<ContractSummary, 'preparedAt' | 'asking'>): 'prepare' | 'read' | '' => (!s.preparedAt ? 'prepare' : s.asking ? 'read' : '')

/** The problem a cancel leaves: nobody needs telling. */
export const YOU_STOPPED = 'You stopped the agent.'

/** A session is only listed once it is up. */
export const CONTRACT_GONE_MS = 60_000
/** Stopped this long with its work undone, it is reminded. */
export const CONTRACT_REMIND_MS = 2 * 60_000
export const CONTRACT_REMINDERS_MAX = 3
/** Sessions in a row that may end with the work undone before the operator is asked. */
export const CONTRACT_TRIES_MAX = 2

export type ContractTick = 'none' | 'send' | 'remind' | 'give-up'

/**
 * What to do about a page's session now. `wanted` = somebody waits for it: a
 * run stands before its decisions, or the button was pressed. `seen` = herdr's
 * word on the session: gone, stopped, at work — null when herdr can't be asked.
 */
export function contractTick(s: ContractSummary, opts: { wanted: boolean; seen: 'gone' | 'stopped' | 'busy' | null; now: number }): ContractTick {
  const work = sessionWork(s)
  if (!work || s.problem) return 'none'
  if (!s.session) return opts.wanted || work === 'read' ? (s.tries >= CONTRACT_TRIES_MAX ? 'give-up' : 'send') : 'none'
  const since = opts.now - Date.parse(s.toldAt || s.session.startedAt)
  if (opts.seen === 'gone') return since < CONTRACT_GONE_MS ? 'none' : s.tries >= CONTRACT_TRIES_MAX ? 'give-up' : 'send'
  if (opts.seen !== 'stopped' || since < CONTRACT_REMIND_MS) return 'none'
  return s.reminders >= CONTRACT_REMINDERS_MAX ? 'give-up' : 'remind'
}

// ── The build's tickets ─────────────────────────────────────────────────────

/** A ticket of the contract build, as the rules here read it. */
export interface ContractBuildTicket {
  id: string
  key: string
  status: string
  labels: readonly string[]
  blockedBy: readonly string[]
  pickedUpAt?: string | null
}
const isOpen = (t: { status: string }) => t.status !== 'done' && t.status !== 'merged'
const has = (label: string) => (t: { labels: readonly string[] }) => t.labels.includes(label)

/**
 * The open ticket a contract's decisions are settled on, when it is their turn:
 * nothing open of the build blocks it. A run of the build starts nothing while
 * there is one, and a graph's run gives the build no slot and no plan. `mine` =
 * the build's own tickets.
 */
export function decisionsDue<T extends ContractBuildTicket>(mine: readonly T[]): T | null {
  const open = new Set(mine.filter(isOpen).map((t) => t.id))
  return mine.find((t) => isOpen(t) && has(DECISIONS_LABEL)(t) && !t.blockedBy.some((id) => open.has(id))) ?? null
}

/** The ticket a contract's decisions are settled on — on the Contract tab, in no terminal. */
export const isDecisionsTicket = (t: { labels?: readonly string[] }): boolean => !!t.labels?.includes(DECISIONS_LABEL)

/** Why a contract's decisions ticket is no session's to work — null when it isn't one. */
export const decisionsHandoffError = (t: { key: string; labels: readonly string[] }, projectKey: string): string | null =>
  isDecisionsTicket(t) ? `${t.key} is settled by you on ${projectKey}'s Contract tab, never in a terminal` : null

/** What a contract to be decided waits for, in words — and whether that is the operator. The graph's run, Running and the project's page all say it with this. */
export function decidingNow(s: ContractSummary | null | undefined): { text: string; needsYou: boolean } {
  if (s?.problem) return { text: `${s.problem} Open its Contract tab to send another`, needsYou: true }
  if (!s?.preparedAt) return { text: 'an agent is preparing the decisions of its contract', needsYou: false }
  const left = s.total - s.settled
  return { text: left ? `its contract waits for you: ${s.settled ? `${left} of ${s.total} decisions left` : `${s.total} decision${s.total === 1 ? '' : 's'} to make`}` : 'its contract waits for you: two answers do not fit together', needsYou: true }
}

export interface ContractFacts {
  /** It holds a contract's ticket at all. */
  contract: boolean
  /** Its approval tickets still open, by key. */
  approvals: string[]
  approved: boolean
  /** Agents have begun on its code. */
  started: boolean
  /** …and finished every ticket of it. */
  written: boolean
}
export function contractFacts(mine: readonly ContractBuildTicket[]): ContractFacts {
  const approval = mine.filter(has(CONTRACT_LABEL))
  const work = mine.filter((t) => !has('hitl')(t) && !has(CONTRACT_LABEL)(t) && !has(DECISIONS_LABEL)(t))
  return {
    contract: approval.length > 0 || mine.some(has(DECISIONS_LABEL)),
    approvals: approval.filter(isOpen).map((t) => t.key),
    approved: approval.length > 0 && !approval.some(isOpen),
    started: work.some((t) => t.status !== 'todo' || !!t.pickedUpAt),
    written: work.length > 0 && !work.some(isOpen),
  }
}
/** An answer's change still to be written, when no run is on that would take it. */
export const openChanges = (mine: readonly ContractBuildTicket[]): string[] => mine.filter((t) => isOpen(t) && has(CHANGE_LABEL)(t)).map((t) => t.key)

/** Whose turn it is on a contract build: what the tab's header, Running and a notification say. */
export type ContractPhase = 'none' | 'preparing' | 'problem' | 'deciding' | 'writing' | 'approve' | 'approved'
export function contractPhase(s: ContractSummary | null | undefined, facts: { written: boolean; approved: boolean }): ContractPhase {
  if (s?.problem) return 'problem'
  if (s && !s.preparedAt) return s.session ? 'preparing' : 'none'
  if (s && !s.settledAt) return 'deciding'
  if (facts.approved) return 'approved'
  return facts.written ? 'approve' : s ? 'writing' : 'none'
}

/** GET /api/projects/:id/contract: what the tab draws, and what a session starts from. */
export interface ContractView {
  project: { id: string; key: string; title: string; description: string }
  /** The ticket its decisions are settled on, open or finished; null = the build has none. */
  ticket: { key: string; status: string } | null
  page: ContractPageState | null
  summary: ContractSummary | null
  phase: ContractPhase
  facts: ContractFacts
  /** Changed answers whose code is still to be written. */
  changes: string[]
  /** What there is for a session to do: 'prepare' the page, 'read' the operator's words, or ''. */
  work: 'prepare' | 'read' | ''
  /** Why the page can't be prepared now ('' = it can). */
  blocked: string
  /** The build's tickets, for a title beside a key. */
  tickets: Array<{ key: string; title: string; status: string }>
  /** The branch the contract is written on: its code is the code the decisions are about ('' = not cut yet, or none). */
  branch: string
  graph: { key: string; title: string } | null
  /** The builds that wait for this contract. */
  lanes: Array<{ key: string; title: string }>
  /** What the operator settled on the other contracts of the graph. */
  earlier: Array<{ key: string; title: string; answers: string }>
}

const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** A stored summary, whatever is missing at its default; null when there is none. */
export function coerceContractSummary(raw: unknown): ContractSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const s = obj(r.session)
  return {
    rev: finite(r.rev),
    session: str(s.agent) ? { agent: str(s.agent), paneId: str(s.paneId), sessionId: str(s.sessionId), startedAt: str(s.startedAt) } : null,
    tries: finite(r.tries),
    toldAt: str(r.toldAt),
    reminders: finite(r.reminders),
    problem: str(r.problem),
    preparedAt: str(r.preparedAt),
    settled: finite(r.settled),
    total: finite(r.total),
    asking: finite(r.asking),
    settledAt: str(r.settledAt),
  }
}
