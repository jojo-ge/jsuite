import { backlogHoldsNothing } from '../../../app/utils/backlog'
import { withFollowUpLabel } from '../../../app/utils/researchTickets'
import { ticketListProblem } from '../../../app/utils/ticketFields'

export default defineEventHandler(async (event) => {
  const body = await readBody<Partial<Ticket>>(event)
  if (!body?.title?.trim()) {
    throw createError({ statusCode: 400, statusMessage: 'title is required' })
  }
  const badList = ticketListProblem(body)
  if (badList) throw createError({ statusCode: 400, statusMessage: badList })
  const store = loadStore()

  // Resolve the project ref (id or key) if provided: `projectId`, or its alias
  // `project`. Both may be sent only when they name the same project.
  let projectId: string | null = null
  let share: ProjectShare | null = null
  const resolveProject = (ref: unknown) => {
    const found = findByRef(store.projects, ref)
    if (!found) throw createError({ statusCode: 400, statusMessage: `unknown project: ${ref}` })
    return found
  }
  const sentProjects = [body.projectId, (body as { project?: unknown }).project].filter(Boolean).map(resolveProject)
  if (sentProjects.some((p) => p.id !== sentProjects[0]!.id)) {
    throw createError({ statusCode: 400, statusMessage: `project and projectId name different projects: ${sentProjects.map((p) => p.key).join(', ')}` })
  }
  // A follow-up research ticket (researchTickets.ts) is filed on its parent's
  // project: sent without a project, it takes the parent's.
  const followUpRef = (body as { followUpOf?: unknown }).followUpOf
  let project = sentProjects[0]
  if (!project && typeof followUpRef === 'string' && followUpRef.trim()) {
    const parentProject = findByRef(store.tickets, followUpRef.trim())?.projectId
    if (parentProject) project = resolveProject(parentProject)
  }
  if (project) {
    const refused = backlogHoldsNothing(project)
    if (refused) throw createError({ statusCode: 409, statusMessage: refused })
    projectId = project.id
    share = project.share
  }

  // Resolve blockedBy refs (ids or keys) to ticket ids.
  const blockedBy = resolveTicketRefs(store, body.blockedBy ?? [])
  // A ticket-plan draft: the build node it is planned for (ticketPlan.ts) — checked, 400 when it has nowhere to go.
  const plannedFor = resolvePlannedFor(store, projectId, body.plannedFor)
  // A follow-up: checked against its parent (same research project), 400 otherwise.
  const followUpOf = resolveFollowUpOf(store, projectId, followUpRef)

  // Type + tags: a legacy 'AFK' | 'HITL' type or wayfinder:<sub-type> label is
  // folded in; no type at all takes what the labels or project mode imply.
  const labels = cleanLabels(body.labels)
  const mode = store.projects.find((p) => p.id === projectId)?.mode
  const normal = normalizeTicketKind({ type: body.type, labels }, defaultTicketType(labels, mode))
  // A follow-up is research, whatever type was sent, and says so in its labels.
  const kind = followUpOf ? { type: 'research' as const, labels: withFollowUpLabel(normal.labels) } : normal

  const ts = now()
  const status = isStatus(body.status) ? body.status : 'todo'
  const ticket: Ticket = {
    id: newId('tick'),
    // Shared projects mint under the shared key with the side's parity
    // (identical keys on both machines); everything else takes the next TICK.
    key: share
      ? sharedTicketKey(share, store.tickets.filter((t) => t.projectId === projectId))
      : nextKey(store, 'ticket'),
    title: body.title.trim(),
    description: body.description?.trim() ?? '',
    acceptanceCriteria: (body.acceptanceCriteria ?? []).map((s) => String(s).trim()).filter(Boolean),
    type: kind.type,
    status,
    projectId,
    assignee: typeof body.assignee === 'string' ? body.assignee.trim() : '',
    labels: kind.labels,
    resolution: typeof body.resolution === 'string' ? body.resolution.trim() : '',
    blockedBy,
    comments: [],
    branch: typeof body.branch === 'string' && isSafeRef(body.branch.trim()) ? body.branch.trim() : '',
    // A ticket's own hand-off text is inert until promptMode says how to use it.
    prompt: cleanPromptText(body.prompt),
    promptMode: coercePromptMode(body.promptMode),
    // Created straight into a finished status (an already-finished ticket being
    // recorded) counts as finishing now.
    completedAt: isFinishedStatus(status) ? ts : null,
    pickedUpAt: null,
    ...entityOwnership(share),
    transfer: '',
    transferAt: '',
    plannedFor,
    findingsDoc: null,
    followUpOf,
    decisionDoc: null,
    createdAt: ts,
    updatedAt: ts,
  }
  // A research ticket created finished has no findings document yet: refused (409) by the findings gate.
  await assertResearchCanFinish(store, ticket, null)
  // So is a plan's Figure-out ticket created finished: it has no decision doc yet.
  await assertDecisionCanFinish(store, ticket, null)
  store.tickets.push(ticket)
  saveStore(store)
  setResponseStatus(event, 201)
  return ticket
})
