// A codebase's verification rules: their shape, and what Codebase settings
// saves and the store coerces. Kept apart from verification.ts (the matching)
// so the store's import graph stays free of the transcript reader.
import { commandFamilies } from './shellLine'

export type VerificationCategory = 'test' | 'e2e' | 'lint' | 'typecheck' | 'guards' | 'build'
export const VERIFICATION_CATEGORIES: VerificationCategory[] = ['test', 'e2e', 'lint', 'typecheck', 'guards', 'build']

export interface VerificationRule {
  id: string
  category: VerificationCategory
  /**
   * A regex source matched (case-insensitive) against each command the line
   * invokes (see `invocationsOf`), quoted strings and redirects blanked. A
   * default rule must match at the program word (or its subcommand); a
   * codebase's own rule may match anywhere in the invocation.
   */
  pattern: string
}

const MAX_RULES = 50
const MAX_PATTERN = 400

/** Keep only well-formed rules: a known category, a non-empty pattern that compiles, a short id. */
export function cleanVerificationRules(raw: unknown): VerificationRule[] {
  if (!Array.isArray(raw)) return []
  const out: VerificationRule[] = []
  for (const r of raw.slice(0, MAX_RULES)) {
    if (!r || typeof r !== 'object') continue
    const category = (r as any).category
    const pattern = typeof (r as any).pattern === 'string' ? (r as any).pattern.trim().slice(0, MAX_PATTERN) : ''
    if (!VERIFICATION_CATEGORIES.includes(category) || !pattern) continue
    try {
      new RegExp(pattern, 'i')
    } catch {
      continue
    }
    const id = typeof (r as any).id === 'string' && (r as any).id.trim() ? (r as any).id.trim().slice(0, 60) : `codebase-${out.length + 1}`
    out.push({ id, category, pattern })
  }
  return out
}

/**
 * The commands a codebase requires whole before every PR, auto run or not
 * (`./tnt test-unit`): kept when they are text that runs something, once per
 * command however it is written. Gate health counts none of their whole runs
 * as wasted for being whole.
 */
export function cleanRequiredCommands(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out = new Map<string, string>()
  for (const c of raw.slice(0, MAX_RULES)) {
    const command = typeof c === 'string' ? c.trim().slice(0, MAX_PATTERN) : ''
    const family = commandFamilies(command).join(' && ')
    if (family && !out.has(family)) out.set(family, command)
  }
  return [...out.values()]
}
