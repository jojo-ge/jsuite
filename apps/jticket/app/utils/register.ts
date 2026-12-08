// A codebase's decision register — the running record of what its operator
// decided about how work is cut and what counts as risky here, so the sessions
// that plan work know the operator's intentions before they ask (PROJ-126).
//
// One register per codebase (`repo.register`), an entry per decision: "any
// architectural change to groups or seasons is high risk", "adding a column
// needs no production check; migrating one does", "feature flags never decide
// a cut". The sessions that plan — the ticket plan's (`/jplan-to-jtickets`),
// a plan's Figure-outs (`/jplan`), the run-plan builder (`/jrunplan`) — read it
// first, and each records what the operator newly decides.
//
// It informs; it never decides. Risk is the operator's call: a session reads
// the register to know what to propose and which question is already
// answered, and still ASKS about anything it doesn't settle — it never
// assumes a class of work is or isn't high risk because an entry sounds
// close. An entry is the operator's words, kept as said.
//
// Pure: no Nuxt, no I/O — tests/register.test.ts. Machine-local like the
// codebase's other settings: never synced.

/** What an entry is about. */
export const REGISTER_KINDS = ['risk', 'scoping', 'gate', 'other'] as const
export type RegisterKind = (typeof REGISTER_KINDS)[number]

export const REGISTER_KIND_LABEL: Record<RegisterKind, string> = {
  risk: 'Risk',
  scoping: 'Scoping',
  gate: 'Stops',
  other: 'Other',
}

/** What each kind holds, for the page and for the session writing one. */
export const REGISTER_KIND_HINT: Record<RegisterKind, string> = {
  risk: 'what is — or is not — a high-risk change in this codebase',
  scoping: 'how work is cut into builds here: what is its own build, what folds in',
  gate: 'where a graph\'s run must stop for the operator, and where it must not',
  other: 'any other standing decision a planning session should know',
}

export interface RegisterEntry {
  id: string
  /** REG-n, numbered per codebase. */
  key: string
  kind: RegisterKind
  /** The decision, in the operator's words. */
  statement: string
  /** Why — the reasoning or the case it came from ('' = not said). */
  why: string
  /** Where it was decided: a project, graph or doc key, or a few words ('' = by hand). */
  source: string
  createdAt: string
  updatedAt: string
}

export const REGISTER_STATEMENT_MAX = 600
export const REGISTER_WHY_MAX = 1000

const str = (v: unknown) => (typeof v === 'string' ? v : '')

export const coerceRegisterKind = (v: unknown): RegisterKind => ((REGISTER_KINDS as readonly string[]).includes(v as string) ? (v as RegisterKind) : 'other')

/** A stored register with its load-time defaults: entries with no id, key or statement are dropped. */
export function coerceRegister(raw: unknown): RegisterEntry[] {
  if (!Array.isArray(raw)) return []
  const out: RegisterEntry[] = []
  for (const e of raw) {
    if (!e || typeof e !== 'object' || !str(e.id) || !str(e.key) || !str(e.statement).trim()) continue
    out.push({
      id: e.id,
      key: e.key,
      kind: coerceRegisterKind(e.kind),
      statement: str(e.statement).trim(),
      why: str(e.why).trim(),
      source: str(e.source).trim(),
      createdAt: str(e.createdAt),
      updatedAt: str(e.updatedAt) || str(e.createdAt),
    })
  }
  return out
}

/** The next REG-n for a register: one past the highest it has ever held that is still there. */
export function nextRegisterKey(entries: readonly Pick<RegisterEntry, 'key'>[]): string {
  const max = entries.reduce((m, e) => Math.max(m, Number(/^REG-(\d+)$/.exec(e.key)?.[1] ?? 0)), 0)
  return `REG-${max + 1}`
}

/** Two statements that say the same thing word for word, whatever their case, spacing or closing full stop. */
const sameStatement = (a: string, b: string) => {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '')
  return norm(a) === norm(b)
}

export interface RegisterInput {
  kind?: unknown
  statement?: unknown
  why?: unknown
  source?: unknown
}

/** Why an entry can't be written as sent — '' when it can. `partial` = a PATCH, where a field left out is kept. */
export function registerInputProblem(input: RegisterInput, partial = false): string {
  if (input.kind !== undefined && !(REGISTER_KINDS as readonly string[]).includes(input.kind as string)) {
    return `kind is one of ${REGISTER_KINDS.join(', ')} — not ${JSON.stringify(input.kind)}`
  }
  if (!partial || input.statement !== undefined) {
    const s = str(input.statement).trim()
    if (!s) return 'statement is the decision in the operator\'s words — it can\'t be empty'
    if (s.length > REGISTER_STATEMENT_MAX) return `statement is at most ${REGISTER_STATEMENT_MAX} characters — one decision per entry`
  }
  if (str(input.why).length > REGISTER_WHY_MAX) return `why is at most ${REGISTER_WHY_MAX} characters`
  return ''
}

/**
 * Add a decision to a register (mutates `entries`). One already there word
 * for word is answered instead of a second copy (`existing: true`) — a session
 * that re-records what it read never doubles the register — and gains the new
 * `why` or `source` only where it had none.
 */
export function addRegisterEntry(entries: RegisterEntry[], input: RegisterInput, mint: () => string, at: string): { entry: RegisterEntry; existing: boolean } {
  const statement = str(input.statement).trim()
  const hit = entries.find((e) => sameStatement(e.statement, statement))
  if (hit) {
    if (!hit.why && str(input.why).trim()) hit.why = str(input.why).trim()
    if (!hit.source && str(input.source).trim()) hit.source = str(input.source).trim().slice(0, 120)
    return { entry: hit, existing: true }
  }
  const entry: RegisterEntry = {
    id: mint(),
    key: nextRegisterKey(entries),
    kind: coerceRegisterKind(input.kind),
    statement,
    why: str(input.why).trim(),
    source: str(input.source).trim().slice(0, 120),
    createdAt: at,
    updatedAt: at,
  }
  entries.push(entry)
  return { entry, existing: false }
}

/** Change an entry in place (mutates): only the fields sent. */
export function patchRegisterEntry(entry: RegisterEntry, input: RegisterInput, at: string): RegisterEntry {
  if (input.kind !== undefined) entry.kind = coerceRegisterKind(input.kind)
  if (input.statement !== undefined) entry.statement = str(input.statement).trim()
  if (input.why !== undefined) entry.why = str(input.why).trim()
  if (input.source !== undefined) entry.source = str(input.source).trim().slice(0, 120)
  entry.updatedAt = at
  return entry
}

/** An entry by its key (REG-3, any case) or id. */
export function findRegisterEntry(entries: readonly RegisterEntry[], ref: string): RegisterEntry | undefined {
  const r = ref.trim()
  return entries.find((e) => e.id === r || e.key.toUpperCase() === r.toUpperCase())
}

/** The register grouped by kind, in REGISTER_KINDS order, each kind's entries oldest first; empty kinds left out. */
export function groupRegister(entries: readonly RegisterEntry[]): Array<{ kind: RegisterKind; label: string; entries: RegisterEntry[] }> {
  return REGISTER_KINDS.map((kind) => ({ kind, label: REGISTER_KIND_LABEL[kind], entries: entries.filter((e) => e.kind === kind) })).filter((g) => g.entries.length)
}

/**
 * The register as a planning session reads it in its hand-off: one line per
 * decision under its kind, then the rule for using it. '' when the register
 * is empty — the hand-off then says nothing, and the session asks.
 */
export function registerMarkdown(entries: readonly RegisterEntry[]): string {
  if (!entries.length) return ''
  const lines: string[] = []
  for (const g of groupRegister(entries)) {
    lines.push(`**${g.label}**`)
    for (const e of g.entries) lines.push(`- ${e.key} — ${e.statement}${e.why ? ` (why: ${e.why})` : ''}${e.source ? ` [${e.source}]` : ''}`)
  }
  return lines.join('\n')
}
