import { SEVERITIES, type Severity } from '../../../../app/utils/reviewTypes'
import { architectureFindingKind, cleanOtherFiles, cleanSlots, filedUndecided, mergeUndecided, parseOperatorQuestion, parseUndecided, undecidedSummary } from '../../../../app/utils/reviewFindings'
import type { ConsensusFinding } from '../../../utils/reviewTickets'

/** A ticket key as people write it (TICK-n, or a shared project's prefix). */
const TICKET_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/

/**
 * The consensus session's hand-back, for a consensus review (jTicket's auto
 * loop). Body: { findings?: ConsensusFinding[], ticketKeys?: string[],
 * considered?: number, kept?: number } — at least one of the two lists.
 *
 * `findings` are the agreed, in-scope findings of a regular pass, each
 * { title, severity, category, file?, line?, otherFiles?, description,
 * acceptanceCriteria?, ticketKey?, kind?, question? }: the SERVER files them on
 * `consensus.projectKey` (fileConsensusTickets) — a finding matching an open
 * `review:finding` ticket on the project updates that ticket (noting this
 * review) instead of filing a duplicate; `ticketKey` is the session's own
 * match, for the ones only a reader can tell are the same. `otherFiles` are
 * the files its fix changes besides `file`: two fix tickets that share any
 * path run one after another. With no criteria sent, the category picks one
 * (findingAcceptance).
 *
 * A finding that only the operator can decide is sent with `kind: 'question'`
 * and `question: { ask, answers: [{ answer, changes }, …] }` (two answers or
 * more): filed as a HITL `review:question` decision, which nothing dispatches.
 *
 * An architecture pass sends its findings the same way, each with a `kind`:
 * `mandatory` (its `architecture` findings, and a proven bug — AFK `review:architecture` tasks
 * the loop fixes before the regular reviewers run) or `advisory` (its
 * `technical` ones — HITL `review:advisory` tasks, the human's); without one,
 * the category decides (`architecture` → mandatory, anything else advisory).
 * Each is matched against the project's open tickets of its own kind the
 * same way. Advisory tickets are filed but are not the loop's: they stay out
 * of the review's ticket keys. A regular pass's findings carry no kind but
 * `question`.
 *
 * A finding that lost the vote and that a prover proved comes in `findings`
 * too, with `proof` (the prover's evidence, one line) and `reviewers` (the
 * slots that raised it): it is filed like an agreed one, with the
 * `review:proved` label, and its ticket record keeps the proof.
 *
 * `undecided` is the record of the other findings that lost the vote:
 * [{ title, severity, category?, file?, line?, reviewers, fate, note,
 * ticketKey? }], fate `deferred` (a prover could not settle it; `ticketKey`
 * is the Pre-deploy ticket the session filed), `refuted`, `recorded` (a
 * `medium`, no ticket) or `proved` (one the session filed itself, out of
 * scope). The review keeps the list with the proved findings of `findings`
 * added (`review.undecided`). A re-POST replaces it.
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

  const filed: { created: string[]; matched: string[]; advisory: string[]; byFinding: Map<string, string> } = { created: [], matched: [], advisory: [], byFinding: new Map() }
  let sentFindings = false
  const review = await updateReview(key, (r) => {
    if (!r.consensus) {
      throw createError({ statusCode: 409, message: `review ${key} is not a consensus review — POST /findings instead${r.agreement ? ' (an agreement review hands back findings; jTicket files them as tickets)' : ''}` })
    }
    if (r.status === 'reviewing') {
      throw createError({ statusCode: 409, message: `review ${key} is still waiting on its reviewers` })
    }
    const findings = parseFindings(body.findings, r.pass === 'architecture', r.reviewers.length)
    const now = new Date().toISOString()
    let keys = ticketKeys
    if (findings) {
      sentFindings = true
      const filing = fileConsensusTickets(r, findings)
      filed.created = filing.created
      filed.matched = filing.matched
      filed.advisory = filing.advisory
      filed.byFinding = filing.byFinding
      keys = [...new Set([...filing.forLoop, ...ticketKeys])]
      r.consensus.matched = filing.matched.filter((k) => filing.forLoop.includes(k))
    } else {
      delete r.consensus.matched
    }
    const proved = (findings ?? []).filter((f) => f.proof).map((f) => filedUndecided(f, 'proved', f.proof!, filed.byFinding.get(f.id)))
    const undecided = mergeUndecided(parseUndecided(body.undecided, r.reviewers.length), proved)
    if (undecided.length) r.undecided = undecided
    else delete r.undecided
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
    ...(sentFindings ? { tickets: { created: filed.created, matched: filed.matched, advisory: filed.advisory } } : {}),
    ...(review.undecided?.length ? { undecided: undecidedSummary(review.undecided) } : {}),
  }
})

/**
 * The hand-back's findings, validated wholesale — null when none were sent.
 * Ids are reassigned f1…fn in the order sent. An architecture pass's each
 * get a kind (sent, else read off the category — architectureFindingKind); a
 * regular pass's may carry none but `question`. `slots` is the review's reviewer count, for
 * the `reviewers` of a proved finding.
 */
function parseFindings(raw: unknown, architecture: boolean, slots: number): ConsensusFinding[] | null {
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
    // A finding that lost the vote and was proved: the proof is its ticket's verification.
    const proof = str(f?.proof, 500)
    const reviewers = cleanSlots(f?.reviewers, slots)
    if (architecture && proof) {
      throw createError({ statusCode: 400, message: `finding "${title}" has a proof — an architecture pass has one reviewer and no vote to lose` })
    }
    if (architecture && !kind) {
      throw createError({ statusCode: 400, message: `finding "${title}" has kind "${String(f?.kind)}" — an architecture pass's findings are mandatory or advisory` })
    }
    const asks = !architecture && f?.kind === 'question'
    if (!architecture && !asks && f?.kind !== undefined && f?.kind !== null && f?.kind !== '') {
      throw createError({ statusCode: 400, message: `finding "${title}" has kind "${String(f.kind)}" — a regular pass's findings carry none but "question"; only an architecture pass's are mandatory or advisory` })
    }
    const question = asks ? parseOperatorQuestion(f?.question) : null
    if (asks && !question) {
      throw createError({ statusCode: 400, message: `finding "${title}" is a question for the operator — send question: { ask, answers: [{ answer, changes }, { answer, changes }] }, two answers or more, each with what it changes` })
    }
    const file = str(f?.file, 300) || undefined
    const otherFiles = cleanOtherFiles(f?.otherFiles, file)
    out.push({
      id: `f${out.length + 1}`,
      title,
      severity: SEVERITIES.includes(f?.severity) ? (f.severity as Severity) : 'medium',
      category,
      file,
      line: Number.isInteger(line) && line > 0 ? line : undefined,
      ...(otherFiles.length ? { otherFiles } : {}),
      description,
      ...(criteria.length ? { acceptanceCriteria: criteria } : {}),
      ...(f?.scope === 'in' || f?.scope === 'out' ? { scope: f.scope } : {}),
      ...(TICKET_KEY.test(ticketKey) ? { ticketKey } : {}),
      ...(architecture && kind ? { kind } : {}),
      ...(question ? { kind: 'question' as const, question } : {}),
      ...(reviewers.length ? { reviewers } : {}),
      ...(proof ? { proof, verdict: 'confirmed' as const, verification: proof } : {}),
    })
  }
  return out
}
