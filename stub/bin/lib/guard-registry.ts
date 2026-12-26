import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * How `bin/check` finds its plain-node guards: each guard registers
 * itself, and nothing else names it. A module under `bin/lib/` whose name ends
 * `-guard.ts` or `-register.ts` exports one `checkGuard`, and `bin/check` runs
 * every such export in file-name order. A new guard is its own file plus one
 * line in the docs' list of guards, so two tickets that each add a guard touch
 * separate files and separate lines.
 *
 * The other way, every guard an import and a call in `bin/check.ts`, a
 * paragraph in the docs and a name in the callers list of
 * `line-scan-guard.ts`, parallel tickets that each add a guard conflict on all
 * three when they merge, and are merged by hand.
 *
 * A guard module that `bin/check` does not run names where it runs in
 * `NOT_RUN_BY_CHECK`. A name-matched module with neither the export nor an
 * entry fails the check, so a guard cannot be dropped by forgetting its
 * export, and an entry whose module is gone or now exports a guard fails too.
 *
 * Each guard's own file header says what it refuses, why, and what its
 * register keeps. The guard's `run` is the only part `bin/check` calls.
 */

/** What every guard is handed: the checkout under test, and what git tracks in it. */
export interface CheckGuardContext {
  /** The checkout `bin/check` runs from. */
  repoRoot: string
  /** `git ls-files` of that checkout, repo-relative and POSIX-separated. */
  tracked: string[]
}

/** One guard as `bin/check` runs it. */
export interface CheckGuard {
  /** Short name, printed when the guard fails: "Conflict markers", "One migration snapshot". */
  name: string
  /**
   * Throws one message naming every site the guard refuses. May return notes
   * that are not failures (a register entry that can be tightened), which
   * `bin/check` prints as information.
   */
  run: (context: CheckGuardContext) => void | readonly string[]
}

/** The file names a guard module carries. */
export const GUARD_MODULE = /^[a-z0-9-]+-(?:guard|register)\.ts$/

/**
 * Guard modules that export no `checkGuard`, each with where it runs instead.
 * Keyed by file name under `bin/lib/`.
 */
export const NOT_RUN_BY_CHECK: Readonly<Record<string, string>> = {
  'line-scan-guard.ts': 'The skeleton every line-scan guard is built on (`defineLineGuard`). It forbids nothing itself.',
}

/** A guard module as discovery found it. */
export interface GuardModule {
  /** File name under `bin/lib/`. */
  file: string
  /** Its `checkGuard` export, as imported: not yet known to be one. */
  exported: unknown
}

/** Pure. The guard module names in a directory listing, in the order `bin/check` runs them. */
export function guardModuleFiles(names: readonly string[]): string[] {
  return names.filter(name => GUARD_MODULE.test(name)).sort()
}

/** Pure. Whether an export has the shape of a `CheckGuard`. */
export function isCheckGuard(value: unknown): value is CheckGuard {
  if (typeof value !== 'object' || value === null)
    return false
  const { name, run } = value as Record<string, unknown>
  return typeof name === 'string' && name.trim() !== '' && typeof run === 'function'
}

/**
 * Pure. The guards discovery found, in run order, and every problem with the
 * set: a module with no guard and no `NOT_RUN_BY_CHECK` entry, a malformed
 * export, two guards with one name, and an entry that is stale.
 */
export function resolveCheckGuards(
  modules: readonly GuardModule[],
  notRun: Readonly<Record<string, string>> = NOT_RUN_BY_CHECK,
): { guards: { file: string, guard: CheckGuard }[], problems: string[] } {
  const guards: { file: string, guard: CheckGuard }[] = []
  const problems: string[] = []
  const files = new Set(modules.map(module => module.file))
  for (const { file, exported } of modules) {
    const exempt = Object.hasOwn(notRun, file)
    if (exported === undefined) {
      if (!exempt)
        problems.push(`${file} exports no checkGuard. Export one, or name where it runs in NOT_RUN_BY_CHECK.`)
      continue
    }
    if (exempt)
      problems.push(`${file} exports a checkGuard but has a NOT_RUN_BY_CHECK entry. Drop the entry.`)
    if (!isCheckGuard(exported)) {
      problems.push(`${file}: checkGuard needs a non-blank name and a run function.`)
      continue
    }
    guards.push({ file, guard: exported })
  }
  for (const file of Object.keys(notRun)) {
    if (!files.has(file))
      problems.push(`NOT_RUN_BY_CHECK names ${file}, which is not a guard module in bin/lib.`)
  }
  const byName = new Map<string, string[]>()
  for (const { file, guard } of guards)
    byName.set(guard.name, [...(byName.get(guard.name) ?? []), file])
  for (const [name, owners] of byName) {
    if (owners.length > 1)
      problems.push(`Two guards are named "${name}": ${owners.join(', ')}.`)
  }
  return { guards, problems }
}

/** Impure edge. Imports every guard module in `libDir`, in run order. */
export async function importGuardModules(libDir: string): Promise<GuardModule[]> {
  const modules: GuardModule[] = []
  for (const file of guardModuleFiles(fs.readdirSync(libDir))) {
    const module = await import(pathToFileURL(path.join(libDir, file)).href) as Record<string, unknown>
    modules.push({ file, exported: module.checkGuard })
  }
  return modules
}

/** Impure edge for `bin/check`. The guards in `libDir`; throws one message naming every problem with the set. */
export async function loadCheckGuards(libDir: string): Promise<CheckGuard[]> {
  const { guards, problems } = resolveCheckGuards(await importGuardModules(libDir))
  if (problems.length > 0)
    throw new Error(`Guard registry (bin/lib/guard-registry.ts):\n  ${problems.join('\n  ')}`)
  return guards.map(({ guard }) => guard)
}

/** One guard's failure. */
export interface CheckGuardFailure {
  name: string
  message: string
}

/**
 * Runs every guard, not only up to the first that fails, so one run names
 * every rule a change breaks. Returns the notes the guards gave and the
 * failures, in run order.
 */
export function runCheckGuards(
  guards: readonly CheckGuard[],
  context: CheckGuardContext,
): { notes: string[], failures: CheckGuardFailure[] } {
  const notes: string[] = []
  const failures: CheckGuardFailure[] = []
  for (const guard of guards) {
    try {
      notes.push(...(guard.run(context) ?? []))
    }
    catch (err) {
      failures.push({ name: guard.name, message: err instanceof Error ? err.message : String(err) })
    }
  }
  return { notes, failures }
}
