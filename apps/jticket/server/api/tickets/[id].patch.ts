import { backlogHoldsNothing } from '../../../app/utils/backlog'
import { followUpPatchKind } from '../../../app/utils/researchTickets'
import { ticketListProblem } from '../../../app/utils/ticketFields'
import { assertContractCanFinish } from '../../utils/contractGate'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody<Partial<Ticket>>(event)
  const store = loadStore()
  const ticket = findByRef(store.tickets, id)
  if (!ticket) throw createError({ statusCode: 404, statusMessage: 'ticket not found' })

  // The peer's half of a shared project is read-only here — sync is the only
  // writer. Refused at the API, not just hidden in the UI.
  const project = store.projects.find((p) => p.id === ticket.projectId)
  // A ticket mid-transfer is frozen on both machines until the transferee
  // accepts or declines (spec DOC-30). Checked before the peer guard: the
  // transferor's pending copy is peer-owned too, and "frozen" is why.
  const frozen = transferFreezeError(ticket, project?.share)
  if (frozen) throw createError({ statusCode: 409, statusMessage: frozen })
  const refused = peerWriteError(ticket, project?.share)
  if (refused) throw createError({ statusCode: 403, statusMessage: refused })

  // Before any field is written: the loaded store is the live one.
  const badList = ticketListProblem(body)
  if (badList) throw createError({ statusCode: 400, statusMessage: badList })
  const badLinks = body.retroFindings === undefined ? '' : retroLinksProblem(store, body.retroFindings)
  if (badLinks) throw createError({ statusCode: 400, statusMessage: badLinks })

  // What the ticket was before this write — the findings gate reads whether it is finishing.
  const before = { status: ticket.status, projectId: ticket.projectId }

  if (body.title !== undefined) ticket.title = body.title.trim()
  if (body.description !== undefined) ticket.description = body.description.trim()
  if (body.acceptanceCriteria !== undefined) {
    ticket.acceptanceCriteria = body.acceptanceCriteria.map((s) => String(s).trim()).filter(Boolean)
  }
  if (body.status !== undefined && isStatus(body.status)) {
    // Stamp/clear the completion time alongside the status — never from the body.
    ticket.completedAt = stampCompletion(ticket, body.status, now())
    ticket.status = body.status
  }
  // Free-form assignee; pass '' (or null) to unassign. LLMs self-assign by name.
  if (body.assignee !== undefined) ticket.assignee = typeof body.assignee === 'string' ? body.assignee.trim() : ''
  // Type and tags are normalized together (ticketTypes.ts). A legacy
  // 'AFK' | 'HITL' type sets the agency tag and keeps the current type;
  // labels sent without an agency tag keep AFK/HITL as it was.
  if (body.type !== undefined || body.labels !== undefined) {
    const rawType: unknown = body.type
    let labels = body.labels !== undefined ? cleanLabels(body.labels) : ticket.labels
    if (rawType === 'AFK' || rawType === 'HITL') labels = labels.filter((l) => l !== 'afk' && l !== 'hitl')
    else if (!labels.includes('afk') && !labels.includes('hitl')) labels = [...labels, ...ticket.labels.filter((l) => l === 'hitl')]
    const kind = normalizeTicketKind({ type: rawType, labels }, ticket.type)
    ticket.type = kind.type
    ticket.labels = kind.labels
  }
  // The answer the ticket landed on. Pass '' to clear.
  if (body.resolution !== undefined) ticket.resolution = typeof body.resolution === 'string' ? body.resolution.trim() : ''
  // The ticket's work branch — usually set by POST /api/tickets/:id/branch,
  // but adoptable by hand. Pass '' to clear.
  if (body.branch !== undefined) {
    const branch = typeof body.branch === 'string' ? body.branch.trim() : ''
    if (branch && !isSafeRef(branch)) throw createError({ statusCode: 400, statusMessage: `not a usable branch name: ${branch}` })
    ticket.branch = branch
  }

  // This ticket's own hand-off text, and whether it appends to or replaces the
  // prompt its project resolves to. The two are independent: emptying the text
  // leaves the mode alone, and setting the mode to '' keeps the draft.
  if (body.prompt !== undefined) ticket.prompt = cleanPromptText(body.prompt)
  if (body.promptMode !== undefined) ticket.promptMode = coercePromptMode(body.promptMode)

  const fromProject = ticket.projectId
  if (body.projectId !== undefined) {
    let target: Project | null = null
    if (body.projectId !== null && body.projectId !== '') {
      target = findByRef(store.projects, body.projectId) ?? null
      if (!target) throw createError({ statusCode: 400, statusMessage: `unknown project: ${body.projectId}` })
      const holdsNothing = backlogHoldsNothing(target)
      if (holdsNothing) throw createError({ statusCode: 409, statusMessage: holdsNothing })
    }
    // An actual move across the share boundary would smuggle in an unstamped,
    // non-parity entity — see projectMoveError. Same-project no-ops pass.
    if ((target?.id ?? null) !== ticket.projectId) {
      const moveRefused = projectMoveError(project?.share, target?.share)
      if (moveRefused) throw createError({ statusCode: 403, statusMessage: moveRefused })
    }
    ticket.projectId = target?.id ?? null
  }

  // A ticket-plan draft's build node (app/utils/ticketPlan.ts): moved to
  // another build with plannedFor, made a plain ticket with null. A draft
  // moved out of its plan by hand stops being one — the move is the human
  // approving that one ticket.
  if (body.plannedFor !== undefined) ticket.plannedFor = resolvePlannedFor(store, ticket.projectId, body.plannedFor)
  else if (ticket.plannedFor && ticket.projectId !== fromProject) ticket.plannedFor = null

  // A research ticket's findings document (researchTickets.ts): the DOC its
  // /jresearch session published on this project, tagged `research`; null clears.
  const patch = body as { findingsDoc?: unknown; followUpOf?: unknown; decisionDoc?: unknown }
  // Both belong to the research project: a ticket moved out of it leaves them behind, like a draft's plannedFor.
  const moved = ticket.projectId !== fromProject
  if (patch.findingsDoc !== undefined) ticket.findingsDoc = await resolveFindingsDoc(store, ticket, patch.findingsDoc)
  else if (moved) ticket.findingsDoc = null
  // The research ticket this one follows up — same research project; null clears.
  // Setting it makes the ticket research and labels it, as on POST; a PATCH
  // that leaves it alone leaves the type and labels it set alone too.
  const sentFollowUp = patch.followUpOf !== undefined
  const followUpOf = sentFollowUp ? resolveFollowUpOf(store, ticket.projectId, patch.followUpOf, ticket.id) : moved ? null : (ticket.followUpOf ?? null)
  const kind = followUpPatchKind(ticket, ticket.followUpOf, followUpOf, sentFollowUp)
  ticket.type = kind.type
  ticket.labels = kind.labels
  ticket.followUpOf = followUpOf
  // A plan's Figure-out ticket's decision doc (decisionDocs.ts): the DOC its
  // grilling ended in, on this plan and tagged `decision`; null clears. A
  // ticket moved out of the plan leaves it behind.
  if (patch.decisionDoc !== undefined) ticket.decisionDoc = await resolveDecisionDoc(store, ticket, patch.decisionDoc)
  else if (moved) ticket.decisionDoc = null

  if (body.blockedBy !== undefined) {
    // Resolve refs and forbid a ticket blocking itself.
    ticket.blockedBy = resolveTicketRefs(store, body.blockedBy).filter((tid) => tid !== ticket.id)
  }

  // The retro findings this ticket fixes (retroBacklog.ts) — the whole list; one
  // another ticket lists moves here. Read after projectId: a ticket with no project holds none.
  if (body.retroFindings !== undefined) setTicketRetroFindings(store, ticket, body.retroFindings, now())

  // A research ticket finishes only with findings that pass the sources check
  // (findingsGate, researchTickets.ts) — read after every field above, so a
  // PATCH that records the findings doc and marks done in one call passes.
  // 409 before anything is saved; every other mode finishes as before.
  await assertResearchCanFinish(store, ticket, before)
  // A plan's Figure-out ticket finishes only with its decision doc
  // (decisionGate, decisionDocs.ts) — recording it and marking done in one PATCH passes.
  await assertDecisionCanFinish(store, ticket, before)
  // A contract's decisions are closed by settling them, and it is approved only after that (contractGate.ts).
  assertContractCanFinish(store, ticket, before)

  ticket.updatedAt = now()
  saveStore(store)
  return ticket
})
