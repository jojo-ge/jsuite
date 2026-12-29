// Project variables — free-form key → value facts a project carries about
// itself, e.g. { slot_environment: "1" } for a codebase whose integration
// branches live in numbered environments. jTicket gives them no meaning: it
// stores them, renders `{key}` in any hand-off template, and names them in
// every hand-off of that project (projectVarsNote in prompts.ts). What a
// variable MEANS is the codebase's to say, in its worktree guide — which is
// what keeps this codebase-agnostic.
//
// Machine-local like `repo` and `prompts`: never on the sync wire, and an
// imported project starts with none.
//
// Values are single-line strings: a hand-off is a terminal paste, and a
// newline in one submits it early. A number or boolean sent over the API is
// stored as its text ("1", "true").
import { PROMPT_VAR_HINTS } from './prompts'

export type ProjectVars = Record<string, string>

export const PROJECT_VARS_MAX = 24
export const PROJECT_VAR_KEY_CAP = 48
export const PROJECT_VAR_VALUE_CAP = 200

/** What `{key}` in a template can match (renderPrompt's \w+), not starting with a digit. */
const KEY_RE = /^[A-Za-z_]\w*$/

/** The names a hand-off template already uses — a variable can't shadow one. */
export const RESERVED_VAR_KEYS: readonly string[] = Object.keys(PROMPT_VAR_HINTS)

/** Why `key` can't be a variable's name, or null when it can. */
export function projectVarKeyProblem(key: string): string | null {
  if (!key) return 'a variable needs a name'
  if (key.length > PROJECT_VAR_KEY_CAP) return `"${key.slice(0, 20)}…" is too long — a name is at most ${PROJECT_VAR_KEY_CAP} characters`
  if (!KEY_RE.test(key)) return `"${key}" is not a usable name — letters, digits and _ only, not starting with a digit (e.g. slot_environment)`
  if (RESERVED_VAR_KEYS.includes(key)) return `"${key}" is one of jTicket's own prompt variables — pick another name`
  return null
}

/** A value as stored: text, one line, trimmed and capped. '' for anything that isn't a scalar. */
export function projectVarValue(v: unknown): string {
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return ''
  return String(v).replace(/\s+/g, ' ').trim().slice(0, PROJECT_VAR_VALUE_CAP)
}

/** What the store holds: only well-named keys with a value. Lenient — a bad entry is dropped, not refused. */
export function cleanProjectVars(input: unknown): ProjectVars {
  const out: ProjectVars = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  for (const [rawKey, raw] of Object.entries(input as Record<string, unknown>)) {
    const key = rawKey.trim()
    const value = projectVarValue(raw)
    if (!value || projectVarKeyProblem(key)) continue
    if (Object.keys(out).length >= PROJECT_VARS_MAX) break
    out[key] = value
  }
  return out
}

/**
 * A PATCH's `vars` merged into what the project has: a key with a value sets
 * it, a key sent '' or null drops it, keys not sent stay. Strict where the
 * store is lenient — a name jTicket can't use comes back in `problems` and
 * nothing should be saved.
 */
export function mergeProjectVars(current: ProjectVars | undefined, patch: unknown): { vars: ProjectVars; problems: string[] } {
  const vars: ProjectVars = { ...cleanProjectVars(current) }
  const problems: string[] = []
  if (patch === null || patch === undefined) return { vars, problems }
  if (typeof patch !== 'object' || Array.isArray(patch)) {
    return { vars, problems: ['vars must be an object of name → value, e.g. {"slot_environment": "1"}'] }
  }
  for (const [rawKey, raw] of Object.entries(patch as Record<string, unknown>)) {
    const key = rawKey.trim()
    if (raw === null || raw === '') {
      delete vars[key]
      continue
    }
    const problem = projectVarKeyProblem(key)
    if (problem) {
      problems.push(problem)
      continue
    }
    if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
      problems.push(`"${key}" must be text, a number or true/false`)
      continue
    }
    const value = projectVarValue(raw)
    if (value) vars[key] = value
    else delete vars[key]
  }
  if (Object.keys(vars).length > PROJECT_VARS_MAX) problems.push(`a project holds at most ${PROJECT_VARS_MAX} variables`)
  return { vars, problems }
}

export function hasProjectVars(vars: ProjectVars | null | undefined): boolean {
  return !!vars && Object.keys(vars).length > 0
}

// ── The form's rows ─────────────────────────────────────────────────────────
// The create/edit form edits variables as rows, so a half-typed row (a name
// with no value yet) can exist without being a variable.

export interface ProjectVarRow {
  key: string
  value: string
}

export function rowsFromVars(vars: ProjectVars | null | undefined): ProjectVarRow[] {
  return Object.entries(vars ?? {}).map(([key, value]) => ({ key, value }))
}

/** What the rows amount to, and why they can't be saved (a bad or repeated name, a name with no value). Blank rows are ignored. */
export function varsFromRows(rows: ProjectVarRow[]): { vars: ProjectVars; problems: string[] } {
  const vars: ProjectVars = {}
  const problems: string[] = []
  for (const row of rows) {
    const key = row.key.trim()
    const value = projectVarValue(row.value)
    if (!key && !value) continue
    const problem = projectVarKeyProblem(key)
    if (problem) problems.push(problem)
    else if (key in vars) problems.push(`"${key}" is set twice`)
    else if (!value) problems.push(`"${key}" has no value`)
    else vars[key] = value
  }
  if (Object.keys(vars).length > PROJECT_VARS_MAX) problems.push(`a project holds at most ${PROJECT_VARS_MAX} variables`)
  return { vars, problems }
}

/** The PATCH body that turns `before` into `after`: changed and new keys with their value, removed ones as ''. */
export function projectVarsPatch(before: ProjectVars | null | undefined, after: ProjectVars): ProjectVars {
  const patch: ProjectVars = {}
  for (const [key, value] of Object.entries(after)) if ((before ?? {})[key] !== value) patch[key] = value
  for (const key of Object.keys(before ?? {})) if (!(key in after)) patch[key] = ''
  return patch
}

/**
 * The variables the other projects of a codebase already use, most used
 * first, each with the values seen — what the form offers so one codebase's
 * projects spell a variable the same way.
 */
export function knownProjectVars(
  projects: Array<{ id: string; repo?: string; repoPath?: string; vars?: ProjectVars | null }>,
  repoPath: string,
  exceptId = '',
): Array<{ key: string; values: string[] }> {
  if (!repoPath) return []
  const seen = new Map<string, { count: number; values: Map<string, number> }>()
  for (const p of projects) {
    if (p.id === exceptId || (p.repoPath || p.repo || '') !== repoPath) continue
    for (const [key, value] of Object.entries(p.vars ?? {})) {
      const entry = seen.get(key) ?? { count: 0, values: new Map<string, number>() }
      entry.count++
      entry.values.set(value, (entry.values.get(value) ?? 0) + 1)
      seen.set(key, entry)
    }
  }
  return [...seen.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([key, entry]) => ({
      key,
      values: [...entry.values.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v),
    }))
}

// ── Cut, then connect ───────────────────────────────────────────────────────
// Cutting the integration branch is git: jTicket does it, in the main clone,
// and the branch is checked out nowhere. WHERE it gets checked out — which is
// what a variable like slot_environment decides — is the connect session's
// job, following the codebase's worktree guide. So a cut can dispatch that
// session in the same press.

export interface CutConnectPlan {
  /** Whether the cut should dispatch the connect session. */
  dispatch: boolean
  /** Why not, when a connect was wanted; '' otherwise. */
  why: string
}

/**
 * Whether cutting the branch also dispatches the connect session. `asked` is
 * the caller's own word (the card's checkbox, `connect` in the API body);
 * left unsaid, it connects — a cut branch is checked out nowhere, so every
 * cut wants putting somewhere. Only `false` skips it.
 *
 * `linked` (git shows the branch in some worktree already) ends it only for
 * a project with no variables. With variables, being checked out somewhere is
 * not being checked out where they say: the session reads them and the guide
 * and decides (TICK-1307 — five retros found a slot's connect skipped because
 * the branch sat in another worktree).
 */
export function cutConnectPlan(input: { asked: boolean | undefined; hasVars: boolean; hasGuide: boolean; linked: boolean }): CutConnectPlan {
  const wanted = input.asked ?? true
  if (!wanted) return { dispatch: false, why: '' }
  // Adopting a branch that is connected already: nothing to do, and nothing to explain.
  if (input.linked && !input.hasVars) return { dispatch: false, why: '' }
  if (!input.hasGuide) {
    return { dispatch: false, why: 'this codebase has no worktree guide yet — run its worktree kickoff from Codebase settings, then press Connect worktree' }
  }
  return { dispatch: true, why: '' }
}

/**
 * Whether a change of `before` into `after` set or changed the slot variable
 * to a value — the reason to dispatch the connect session (TICK-1307). The
 * slot variable is the one the codebase's worktree guide names (`slotVar`,
 * guideSlotVar in fleetSlots.ts): jTicket gives no variable that meaning
 * itself, so with none named nothing is a slot. Dropped, or the same as
 * `before`, it connects nothing — a slot the project's waiting run was refused
 * is left out of `before` when it is sent again (varsBeforeEdit).
 */
export function slotVarChanged(before: ProjectVars | null | undefined, after: ProjectVars | null | undefined, slotVar: string): boolean {
  const key = slotVar.trim()
  const value = key ? (after?.[key] ?? '').trim() : ''
  return value !== '' && (before?.[key] ?? '').trim() !== value
}
