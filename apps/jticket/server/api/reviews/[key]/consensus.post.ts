import { SEVERITIES, type Severity } from '../../../../app/utils/reviewTypes'
import type { ConsensusFinding } from '../../../utils/reviewTickets'

/** A ticket key as people write it (TICK-n, or a shared project's prefix). */
const TICKET_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/

/**
 * The consensus session's hand-back, for a consensus review (jTicket's auto
 * loop). Body: { findings?: ConsensusFinding[], ticketKeys?: string[],
 * considered?: number, kept?: number } — at least one of the two lists.
 *
 * `findings` are the agreed, in-scope findings of a regular pass, each
 * { title, severity, category, file?, line?, description,
 * acceptanceCriteria?, ticketKey? }: the SERVER files them on
 * `consensus.projectKey` (fileConsensusTickets) — a finding matching an open
 * `review:finding` ticket on the project updates that ticket (noting this
 * review) instead of filing a duplicate; `ticketKey` is the session's own
 * match, for the ones only a reader can tell are the same. `ticketKeys` are
 * tickets the session filed itself (an architecture pass's mandatory ones,
 * through /api/import). jReview keeps only the keys — the filed and matched
 * tickets first, then `ticketKeys` — never the findings themselves.
 *
 * Zero tickets is a valid answer: the reviewers agreed on nothing. Flips the
 * review to `ticketed`, which is what the auto loop polls for. Re-POSTing
 * replaces the keys (and its findings match the tickets the first POST filed).
 */
export default defineEventHandler(async (event) => {
  const key = sanitizeReviewKey(getRouterParam(event, 'key'))
  const body = (await readBody(event)) ?? {}
  if (!Array.isArray(body.ticketKeys) && !Array.isArray(body.findings)) {
    throw createError({ statusCode: 400, message: 'body must be { findings: [...] } or { ticketKeys: [...] }' })
  }
  const ticketKeys = [...new Set<string>((Array.isArray(body.ticketKeys) ? body.ticketKeys : []).map((k: unknown) => String(k).trim()))].filter((k) => TICKET_KEY.test(k))
  const findings = parseFindings(body.findings)
  const count = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : undefined)

  const filed: { created: string[]; matched: string[] } = { created: [], matched: [] }
  const review = await updateReview(key, (r) => {
    if (!r.consensus) {
      throw createError({ statusCode: 409, message: `review ${key} is not a consensus review — POST /findings instead${r.agreement ? ' (an agreement review hands back findings; jTicket files them as tickets)' : ''}` })
    }
    if (r.status === 'reviewing') {
      throw createError({ statusCode: 409, message: `review ${key} is still waiting on its reviewers` })
    }
    if (findings && r.pass === 'architecture') {
      throw createError({ statusCode: 400, message: 'an architecture pass files its own tickets (mandatory and advisory) — send ticketKeys' })
    }
    const now = new Date().toISOString()
    let keys = ticketKeys
    if (findings) {
      const filing = fileConsensusTickets(r, findings)
      filed.created = filing.created
      filed.matched = filing.matched
      keys = [...new Set([...filing.byFinding.values(), ...ticketKeys])]
      r.consensus.matched = filing.matched
    } else {
      delete r.consensus.matched
    }
    r.consensus.considered = count(body.considered)
    r.consensus.kept = count(body.kept) ?? (findings ? findings.length : keys.length)
    r.tickets = { projectKey: r.consensus.projectKey, ticketKeys: keys, createdAt: now }
    r.status = 'ticketed'
    r.triage.status = 'done'
    r.triage.error = undefined
    r.triage.doneAt = now
  })
  return {
    key: review.key,
    projectKey: review.tickets!.projectKey,
    ticketKeys: review.tickets!.ticketKeys,
    ...(findings ? { tickets: filed } : {}),
  }
})

/** The hand-back's findings, validated wholesale — null when none were sent. Ids are reassigned f1…fn in the order sent. */
function parseFindings(raw: unknown): ConsensusFinding[] | null {
  if (!Array.isArray(raw)) return null
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const out: ConsensusFinding[] = []
  for (const f of raw) {
    const title = str(f?.title, 200)
    if (!title) throw createError({ statusCode: 400, message: 'every finding needs a title' })
    const description = str(f?.description, 20_000)
    if (!description) throw createError({ statusCode: 400, message: `finding "${title}" has no description — it is the ticket's text, and the implementer reads nothing else` })
    const line = Number(f?.line)
    const ticketKey = str(f?.ticketKey, 40)
    const criteria = (Array.isArray(f?.acceptanceCriteria) ? f.acceptanceCriteria : []).map((c: unknown) => str(c, 500)).filter(Boolean)
    out.push({
      id: `f${out.length + 1}`,
      title,
      severity: SEVERITIES.includes(f?.severity) ? (f.severity as Severity) : 'medium',
      category: str(f?.category, 40).toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'general',
      file: str(f?.file, 300) || undefined,
      line: Number.isInteger(line) && line > 0 ? line : undefined,
      description,
      ...(criteria.length ? { acceptanceCriteria: criteria } : {}),
      ...(f?.scope === 'in' || f?.scope === 'out' ? { scope: f.scope } : {}),
      ...(TICKET_KEY.test(ticketKey) ? { ticketKey } : {}),
    })
  }
  return out
}
