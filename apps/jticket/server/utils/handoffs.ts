// The part of a hand-off that was not typed.
//
// A hand-off that opens with a slash command is typed short, or Claude Code
// collapses it into pasted text and its command never runs
// (app/utils/handoff.ts). When one is still too long — a ticket's own text, an
// override, a review's brief, a global skill's jTicket-specific instructions —
// startClaudeIn (herdr.ts) types its head, with one sentence saying where the
// rest is, and keeps the rest here: one file per session under
// .data/jticket/handoffs/, served at GET /api/handoffs/:id. Nothing else reads
// them; a file is dropped once it is KEEP_DAYS old.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appDataFile } from '@jsuite/data'
import { HANDOFF_TYPED_MAX, skillFallback, splitHandoff, withFallback } from '../../app/utils/handoff'
import { uuidv7 } from './ids'
import { skillFile } from './skillFiles'

const KEEP_DAYS = 30

const dir = () => appDataFile('jticket', 'handoffs')
/** An id as a file name: a session id is a UUID, and nothing else is let through. */
const fileOf = (id: string) => join(dir(), `${id.replace(/[^\w-]/g, '_')}.json`)

export interface StoredHandoff {
  id: string
  /** What was typed into the pane, pointer included. */
  typed: string
  /** What was kept back — the session fetches it. */
  rest: string
  at: string
}

function prune(): void {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000
  for (const name of readdirSync(dir())) {
    const path = join(dir(), name)
    try {
      if (statSync(path).mtimeMs < cutoff) rmSync(path, { force: true })
    } catch { /* gone already */ }
  }
}

/**
 * The prompt as it is typed into a session's pane. One that names a skill gets
 * the sentence saying where that skill's file is (skillFallback); `cwd` is
 * where the session runs, for a skill the codebase carries itself. One that
 * opens with a command and is too long to run as one is cut: the rest is
 * stored under the session's id (or a fresh id when the dispatch gave none)
 * and the typed part ends by naming it. Any other prompt comes back as it was.
 * Storing never fails a dispatch: if the rest can't be kept, the whole prompt
 * is typed, as it was before hand-offs were cut.
 */
export function typedHandoff(prompt: string, sessionId = '', cwd = ''): string {
  const id = sessionId || uuidv7()
  const note = skillFallback(prompt, (name) => skillFile(name, cwd))
  const { typed, rest } = splitHandoff(prompt, id, HANDOFF_TYPED_MAX, note)
  if (!rest) return typed
  try {
    mkdirSync(dir(), { recursive: true })
    const row: StoredHandoff = { id, typed, rest, at: new Date().toISOString() }
    writeFileSync(fileOf(id), `${JSON.stringify(row, null, 2)}\n`)
    prune()
    return typed
  } catch (err) {
    console.error(`[jticket] could not keep the rest of a hand-off (${id}) — typing it whole:`, (err as Error)?.message ?? err)
    return withFallback(prompt, note)
  }
}

/** The stored rest of a hand-off, or null when there is none under that id. */
export function readHandoff(id: string): StoredHandoff | null {
  const path = fileOf(id)
  if (!id || !existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as StoredHandoff
  } catch {
    return null
  }
}
