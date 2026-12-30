// Review findings as tickets — the owner's rule, applied to every review kind:
// a review belongs to a jTicket project, and its findings are tickets on that
// project's board.
//
//   triage review     the human picks findings in the Review tab; each becomes
//                     an AFK bug ticket on the review's own project
//   consensus review  the consensus session hands the agreed in-scope findings
//                     back and the server files them on the loop's project —
//                     matching its open finding tickets, as a rerun does,
//                     so a later review re-raising a slice review's open
//                     finding updates that ticket instead of duplicating it
//   agreement review  a PR review project's run: every verified finding is
//                     filed on the project by the server as the consensus
//                     session hands it back. A rerun matches the project's
//                     open finding tickets instead of filing duplicates, and
//                     Post to PR picks finding tickets. The ticket is work
//                     that can be fixed LOCALLY — on the project's mirror of
//                     the PR head, never pushed — from the board or by the
//                     jButton: in-scope findings are AFK, out-of-scope ones
//                     (there before the PR) HITL, so the loop leaves them.
//                     A plan review's findings are RECORD-ONLY instead: a
//                     plan has no code to fix here.
//
// Pure: no Nuxt, no I/O — tests/reviewFindings.test.ts. The store side is
// server/utils/reviewTickets.ts.
import { SEVERITIES, UNDECIDED_FATES, type Finding, type Review, type Severity, type UndecidedFate, type UndecidedFinding } from './reviewTypes'
import { draftError, isDraftTicket } from './ticketDraft'
import { monitorRecordError } from './monitors'

/** The label every finding ticket carries. */
export const FINDING_LABEL = 'review:finding'
/** Stamped on a finding ticket once it has been posted to the PR. */
export const POSTED_LABEL = 'pr:posted'
/** On the ticket of a finding that not every reviewer raised and a prover proved. */
export const PROVED_LABEL = 'review:proved'
/** The acceptance criterion a finding ticket filed as work carries when nothing more specific was sent. */
export const FINDING_ACCEPTANCE = 'The failure scenario described above no longer occurs, and a test covers it'
/** The same for a finding about a document (category `docs`): a test that pins its wording proves nothing and has to be deleted later. */
export const DOCS_FINDING_ACCEPTANCE =
  "The document no longer says what the failure scenario describes, and the codebase's doc checks pass; add no test that pins its wording"
/** The same for a question only the operator can answer: its ticket ends in an answer, never in a change. */
export const QUESTION_ACCEPTANCE = 'The operator has answered the question, the resolution gives the answer and its date, and a change the answer calls for is a ticket of its own'

/** The default acceptance criterion of a finding ticket filed as work, by its category (and its kind, for a question). */
export function findingAcceptance(f: { category: string; kind?: ConsensusFindingKind }): string {
  if (f.kind === 'question') return QUESTION_ACCEPTANCE
  return f.category === 'docs' ? DOCS_FINDING_ACCEPTANCE : FINDING_ACCEPTANCE
}

/** What a finding ticket records about its finding (`ticket.finding`). */
export interface TicketFinding {
  /** The review that last raised it, and its id there (f1, f2, …). */
  review: string
  id: string
  /**
   * Every review that raised it, oldest first — set once a second review
   * matched it (a rerun, a later consensus review); absent, `review` is the
   * only one. Read it with findingReviews.
   */
  reviews?: string[]
  severity: Severity
  category: string
  file?: string
  line?: number
  /** The other files its fix changes too (a consensus review's) — fix tickets that share any path run one after another (fileHolds). */
  otherFiles?: string[]
  /** Whether the PR introduced it ('in') or it was there before ('out'). */
  scope?: 'in' | 'out'
  /** Adversarial verification's verdict, and the evidence in one line. */
  verdict?: 'confirmed' | 'plausible'
  verification?: string
  /**
   * Set on an agreement review's finding that not every reviewer raised and
   * that its prover could neither prove nor refute: the human decides it, so
   * no agent takes its ticket (findingUnsettled).
   */
  unsettled?: true
  /** When it was last posted to the PR, and the GitHub review it went in. */
  postedAt?: string
  postedUrl?: string
  /** Set when a re-POST of its own review dropped it (the ticket was closed for it). */
  withdrawnAt?: string
}

type Labelled = { labels: readonly string[]; finding?: unknown; plannedFor?: string | null; monitorFinding?: unknown }

/** A ticket a review finding became. */
export const isFindingTicket = (t: Labelled) => !!t.finding || t.labels.includes(FINDING_LABEL)

/** An architecture pass's mandatory finding (`category: architecture`): AFK work the loop fixes before the regular reviewers run. */
export const ARCHITECTURE_LABEL = 'review:architecture'
/** An architecture pass's advisory finding (`category: technical`): HITL, for the human to decide; the loop leaves it alone. */
export const ADVISORY_LABEL = 'review:advisory'
/** A regular pass's question that only the operator can answer: a HITL decision, never an agent's to fix. */
export const QUESTION_LABEL = 'review:question'

/**
 * Which kind of finding a consensus review's ticket is: a regular pass's
 * (`finding`, or a `question` only the operator can answer), or an
 * architecture pass's `mandatory` or `advisory` one. A finding only ever
 * matches an open ticket of its own kind.
 */
export type ConsensusFindingKind = 'finding' | 'question' | 'mandatory' | 'advisory'

/** Each kind's tickets: the label that marks them, and their agency and type when filed — an advisory one and a question are the human's. */
export const FINDING_KINDS: Record<ConsensusFindingKind, { label: string; agency: 'afk' | 'hitl'; type: 'bug' | 'task' | 'decision' }> = {
  finding: { label: FINDING_LABEL, agency: 'afk', type: 'bug' },
  // A HITL decision's hand-off is a grilling: no branch, no PR.
  question: { label: QUESTION_LABEL, agency: 'hitl', type: 'decision' },
  mandatory: { label: ARCHITECTURE_LABEL, agency: 'afk', type: 'task' },
  advisory: { label: ADVISORY_LABEL, agency: 'hitl', type: 'task' },
}

/**
 * An architecture pass finding's kind, as its session hands it back: the
 * `kind` it sent, else its category's — `architecture` → mandatory, anything
 * else advisory (a finding the session didn't place is the human's to decide,
 * never refused: one stray finding must not hold the loop's review). Null
 * only when the kind sent is neither.
 */
export function architectureFindingKind(sent: unknown, category: string): 'mandatory' | 'advisory' | null {
  if (sent === 'mandatory' || sent === 'advisory') return sent
  if (sent !== undefined && sent !== null && sent !== '') return null
  return category === 'architecture' ? 'mandatory' : 'advisory'
}

/** A question only the operator can answer, as a regular pass hands it back: what is asked, and what each answer changes. */
export interface OperatorQuestion {
  ask: string
  answers: { answer: string; changes: string }[]
}

/**
 * A hand-back's `question`, cleaned — null unless it asks something and gives
 * at least two answers, each with what it changes: the operator picks from
 * the ticket alone, so a question short of that is refused, not filed.
 */
export function parseOperatorQuestion(raw: unknown): OperatorQuestion | null {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 1000) : '')
  const q = (raw ?? {}) as { ask?: unknown; answers?: unknown }
  const ask = str(q.ask)
  const answers = (Array.isArray(q.answers) ? q.answers : []).map((a) => ({ answer: str(a?.answer), changes: str(a?.changes) }))
  return ask && answers.length >= 2 && answers.every((a) => a.answer && a.changes) ? { ask, answers } : null
}

/** A question ticket's text: the question and what each answer changes, then what the review saw. */
export const questionDescription = (q: OperatorQuestion, description: string): string =>
  [`**Question for the operator:** ${q.ask}`, '', ...q.answers.map((a) => `- **${a.answer}** — ${a.changes}`), '', description].join('\n')

/** How many other files one finding may name. */
export const MAX_OTHER_FILES = 20

/** A finding's path as the holds compare it: trimmed, with no leading `./`. */
export const normalizeFindingPath = (file: unknown): string => (typeof file === 'string' ? file.trim().replace(/^\.\//, '').slice(0, 300) : '')

/** A hand-back's `otherFiles`, cleaned: each path once, the finding's own `file` left out. */
export function cleanOtherFiles(raw: unknown, file?: string): string[] {
  const paths = (Array.isArray(raw) ? raw : []).map(normalizeFindingPath).filter((p) => p && p !== normalizeFindingPath(file))
  return [...new Set(paths)].slice(0, MAX_OTHER_FILES)
}

/** A ticket's consensus finding kind, by its label — null when it is no finding ticket. The other kinds' labels win over a finding record. */
export function findingTicketKind(t: Labelled): ConsensusFindingKind | null {
  if (t.labels.includes(ARCHITECTURE_LABEL)) return 'mandatory'
  if (t.labels.includes(ADVISORY_LABEL)) return 'advisory'
  if (t.labels.includes(QUESTION_LABEL)) return 'question'
  return isFindingTicket(t) ? 'finding' : null
}

/**
 * The record-only rule: a plan review project reviews a plan before its
 * builds run, so every ticket on it is a record — a finding the review filed,
 * or a note the human added beside them — never work. It has no herdr
 * hand-off, and nothing (a button, Run all, One session, the jButton) ever
 * dispatches it. A finding ticket in any other project is a bug an agent
 * fixes — a PR review project's included: its fixes land on the project's
 * local mirror of the PR head (jreview/pr-<n>), which nothing pushes.
 * A plan's ticket-plan draft (app/utils/ticketPlan.ts) is held to the same
 * rule until approve moves it into its build project, and so is every ticket
 * of a monitor project (app/utils/monitors.ts): what one run of a monitor
 * found, kept as a record.
 */
export const isRecordOnly = (t: Labelled, projectMode: string | null | undefined) => isDraftTicket(t) || isRecordOnlyMode(projectMode)

/** The modes whose every ticket is a record: a retired plan review project's (what its review found in a plan) and a monitor run's (what the run found). A plan's own review files decisions on the plan instead — work, not records. */
export const isRecordOnlyMode = (mode: string | null | undefined) => mode === 'planreview' || mode === 'monitor'

/** Why a ticket can't be dispatched — it is record-only — or '' when the rule doesn't apply. */
export function recordOnlyError(ticket: Labelled & { key: string }, project: { key: string; mode?: string | null } | null | undefined): string {
  if (!isRecordOnly(ticket, project?.mode)) return ''
  if (isDraftTicket(ticket)) return draftError(ticket, project)
  if (project?.mode === 'monitor') return monitorRecordError(ticket, project)
  return isFindingTicket(ticket)
    ? `${ticket.key} is a review finding on ${project!.key} — a record of what the review found in the plan, not work: it has no hand-off and is never dispatched (plan review projects are retired — the plan reviews itself now, and its findings land on it as decision tickets)`
    : `${ticket.key} is a note on ${project!.key}, a plan review project — its tickets record what the review found in a plan, they are not work: it has no hand-off and is never dispatched`
}

/** The project a review belongs to — the one its findings are tickets on. */
export const reviewProjectKey = (r: Pick<Review, 'project' | 'consensus'>): string => r.project ?? r.consensus?.projectKey ?? ''

/**
 * Why a review can't start, or '' when it can: every review needs a project
 * (`project`, or a consensus review's `consensus.projectKey`), and it has to
 * exist. `exists` is the store lookup.
 */
export function reviewProjectProblem(
  input: { project?: unknown; consensus?: { projectKey?: unknown } | null },
  exists: (key: string) => boolean,
): string {
  const key = String(input.project || input.consensus?.projectKey || '').trim()
  if (!key) return 'a review belongs to a jTicket project — send `project` (PROJ-n); its findings become tickets on that board'
  return exists(key) ? '' : `project ${key} not found — a review can only start in an existing jTicket project`
}

// ── Finding → ticket matching ───────────────────────────────────────────────

/** One of the project's finding tickets (isFindingTicket), as the matcher reads it. */
export interface FindingTicketRef {
  key: string
  title: string
  status: string
  finding?: TicketFinding
}

/** A finding, as the matcher reads it. `ticketKey` is the consensus session's own match, when it named one. */
export type MatchableFinding = Pick<Finding, 'id' | 'title' | 'file' | 'category'> & { ticketKey?: string }

export interface FindingTicketPlan {
  /** findingId → the existing ticket it is (updated in place, never duplicated). */
  link: Map<string, string>
  /** Findings with no ticket yet, in the order sent. */
  create: string[]
  /** Open tickets this same review filed earlier and no longer raises — closed as withdrawn. */
  withdraw: string[]
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
const normalTitle = (s: string) => words(s).join(' ')

/** Word overlap of two titles, 0…1 (Jaccard). */
export function titleSimilarity(a: string, b: string): number {
  const x = new Set(words(a))
  const y = new Set(words(b))
  if (!x.size || !y.size) return 0
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / (x.size + y.size - shared)
}

/** Two titles this alike, on the same file in the same category, are the same finding reworded. */
export const SAME_FINDING_SIMILARITY = 0.5

const isOpen = (status: string) => status === 'todo' || status === 'in_progress'

/**
 * Which ticket each finding of `reviewKey` is. `tickets` are the project's
 * finding tickets. A finding takes an existing one — the OPEN ones (an
 * earlier run's), plus the ones this very review filed (a re-POST), whatever
 * their status — in this order:
 *
 *   1. the ticket the consensus session named (`ticketKey`), when it is one of them
 *   2. the same title (case and punctuation aside) at the same place: the
 *      same file, or either side pinned to no file
 *   3. a reworded title (SAME_FINDING_SIMILARITY) on the same file in the
 *      same category — closest pairs first
 *
 * else it gets a new ticket. A ticket is taken once. Tickets this review
 * filed that none of its findings took any more are withdrawn.
 *
 * Deliberately conservative: a wrong match rewrites another defect's ticket
 * (and inherits its posted stamp), while a missed one only leaves a second
 * ticket. The same title on two files is two findings; a finding whose file
 * moved, or whose wording changed beyond pass 3, is the session's to match
 * (pass 1) — it reads the open tickets and can tell.
 */
export function planFindingTickets(input: { reviewKey: string; findings: MatchableFinding[]; tickets: FindingTicketRef[] }): FindingTicketPlan {
  const { reviewKey, findings } = input
  const pool = input.tickets.filter((t) => isOpen(t.status) || t.finding?.review === reviewKey)
  const taken = new Set<string>()
  const free = () => pool.filter((t) => !taken.has(t.key))
  const link = new Map<string, string>()
  const take = (f: MatchableFinding, t: FindingTicketRef | undefined) => {
    if (!t) return
    taken.add(t.key)
    link.set(f.id, t.key)
  }
  const samePlace = (f: MatchableFinding, t: FindingTicketRef) => !f.file || !t.finding?.file || t.finding.file === f.file

  // Each pass runs over every finding before the next, so a looser match never
  // takes the ticket a later finding matches exactly.
  for (const f of findings) take(f, f.ticketKey ? free().find((t) => t.key === f.ticketKey) : undefined)
  for (const f of findings) {
    if (link.has(f.id)) continue
    const same = free().filter((t) => normalTitle(t.title) === normalTitle(f.title) && samePlace(f, t))
    take(f, same.find((t) => !!f.file && t.finding?.file === f.file) ?? same[0])
  }
  const reworded = findings
    .filter((f) => !link.has(f.id) && !!f.file)
    .flatMap((f) =>
      free()
        .filter((t) => t.finding?.file === f.file && t.finding?.category === f.category)
        .map((t) => ({ f, t, score: titleSimilarity(t.title, f.title) })),
    )
    .filter((x) => x.score >= SAME_FINDING_SIMILARITY)
    .sort((a, b) => b.score - a.score)
  for (const { f, t } of reworded) if (!link.has(f.id) && !taken.has(t.key)) take(f, t)

  return {
    link,
    create: findings.filter((f) => !link.has(f.id)).map((f) => f.id),
    withdraw: pool.filter((t) => !taken.has(t.key) && t.finding?.review === reviewKey && isOpen(t.status)).map((t) => t.key),
  }
}

// ── What a finding ticket carries ───────────────────────────────────────────

/** Every review that raised a finding ticket's finding, oldest first. */
export const findingReviews = (f: Pick<TicketFinding, 'review' | 'reviews'>): string[] => f.reviews ?? (f.review ? [f.review] : [])

/**
 * The record a ticket keeps of its finding. `was` is the ticket's earlier
 * record: its posted stamp survives a rerun, the reviews that raised it
 * before are kept, this one appended, and so are its other files when this
 * review names none (leaving them out must not drop a hold).
 */
export function findingRecord(
  reviewKey: string,
  f: Pick<Finding, 'id' | 'severity' | 'category' | 'file' | 'line' | 'scope' | 'verdict' | 'verification'> & { unsettled?: boolean; otherFiles?: string[] },
  was?: Pick<TicketFinding, 'review' | 'reviews' | 'otherFiles' | 'postedAt' | 'postedUrl'>,
): TicketFinding {
  const before = was ? findingReviews(was) : []
  const reviews = before.includes(reviewKey) ? before : [...before, reviewKey]
  const otherFiles = f.otherFiles?.length ? f.otherFiles : cleanOtherFiles(was?.otherFiles, f.file)
  return {
    review: reviewKey,
    id: f.id,
    ...(reviews.length > 1 ? { reviews } : {}),
    severity: f.severity,
    category: f.category,
    ...(f.file ? { file: f.file } : {}),
    ...(f.line ? { line: f.line } : {}),
    ...(otherFiles.length ? { otherFiles } : {}),
    ...(f.scope ? { scope: f.scope } : {}),
    ...(f.verdict ? { verdict: f.verdict } : {}),
    ...(f.verification ? { verification: f.verification } : {}),
    ...(f.unsettled ? { unsettled: true as const } : {}),
    ...(was?.postedAt ? { postedAt: was.postedAt, ...(was.postedUrl ? { postedUrl: was.postedUrl } : {}) } : {}),
  }
}

/**
 * What a finding ticket filed before tickets kept a finding record (a
 * consensus session's /api/import) says of its finding — read off its
 * `severity:`/`category:` labels, its description's `**Where:**` line and the
 * review its footer links — so the matcher can place it.
 */
export function ticketFindingOf(t: { labels: readonly string[]; description: string; finding?: TicketFinding | null }): TicketFinding {
  if (t.finding) return t.finding
  const label = (prefix: string) => t.labels.find((l) => l.startsWith(prefix))?.slice(prefix.length)
  const severity = label('severity:')
  const category = label('category:')
  const where = /\*\*Where:\*\* `([^`:]+)(?::(\d+))?`/.exec(t.description)
  const review = /\/reviews\/([A-Za-z0-9_-]+)\)/.exec(t.description)?.[1] ?? ''
  return {
    review,
    id: '',
    severity: SEVERITIES.includes(severity as Severity) ? (severity as Severity) : 'medium',
    category: category ?? '',
    ...(where ? { file: where[1] } : {}),
    ...(where?.[2] ? { line: Number(where[2]) } : {}),
  }
}

/** Labels a finding owns on its ticket — replaced wholesale when a rerun updates it. */
const OWNED_LABEL = /^(severity|category|scope|verdict):/

/**
 * A finding ticket's labels. `recordOnly` (an agreement review's) adds the
 * scope and verdict and makes it HITL — the human's to read and post, never
 * an agent's to take — unless it is `fixable`: a PR review project's finding
 * the PR itself introduced (scope not 'out') is AFK, so the jButton fixes it
 * on the local mirror; one that was there before the PR stays HITL, and the
 * loop leaves it alone. Anything else on `keep` (the ticket's current labels)
 * that the finding doesn't own stays.
 */
export function findingLabels(f: Pick<Finding, 'severity' | 'category' | 'scope' | 'verdict'>, opts: { recordOnly: boolean; fixable?: boolean; keep?: readonly string[] }): string[] {
  const own = [
    opts.recordOnly && !(opts.fixable && f.scope !== 'out') ? 'hitl' : 'afk',
    'jreview',
    FINDING_LABEL,
    `severity:${f.severity}`,
    `category:${f.category}`,
    ...(opts.recordOnly && f.scope ? [`scope:${f.scope}`] : []),
    ...(opts.recordOnly && f.verdict ? [`verdict:${f.verdict}`] : []),
  ]
  const kept = (opts.keep ?? []).filter((l) => l !== 'afk' && l !== 'hitl' && !OWNED_LABEL.test(l) && !own.includes(l))
  return [...own, ...kept]
}

/**
 * A PR review project's finding ticket as the jButton takes it: one filed
 * HITL from when its board held only records becomes AFK. Only an open,
 * in-scope finding changes — an out-of-scope one (there before the PR) stays
 * HITL, as findingLabels files it, and so does one its prover could not
 * settle (`unsettled`) and a question only the operator can answer
 * (QUESTION_LABEL); a paused ticket keeps its pause. The same array when
 * nothing changes.
 */
export function releasedFindingLabels(t: { labels: readonly string[]; status: string; finding?: Pick<TicketFinding, 'scope' | 'unsettled'> | null }): readonly string[] {
  if (!t.finding || !isOpen(t.status) || t.finding.scope === 'out' || t.finding.unsettled || t.labels.includes(QUESTION_LABEL) || !t.labels.includes('hitl')) return t.labels
  return ['afk', ...t.labels.filter((l) => l !== 'hitl' && l !== 'afk')]
}

/** `path:line` in backticks, or the words for "nowhere in particular". */
export const findingWhere = (f: Pick<Finding, 'file' | 'line'>) => (f.file ? `\`${f.file}${f.line ? `:${f.line}` : ''}\`` : 'not pinned to a file')

// ── Findings that lost the vote ─────────────────────────────────────────────

/** A ticket key as people write it (TICK-n, or a shared project's prefix). */
const TICKET_KEY_SHAPE = /^[A-Za-z][A-Za-z0-9]*-\d+$/

/** How many undecided findings one hand-back may record. */
export const MAX_UNDECIDED = 100

/**
 * The hand-back's `undecided` list, cleaned: the findings that lost the vote
 * and what became of each. An entry with no title is left out. An unknown
 * severity reads as `medium`, and an unknown fate as `recorded`: a record with
 * a wrong word is worth more than no record. `slots` is the review's reviewer
 * count.
 */
export function parseUndecided(raw: unknown, slots: number): UndecidedFinding[] {
  if (!Array.isArray(raw)) return []
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const out: UndecidedFinding[] = []
  for (const u of raw.slice(0, MAX_UNDECIDED)) {
    const title = str(u?.title, 200)
    if (!title) continue
    const line = Number(u?.line)
    const ticketKey = str(u?.ticketKey, 40)
    out.push({
      title,
      severity: SEVERITIES.includes(u?.severity) ? (u.severity as Severity) : 'medium',
      category: str(u?.category, 40).toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'general',
      ...(str(u?.file, 300) ? { file: str(u?.file, 300) } : {}),
      ...(Number.isInteger(line) && line > 0 ? { line } : {}),
      reviewers: cleanSlots(u?.reviewers, slots),
      fate: UNDECIDED_FATES.includes(u?.fate) ? (u.fate as UndecidedFate) : 'recorded',
      note: str(u?.note, 1000),
      ...(TICKET_KEY_SHAPE.test(ticketKey) ? { ticketKey } : {}),
    })
  }
  return out
}

/** Reviewer slots as sent, kept to 1…`slots`, each once, in order. */
export function cleanSlots(raw: unknown, slots: number): number[] {
  return [...new Set<number>((Array.isArray(raw) ? raw : []).map(Number))].filter((n) => Number.isInteger(n) && n >= 1 && n <= slots).sort((a, b) => a - b)
}

/**
 * One list from what the session sent and what the server read off the filed
 * findings (`filed`: a proved or deferred finding that is a ticket now). The
 * server's entry wins over a sent one with the same title, because it holds
 * the ticket. The order is the session's, then the server's own.
 */
export function mergeUndecided(sent: UndecidedFinding[], filed: UndecidedFinding[]): UndecidedFinding[] {
  const byTitle = new Map(filed.map((u) => [normalTitle(u.title), u]))
  const out = sent.map((u) => {
    const mine = byTitle.get(normalTitle(u.title))
    if (!mine) return u
    byTitle.delete(normalTitle(u.title))
    return { ...u, ...mine, note: mine.note || u.note }
  })
  return [...out, ...byTitle.values()]
}

/**
 * The record of a finding that lost the vote and was filed all the same: a
 * proved one, or (an agreement review) one the prover could not settle.
 * `note` is the prover's evidence, and `ticketKey` the ticket it became.
 */
export function filedUndecided(
  f: Pick<Finding, 'title' | 'severity' | 'category' | 'file' | 'line'> & { reviewers?: readonly number[] },
  fate: 'proved' | 'deferred',
  note: string,
  ticketKey?: string,
): UndecidedFinding {
  return {
    title: f.title,
    severity: f.severity,
    category: f.category,
    ...(f.file ? { file: f.file } : {}),
    ...(f.line ? { line: f.line } : {}),
    reviewers: [...(f.reviewers ?? [])],
    fate,
    note,
    ...(ticketKey ? { ticketKey } : {}),
  }
}

const FATE_WORDS: Record<UndecidedFate, string> = { proved: 'proved', deferred: 'kept for later', refuted: 'refuted', recorded: 'on record' }

/** A fate in words a person reads. */
export const fateLabel = (fate: UndecidedFate): string => FATE_WORDS[fate]

/** "1 proved · 2 on record", in the order of UNDECIDED_FATES, or '' when there is none. */
export function undecidedSummary(list: readonly Pick<UndecidedFinding, 'fate'>[] | null | undefined): string {
  return UNDECIDED_FATES.map((fate) => [list?.filter((u) => u.fate === fate).length ?? 0, fate] as const)
    .filter(([n]) => n > 0)
    .map(([n, fate]) => `${n} ${FATE_WORDS[fate]}`)
    .join(' · ')
}

// ── Post to PR ──────────────────────────────────────────────────────────────

/**
 * The findings a Post to PR press sends: the review's findings whose tickets
 * were picked. `missing` are picked keys that are not one of this review's
 * finding tickets — the post is refused when there are any.
 */
export function findingsForTickets(review: Pick<Review, 'findings'>, ticketKeys: readonly string[]): { findings: Finding[]; missing: string[] } {
  const picked = new Set(ticketKeys)
  const findings = review.findings.filter((f) => f.ticketKey && picked.has(f.ticketKey))
  const found = new Set(findings.map((f) => f.ticketKey))
  return { findings, missing: [...picked].filter((k) => !found.has(k)) }
}
