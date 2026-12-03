import { mergeProjectVars } from '../../../app/utils/projectVars'
import { createResearchProject, type ResearchProjectInput } from '../../utils/research'

export default defineEventHandler(async (event) => {
  const body = await readBody<Partial<Project>>(event)
  // A new project names its type: no mode, or one jTicket doesn't know, is
  // refused rather than made a build (newProjectMode, server/utils/store.ts).
  const chosen = newProjectMode(body?.mode)
  if (chosen.problem !== undefined) throw createError({ statusCode: 400, statusMessage: chosen.problem })
  const mode = chosen.mode
  // A review project made here (the create modal's Review type) has no pull
  // request yet: its page is the PR picker until one is attached (POST
  // /api/projects/:id/pr-review {pr}). It needs a repo, not a title — the PR
  // names it. POST /api/projects/pr-review {repo, pr} makes one with its PR
  // in a single call.
  if (mode === 'prreview') {
    setResponseStatus(event, 201)
    return createUnattachedReviewProject({ repo: body.repo, title: body.title, description: body.description })
  }
  // A plan review project (the create modal's Plan review type) is made
  // pointed at its plan — `plan`, a plan project's key or id — in that plan's
  // codebase. The title is optional: left blank, the plan names it.
  if (mode === 'planreview') {
    const store = loadStore()
    const plan = planProjectRef(store, (body as { plan?: unknown }).plan)
    const project = createPlanReviewProject(store, { plan, title: body.title, description: body.description })
    saveStore(store)
    setResponseStatus(event, 201)
    return project
  }
  // A research project (the create modal's Research type, or the planned /to-jresearch skill)
  // always belongs to a codebase and carries its outcome instruction.
  if (mode === 'research') {
    const store = loadStore()
    const project = createResearchProject(store, body as ResearchProjectInput)
    saveStore(store)
    setResponseStatus(event, 201)
    return project
  }
  // A monitor project is one run of a monitor: only running the monitor makes one.
  if (mode === 'monitor') {
    throw createError({ statusCode: 400, statusMessage: 'a monitor project is one run of a monitor — it is made by running the monitor: POST /api/monitors/MON-n/runs' })
  }
  if (!body?.title?.trim()) {
    throw createError({ statusCode: 400, statusMessage: 'title is required' })
  }
  // The project's own variables (app/utils/projectVars.ts) — set here so they
  // are in place before its integration branch is cut and connected.
  const vars = mergeProjectVars({}, body.vars)
  if (vars.problems.length) throw createError({ statusCode: 400, statusMessage: vars.problems.join('; ').slice(0, 500) })
  const store = loadStore()
  const ts = now()
  const project: Project = {
    id: newId('proj'),
    key: nextKey(store, 'project'),
    title: body.title.trim(),
    description: body.description?.trim() ?? '',
    mode,
    repo: body.repo?.trim() ?? '',
    integrationBranch: body.integrationBranch?.trim() ?? '',
    integrationBase: '',
    starred: body.starred === true,
    position: null,
    hidden: false,
    // Local-only until the share flow arms it — never set at creation.
    share: null,
    // Hand-off prompts start empty — every kind falls through to the global
    // defaults (and then the code defaults) until this project overrides one.
    prompts: cleanPromptOverrides(body.prompts),
    vars: vars.vars,
    createdAt: ts,
    updatedAt: ts,
  }
  store.projects.push(project)
  // Setting a repo is what puts it on the remembered list. No gh call here —
  // the slug gets filled in the first time the project's GitHub panel loads.
  if (project.repo) rememberRepo(store, { path: expandHome(project.repo) })
  saveStore(store)
  setResponseStatus(event, 201)
  return project
})
