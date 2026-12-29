// Bulk authoring endpoint for LLM skills (e.g. Matt Pocock's to-tickets).
// Accepts a whole breakdown at once and resolves blocked-by edges by ticket
// TITLE or KEY, so the caller never needs to know generated ids up front.
//
// Body shape:
// {
//   "projects": [{ "title": "...", "description": "..." }],
//   "tickets": [{
//     "title": "...",
//     "description": "...",
//     "acceptanceCriteria": ["...", "..."],
//     "type": "story" | "task" | "bug" | "review" | "verification"
//           | "research" | "decision" | "docs",   // optional — see ticketTypes.ts
//     "labels": ["hitl", "prototype", ...],      // optional — 'afk' unless 'hitl'
//     "project": "<project title or key>",     // optional
//     "blockedBy": ["<ticket title or key>"]   // optional
//   }]
// }
import { backlogHoldsNothing } from '../../app/utils/backlog'
import { importTicketsProblem } from '../../app/utils/ticketFields'

interface ImportProject {
  title: string
  description?: string
  mode?: ProjectMode // 'plan' turns the whole project into a plan (a map + its tickets)
  repo?: string // path to a local clone — wires the project to GitHub
  integrationBranch?: string // branch this project's PRs target
  starred?: boolean
}
interface ImportTicket {
  title: string
  description?: string
  acceptanceCriteria?: string[]
  type?: TicketType
  status?: TicketStatus
  project?: string | null // project title or key
  assignee?: string
  labels?: string[]
  // Legacy shorthand from before ticket types: a wayfinder sub-type
  // (research | prototype | grilling | task), folded into type + tags.
  wayfinderType?: string
  resolution?: string
  blockedBy?: string[]
  // A ticket-plan draft: the build node (graph node id) it is planned for —
  // the ticket's project must be a plan in that graph. Checked: a bad one
  // fails the whole import (400) before anything is created.
  plannedFor?: string | null
}

export default defineEventHandler(async (event) => {
  const body = await readBody<{
    projects?: ImportProject[]
    tickets?: ImportTicket[]
  }>(event)
  // Every project entry names its type (newProjectMode, server/utils/store.ts)
  // — checked for all of them before anything is created, so a refused
  // import makes nothing.
  const modes = new Map<ImportProject, ProjectMode>()
  for (const p of body?.projects ?? []) {
    if (!p?.title?.trim()) continue
    const chosen = newProjectMode(p.mode)
    if (chosen.problem !== undefined) throw createError({ statusCode: 400, statusMessage: `project "${p.title.trim()}": ${chosen.problem}` })
    modes.set(p, chosen.mode)
  }
  const badTicket = importTicketsProblem(body?.tickets)
  if (badTicket) throw createError({ statusCode: 400, statusMessage: badTicket })
  const store = loadStore()
  const ts = now()

  const createdProjects: Project[] = []
  const createdTickets: Ticket[] = []

  // 1. Create projects.
  for (const p of body.projects ?? []) {
    if (!p?.title?.trim()) continue
    const project: Project = {
      id: newId('proj'),
      key: nextKey(store, 'project'),
      title: p.title.trim(),
      description: p.description?.trim() ?? '',
      mode: modes.get(p)!,
      repo: p.repo?.trim() ?? '',
      integrationBranch: p.integrationBranch?.trim() ?? '',
      integrationBase: '',
      starred: p.starred === true,
      position: null,
      hidden: false,
      // Hand-off prompts are machine-local; a breakdown doesn't carry them.
      prompts: {},
      // Local-only until the share flow arms it — never set at creation.
      share: null,
      createdAt: ts,
      updatedAt: ts,
    }
    store.projects.push(project)
    createdProjects.push(project)
  }

  const findProject = (ref?: string | null) =>
    ref ? store.projects.find((p) => p.id === ref || p.key === ref || p.title === ref) : undefined

  // 2. Create tickets (no edges yet — titles may reference not-yet-created tickets).
  const importPairs: Array<{ ticket: Ticket; src: ImportTicket }> = []
  for (const t of body.tickets ?? []) {
    if (!t?.title?.trim()) continue
    const status = isStatus(t.status) ? t.status : 'todo'
    const project = findProject(t.project)
    const refused = backlogHoldsNothing(project)
    if (refused) throw createError({ statusCode: 409, statusMessage: refused })
    const projectId = project?.id ?? null
    const labels = cleanLabels([...(t.labels ?? []), ...(t.wayfinderType ? [`wayfinder:${t.wayfinderType}`] : [])])
    const kind = normalizeTicketKind({ type: t.type, labels }, defaultTicketType(labels, project?.mode))
    // Throws 400 before saveStore — nothing from this import lands.
    const plannedFor = resolvePlannedFor(store, projectId, t.plannedFor)
    const ticket: Ticket = {
      id: newId('tick'),
      // Shared projects mint under the shared key with the side's parity
      // (identical keys on both machines); everything else takes the next TICK.
      key: project?.share
        ? sharedTicketKey(project.share, store.tickets.filter((x) => x.projectId === projectId))
        : nextKey(store, 'ticket'),
      title: t.title.trim(),
      description: t.description?.trim() ?? '',
      acceptanceCriteria: (t.acceptanceCriteria ?? []).map((s) => String(s).trim()).filter(Boolean),
      type: kind.type,
      status,
      projectId,
      assignee: typeof t.assignee === 'string' ? t.assignee.trim() : '',
      labels: kind.labels,
      resolution: typeof t.resolution === 'string' ? t.resolution.trim() : '',
      blockedBy: [],
      comments: [],
      branch: '',
      prompt: '',
      promptMode: '',
      // A breakdown imported with work already done finishes as of the import.
      completedAt: isFinishedStatus(status) ? ts : null,
      pickedUpAt: null,
      ...entityOwnership(project?.share),
      // Freshly minted here: no ownership transfer in flight.
      transfer: '',
      transferAt: '',
      plannedFor,
      createdAt: ts,
      updatedAt: ts,
    }
    // A research ticket imported finished has no findings document: the findings gate refuses it (409), and nothing lands.
    await assertResearchCanFinish(store, ticket, null)
    // So is a plan's Figure-out ticket imported finished: it has no decision doc.
    await assertDecisionCanFinish(store, ticket, null)
    store.tickets.push(ticket)
    createdTickets.push(ticket)
    importPairs.push({ ticket, src: t })
  }

  // 3. Resolve blocked-by edges now that every ticket exists (by title or key).
  // A title names a ticket of THIS import first: an older ticket elsewhere in
  // the store with the same title must not capture the edge.
  const byRef = (ref: string) =>
    store.tickets.find((x) => x.id === ref || x.key === ref) ??
    createdTickets.find((x) => x.title === ref) ??
    store.tickets.find((x) => x.title === ref)
  for (const { ticket, src } of importPairs) {
    const edges = new Set<string>()
    for (const ref of src.blockedBy ?? []) {
      const dep = byRef(String(ref).trim())
      if (dep && dep.id !== ticket.id) edges.add(dep.id)
    }
    ticket.blockedBy = [...edges]
  }

  saveStore(store)
  setResponseStatus(event, 201)
  return { projects: createdProjects, tickets: createdTickets }
})
