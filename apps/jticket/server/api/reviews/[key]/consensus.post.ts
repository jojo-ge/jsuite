import { SEVERITIES, type Severity } from '../../../../app/utils/reviewTypes'
import { architectureFindingKind } from '../../../../app/utils/reviewFindings'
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
 * match, for the ones only a reader can tell are the same.
 *
 * An architecture pass sends its findings the same way, each with a `kind`:
 * `mandatory` (its `architecture` findings — AFK `review:architecture` tasks
 * the loop fixes before the regular reviewers run) or `advisory` (its
 * `technical` ones — HITL `review:advisory` tasks, the human's); without one,
 * the category decides (`architecture` → mandatory, anything else advisory).
 * Each is matched against the project's open tickets of its own kind the
 * same way. Advisory tickets are filed but are not the loop's: they stay out
 * of the review's ticket keys. A regular pass's findings carry no kind.
 *
 * `ticketKeys` are tickets the session filed itself (none, these days — the
 * list is kept for a session still on the old skill). jReview keeps only the
 * keys — the filed and matched tickets first, then `ticketKeys` — never the
 * findings themselves.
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
  const count = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : undefined)

  const filed: { created: string[]; matched: string[]; advisory: string[] } = { created: [], matched: [], advisory: [] }
  let sentFindings = false
  const review = await updateReview(key, (r) => {
    if (!r.consensus) {
      throw createError({ statusCode: 409, message: `review ${key} is not a consensus review — POST /findings instead${r.agreement ? ' (an agreement review hands back findings; jTicket files them as tickets)' : ''}` })
    }
    if (r.status === 'reviewing') {
      throw createError({ statusCode: 409, message: `review ${key} is still waiting on its reviewers` })
    }
    const findings = parseFindings(body.findings, r.pass === 'architecture')
    const now = new Date().toISOString()
    let keys = ticketKeys
    if (findings) {
      sentFindings = true
      const filing = fileConsensusTickets(r, findings)
      filed.created = filing.created
      filed.matched = filing.matched
      filed.advisory = filing.advisory
      keys = [...new Set([...filing.forLoop, ...ticketKeys])]
      r.consensus.matched = filing.matched.filter((k) => filing.forLoop.includes(k))
    } else {
      delete r.consensus.matched
    }
    r.consensus.considered = count(body.considered)
    r.consensus.kept = count(body.kept) ?? (findings ? findings.filter((f) => f.kind !== 'advisory').length : keys.length)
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
    ...(sentFindings ? { tickets: filed } : {}),
  }
})

/**
 * The hand-back's findings, validated wholesale — null when none were sent.
 * Ids are reassigned f1…fn in the order sent. An architecture pass's each
 * get a kind (sent, else read off the category — architectureFindingKind); a
 * regular pass's may carry none.
 */
function parseFindings(raw: unknown, architecture: boolean): ConsensusFinding[] | null {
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
    const category = str(f?.category, 40).toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'general'
    const kind = architectureFindingKind(f?.kind, category)
    if (architecture && !kind) {
      throw createError({ statusCode: 400, message: `finding "${title}" has kind "${String(f?.kind)}" — an architecture pass's findings are mandatory or advisory` })
    }
    if (!architecture && f?.kind !== undefined && f?.kind !== null && f?.kind !== '') {
      throw createError({ statusCode: 400, message: `finding "${title}" has a kind — only an architecture pass's findings are mandatory or advisory` })
    }
    out.push({
      id: `f${out.length + 1}`,
      title,
      severity: SEVERITIES.includes(f?.severity) ? (f.severity as Severity) : 'medium',
      category,
      file: str(f?.file, 300) || undefined,
      line: Number.isInteger(line) && line > 0 ? line : undefined,
      description,
      ...(criteria.length ? { acceptanceCriteria: criteria } : {}),
      ...(f?.scope === 'in' || f?.scope === 'out' ? { scope: f.scope } : {}),
      ...(TICKET_KEY.test(ticketKey) ? { ticketKey } : {}),
      ...(architecture && kind ? { kind } : {}),
    })
  }
  return out
}
