// Where a skill's SKILL.md is on this machine — what a dispatched prompt names
// so a session whose slash command did not run can still read its skill
// (skillFallback in app/utils/handoff.ts).
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { suiteRoot } from '@jsuite/data'

/** The skill folders of the suite, in SKILLS_MANIFEST's order (`./jsuite`). */
const SUITE_SKILLS = ['.claude/skills', 'apps/jticket/.claude/skills']

/**
 * The absolute path of a skill's SKILL.md, or null when there is none. The
 * installed copy first — it is the one `/name` runs, over a codebase's own of
 * the same name — then this checkout's, for a machine where `jsuite setup` has
 * not linked it, then the one the codebase at `cwd` carries.
 */
export function skillFile(name: string, cwd = ''): string | null {
  if (!/^[\w-]+$/.test(name)) return null
  const dirs = [
    join(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude'), 'skills'),
    ...SUITE_SKILLS.map((dir) => join(suiteRoot(), dir)),
    ...(cwd ? [join(cwd, '.claude/skills')] : []),
  ]
  return dirs.map((dir) => join(dir, name, 'SKILL.md')).find((path) => existsSync(path)) ?? null
}
