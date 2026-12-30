#!/usr/bin/env node
// link-retro-findings — a one-time step (TICK-2067): puts the retro findings of
// 2026-12-29 right. Each finding that a ticket already covers goes on that
// ticket's list, under the codebase that owns its fix, and RF-3 is dismissed.
// The table is DOC-414, Decision 4.
//
//   node apps/jticket/scripts/link-retro-findings.ts --dry-run    print what it would do, write nothing
//   node apps/jticket/scripts/link-retro-findings.ts              do it
//
// It talks to the jTicket at $JTICKET_URL (default http://localhost:43000)
// through the calls the Retros page and sessions use, and reads every ticket and
// finding from that store before it writes. A ticket merged into another ("[merged into
// TICK-n]" in its title) stands for the one that stays. A row whose ticket is
// gone or on no project is skipped; a finding that is gone, or that another
// ticket holds by now, is left alone. Links a ticket has are kept, so a second
// run changes nothing, and one after a failure part way does the rest. A dry
// run can't tell what jTicket itself would refuse (a finding whose new owner
// has the same one, unfixed): the real run names that.
//
// Exit 0: every row holds. Exit 1: something was skipped, and the output names
// it. Exit 2: bad usage, or it failed (no jTicket, one from before findings had
// owners).
//
// Plain node (≥ 23.6 strips the types).
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { RetroFindingView } from '../app/utils/retroBacklog'

export interface LinkRow {
  ticket: string
  findings: string[]
  /** The codebase that must make the fix, by slug. */
  owner: string
}

const JSUITE = 'jojo-ge/jsuite'
const TNT = 'jojo-ge/tnt'

/** DOC-414, Decision 4. */
export const LINKS: readonly LinkRow[] = [
  { ticket: 'TICK-1846', findings: ['RF-1', 'RF-16', 'RF-22'], owner: JSUITE },
  { ticket: 'TICK-1848', findings: ['RF-21', 'RF-28', 'RF-36', 'RF-39', 'RF-45'], owner: JSUITE },
  { ticket: 'TICK-1849', findings: ['RF-32'], owner: JSUITE },
  { ticket: 'TICK-1851', findings: ['RF-8', 'RF-37', 'RF-44', 'RF-46'], owner: JSUITE },
  { ticket: 'TICK-1853', findings: ['RF-10', 'RF-17', 'RF-30'], owner: JSUITE },
  { ticket: 'TICK-1860', findings: ['RF-7', 'RF-12', 'RF-23', 'RF-34'], owner: JSUITE },
  { ticket: 'TICK-1862', findings: ['RF-11', 'RF-42'], owner: JSUITE },
  { ticket: 'TICK-1878', findings: ['RF-6', 'RF-40'], owner: TNT },
  { ticket: 'TICK-1882', findings: ['RF-15', 'RF-29'], owner: TNT },
  { ticket: 'TICK-1883', findings: ['RF-14', 'RF-25'], owner: TNT },
  { ticket: 'TICK-1889', findings: ['RF-4', 'RF-19', 'RF-20'], owner: TNT },
  { ticket: 'TICK-1893', findings: ['RF-27'], owner: TNT },
]
/** Fixed in jSuite already, by no ticket of the table. */
export const DISMISS = 'RF-3'

type Fetch = (url: string, init?: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

interface TicketRead {
  key: string
  title: string
  status: string
  projectId: string | null
  retroFindings?: string[]
}

export interface LinkOptions {
  base: string
  dryRun: boolean
  fetchFn?: Fetch
  print?: (line: string) => void
}

/** A change jTicket refused: what it was for is skipped, the rest goes on. */
class Refused extends Error {}

/** Run the step against the jTicket at `base`: 0 when every row holds, 1 when something was skipped. Throws when it can't run. */
export async function linkRetroFindings({ base, dryRun, fetchFn = fetch, print = console.log }: LinkOptions): Promise<0 | 1> {
  const root = base.replace(/\/+$/, '')
  const call = async (path: string, patch?: object): Promise<{ status: number; body: unknown }> => {
    const res = await fetchFn(`${root}${path}`, patch && { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
    const body = (await res.json().catch(() => null)) as { statusMessage?: string } | null
    if (patch && !res.ok) throw new Refused(body?.statusMessage || `jTicket answered ${res.status}`)
    return { status: res.status, body: res.ok ? body : null }
  }
  const read = async <T>(path: string): Promise<T> => {
    const { status, body } = await call(path)
    if (!body) throw new Error(`GET ${path} answered ${status}`)
    return body as T
  }

  const projects = await read<Array<{ id: string; key: string }>>('/api/projects')
  if (!projects.length) throw new Error('this jTicket has no projects')
  // Any project's list is the whole backlog, whoever owns each finding; whole entries, for `dismissedAt`.
  const readBacklog = () =>
    read<{ findings: RetroFindingView[]; codebases?: Array<{ path: string; slug: string }> }>(`/api/retros?project=${projects[0]!.key}&all=1&full=1`)
  const { findings, codebases } = await readBacklog()
  if (!codebases) throw new Error('this jTicket runs the code from before findings had owners — restart it on the build of PROJ-214 first')
  const byKey = new Map(findings.map((f) => [f.key, f]))
  const nameOf = (path: string) => codebases.find((c) => c.path === path)?.slug || path

  /** The ticket a row names, or the one it was merged into — or why there is none to link to. */
  async function ticketThatStays(ref: string): Promise<{ ticket: TicketRead; via: string[] } | string> {
    const via: string[] = []
    for (let key = ref; ; ) {
      const { status, body } = await call(`/api/tickets/${key}`)
      const from = via.length ? ` (${via.join(', ')} was merged into it)` : ''
      if (status === 404) return `${key} is gone${from}`
      if (!body) throw new Error(`GET /api/tickets/${key} answered ${status}`)
      const ticket = body as TicketRead
      const into = ticket.title.match(/^\[merged into (TICK-\d+)\]/i)?.[1]?.toUpperCase()
      if (!into) return ticket.projectId ? { ticket, via } : `${key} has no project${from}`
      via.push(key)
      if (via.includes(into)) return `${via.join(', ')} are merged into each other`
      key = into
    }
  }

  let skipped = 0
  const counts = { owners: 0, links: 0, dismissed: 0 }
  const skip = (line: string) => {
    skipped++
    print(line)
  }
  /** Make a change, or on a dry run only count it as made; false when jTicket refused it, which is then named. */
  const change = async (path: string, patch: object, what: string): Promise<boolean> => {
    try {
      if (!dryRun) await call(path, patch)
      return true
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      skip(`  SKIPPED  ${what}: ${err.message}`)
      return false
    }
  }

  print(`${dryRun ? 'Dry run' : 'Linking retro findings'} on ${root}`)
  /** Findings that no longer read open with no ticket — what a dry run's last line leaves out. */
  const settled = new Set<string>()
  const rows: Array<{ row: LinkRow; found: Awaited<ReturnType<typeof ticketThatStays>> }> = []
  for (const row of LINKS) rows.push({ row, found: await ticketThatStays(row.ticket) })
  /** Each ticket's list as the rows so far leave it: two rows can come to one ticket. */
  const lists = new Map<string, string[]>()
  for (const { row, found } of rows) {
    if (typeof found === 'string') {
      skip(`${row.ticket}  SKIPPED: ${found}. Not linked: ${row.findings.join(', ')}`)
      continue
    }
    const { ticket, via } = found
    print(`${ticket.key} (${ticket.status}, ${projects.find((p) => p.id === ticket.projectId)?.key ?? ticket.projectId})${via.length ? `, the ticket that stays: ${via.join(', ')} was merged into it` : ''}`)
    const owner = codebases.find((c) => c.slug === row.owner)
    if (!owner) {
      skip(`  SKIPPED  ${row.findings.join(', ')}: this jTicket knows no codebase ${row.owner}`)
      continue
    }
    const list = lists.get(ticket.key) ?? ticket.retroFindings ?? []
    const covered: string[] = []
    for (const key of row.findings) {
      const f = byKey.get(key)
      if (!f) {
        skip(`  SKIPPED  ${key}: no such finding`)
        continue
      }
      if (f.ticketNow && ![ticket.key, ...via].includes(f.ticketNow.key)) {
        skip(`  SKIPPED  ${key}: ${f.ticketNow.key} holds it now (${f.status})`)
        continue
      }
      // The owner first: once the finding is on an open ticket's list it can't change.
      if (f.owner !== owner.path) {
        if (!(await change(`/api/retros/${key}`, { owner: owner.path }, `${key} to ${row.owner}`))) continue
        print(`  owner  ${key}: ${nameOf(f.owner)} -> ${row.owner}`)
        counts.owners++
      }
      covered.push(key)
    }
    const added = covered.filter((k) => !list.includes(k))
    const next = [...list, ...added]
    if (added.length) {
      if (!(await change(`/api/tickets/${ticket.key}`, { retroFindings: next }, `linking ${added.join(', ')}`))) continue
      for (const key of added) print(`  link   ${key} -> ${ticket.key}${byKey.get(key)?.dismissedAt ? ' (it was dismissed)' : ''}`)
      counts.links += added.length
    }
    lists.set(ticket.key, next)
    for (const key of covered) settled.add(key)
    const kept = next.filter((k) => !row.findings.includes(k))
    if (kept.length) print(`  keeps  ${kept.join(', ')}`)
    if (covered.length && !added.length) print(`  linked already: ${covered.join(', ')}`)
  }

  const toDismiss = byKey.get(DISMISS)
  if (!toDismiss) skip(`${DISMISS}  SKIPPED: no such finding`)
  else if (toDismiss.ticketNow) skip(`${DISMISS}  SKIPPED: ${toDismiss.ticketNow.key} holds it now (${toDismiss.status})`)
  else if (toDismiss.dismissedAt) print(`${DISMISS}  dismissed already`)
  else if (await change(`/api/retros/${DISMISS}`, { dismissed: true }, `dismissing ${DISMISS}`)) {
    print(`${DISMISS}  dismiss`)
    counts.dismissed++
    settled.add(DISMISS)
  }

  const total = counts.owners + counts.links + counts.dismissed
  const tally = `${counts.owners} owners changed, ${counts.links} findings linked, ${counts.dismissed} dismissed`
  print(!total ? 'No change.' : dryRun ? `Would be: ${tally}. Nothing was written.` : `Done: ${tally}.`)
  const after = dryRun ? findings.filter((f) => !settled.has(f.key)) : (await readBacklog()).findings
  const open = after.filter((f) => f.status === 'open').map((f) => `${f.key} (${nameOf(f.owner)})`)
  print(`Open with no ticket${dryRun ? ' after it' : ''}: ${open.join(', ') || 'none'}`)
  if (skipped) print(`${skipped} skipped, named above.`)
  return skipped ? 1 : 0
}

async function main(argv: string[]): Promise<number> {
  // Anything but the one flag is refused: a mistyped --dry-run must not write.
  if (argv.length > 1 || (argv.length && argv[0] !== '--dry-run')) {
    console.error('usage: link-retro-findings.ts [--dry-run]')
    return 2
  }
  const base = process.env.JTICKET_URL || 'http://localhost:43000'
  try {
    return await linkRetroFindings({ base, dryRun: argv.length === 1 })
  } catch (err) {
    console.error(`FAIL: ${base}: ${err instanceof Error ? err.message : String(err)}`)
    return 2
  }
}

const invoked = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : ''
if (invoked === import.meta.url) process.exitCode = await main(process.argv.slice(2))
