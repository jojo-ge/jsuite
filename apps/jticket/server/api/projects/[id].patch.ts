import { backlogPatchRefusal } from '../../../app/utils/backlog'
import { mergeProjectVars } from '../../../app/utils/projectVars'
import { setProjectVars, varsBeforeEdit } from '../../utils/graphLease'
import { withSlotValue } from '../../utils/slotReads'
import { patchResearch, researchModeChangeError } from '../../utils/research'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody<Partial<Project>>(event)
  // Before the store is loaded: it may read the fleet, and others save meanwhile.
  const target = body.vars === undefined ? undefined : findByRef(loadStore().projects, id)
  const vars = target ? await withSlotValue(target, body.vars) : body.vars
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  // On a shared project the title/description/mode belong to the link creator
  // (spec DOC-30). Machine-local fields — repo, integration branch, starred,
  // position, hidden — stay editable on both sides and never cross the wire.
  if (body.title !== undefined || body.description !== undefined || body.mode !== undefined) {
    const refused = projectMetadataError(project.share)
    if (refused) throw createError({ statusCode: 403, statusMessage: refused })
  }

  // A backlog item never changes type — promoting it makes a new project — and
  // a promoted one keeps its first wording.
  const backlogRefused = backlogPatchRefusal(project, { ...body, mode: body.mode === undefined ? undefined : coerceProjectMode(body.mode) })
  if (backlogRefused) throw createError({ statusCode: 409, statusMessage: backlogRefused })

  if (body.title !== undefined) project.title = body.title.trim()
  if (body.description !== undefined) project.description = body.description.trim()
  if (body.mode !== undefined) {
    // Nothing moves into or out of PR review mode: the mode and its prReview
    // record (the PR, the plan, the runs) come and go together.
    const mode = coerceProjectMode(body.mode)
    if (mode !== project.mode && (mode === 'prreview' || project.mode === 'prreview')) {
      throw createError({ statusCode: 400, statusMessage: 'a project cannot become or stop being a review project — make one with POST /api/projects/pr-review {repo, pr}, or POST /api/projects {mode: "prreview", repo} and pick its PR after' })
    }
    if (mode !== project.mode && (mode === 'planreview' || project.mode === 'planreview')) {
      throw createError({ statusCode: 400, statusMessage: "a project cannot become or stop being a plan review project — plan review projects are retired: a plan reviews its own spec and ticket plan from its Ticket plan tab" })
    }
    if (mode !== project.mode && (mode === 'monitor' || project.mode === 'monitor')) {
      throw createError({ statusCode: 400, statusMessage: 'a project cannot become or stop being a monitor run — one is made by running a monitor: POST /api/monitors/MON-n/runs' })
    }
    // A codebase's standing Pre-deploy / Post-deploy project is a build for good.
    if (mode !== project.mode && project.standing) {
      throw createError({ statusCode: 400, statusMessage: `${project.key} is its codebase's standing ${project.standing === 'predeploy' ? 'pre-deploy' : 'post-deploy'} project — it does not change type` })
    }
    const intoResearch = researchModeChangeError(project.mode, mode)
    if (intoResearch) throw createError({ statusCode: 400, statusMessage: intoResearch })
    project.mode = mode
  }
  // A research project's outcome instruction — free-form, in the operator's
  // words. Machine-local like the prompts: never on the sync wire, so no
  // creator-owned guard.
  const research = (body as { research?: unknown }).research
  if (research !== undefined) patchResearch(project, research)
  if (body.starred !== undefined) project.starred = body.starred === true
  if (body.position !== undefined) {
    project.position = typeof body.position === 'number' && Number.isFinite(body.position) ? body.position : null
  }
  if (body.hidden !== undefined) {
    const unhiding = project.hidden && body.hidden !== true
    project.hidden = body.hidden === true
    // Unhiding brings a project back on top of the placed ones (below only
    // never-placed new projects) — that's usually why it was unhidden.
    if (unhiding && body.position === undefined) {
      const placed = store.projects.map((p) => p.position).filter((n): n is number => n !== null)
      project.position = placed.length ? Math.min(...placed) - 1 : null
    }
  }
  // The GitHub link. '' on either clears it; the branch is validated here so a
  // hand-set name can't smuggle a git flag into the branch endpoints.
  if (body.repo !== undefined) {
    project.repo = body.repo.trim()
    // Same as create: pointing a project at a repo remembers it.
    if (project.repo) rememberRepo(store, { path: expandHome(project.repo) })
  }
  if (body.integrationBranch !== undefined) {
    const branch = body.integrationBranch.trim()
    if (branch && !isSafeRef(branch)) {
      throw createError({ statusCode: 400, statusMessage: `not a usable branch name: ${branch}` })
    }
    // A different branch (or none) forgets the old one's base — unless this
    // same PATCH names the new one's.
    if (branch !== project.integrationBranch && body.integrationBase === undefined) project.integrationBase = ''
    project.integrationBranch = branch
  }
  // The integration branch's base ('' = the default branch, else the build it
  // stacks on — app/utils/stacking.ts). Recorded, not acted on: nothing is
  // merged or retargeted here (Sync from upstream does that).
  if (body.integrationBase !== undefined) {
    const base = String(body.integrationBase ?? '').trim()
    if (base && !isSafeRef(base)) throw createError({ statusCode: 400, statusMessage: `not a usable base: ${base}` })
    if (base && base === project.integrationBranch) throw createError({ statusCode: 400, statusMessage: `a branch cannot be its own base: ${base}` })
    project.integrationBase = base
  }
  // Hand-off prompt overrides, merged per kind: send a kind to set it, send ''
  // to drop back to the global default. Machine-local like the repo link — no
  // creator-owned guard, and never on the sync wire.
  if (body.prompts !== undefined) {
    project.prompts = mergePromptOverrides(project.prompts, body.prompts)
  }
  // The project's own variables, merged per name like the prompts: send a name
  // to set it, '' or null to drop it. A name jTicket can't render is refused
  // whole (400) rather than half-saved. Machine-local — no creator-owned guard.
  const varsBefore = body.vars !== undefined ? varsBeforeEdit(store, project, vars) : null
  if (varsBefore) {
    const merged = mergeProjectVars(project.vars, vars)
    if (merged.problems.length) throw createError({ statusCode: 400, statusMessage: merged.problems.join('; ').slice(0, 500) })
    setProjectVars(store, project, merged.vars, varsBefore)
  }
  project.updatedAt = now()

  saveStore(store)
  // A slot variable set or changed connects the integration branch there
  // (TICK-1307): the worktree:connect session reads the variables and the
  // guide. Saved first — the connect never fails the save; `connect` says
  // what happened, absent when nothing was to connect.
  const connect = varsBefore ? await connectOnSlotChange(store, project, varsBefore) : null
  return connect ? { ...project, connect } : project
})
