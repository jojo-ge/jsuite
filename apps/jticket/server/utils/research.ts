// Research projects, server side — making one and editing its outcome
// instruction. The shape and its checks are app/utils/research.ts.
//
// A research project always belongs to a codebase (its repo), and a project
// never moves into or out of the mode: the mode and its `research` record
// come and go together. Nothing here dispatches anything.
import { createError } from 'h3'
import { researchInput } from '../../app/utils/research'
import { mergeProjectVars } from '../../app/utils/projectVars'
import { expandHome } from './github'
import { newId, nextKey, now, rememberRepo, type Project, type Store } from './store'

export interface ResearchProjectInput {
  title?: unknown
  description?: unknown
  repo?: unknown
  research?: unknown
  vars?: unknown
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * POST /api/projects {mode: "research", repo, title, description?, research: {outcome}}
 * — a research project in that codebase. 400 without a repo or a title, or
 * for an outcome instruction that isn't text.
 */
export function createResearchProject(store: Store, input: ResearchProjectInput): Project {
  const repo = text(input.repo)
  if (!repo) throw createError({ statusCode: 400, statusMessage: 'a research project belongs to a codebase — send its repo' })
  const title = text(input.title)
  if (!title) throw createError({ statusCode: 400, statusMessage: 'title is required' })
  const research = researchInput(input.research)
  if (!research.ok) throw createError({ statusCode: 400, statusMessage: research.why })
  const vars = mergeProjectVars({}, input.vars as never)
  if (vars.problems.length) throw createError({ statusCode: 400, statusMessage: vars.problems.join('; ').slice(0, 500) })
  const ts = now()
  const project: Project = {
    id: newId('proj'),
    key: nextKey(store, 'project'),
    title,
    description: text(input.description),
    mode: 'research',
    repo,
    integrationBranch: '',
    integrationBase: '',
    starred: false,
    position: null,
    hidden: false,
    share: null,
    prompts: {},
    vars: vars.vars,
    research: research.research,
    createdAt: ts,
    updatedAt: ts,
  }
  store.projects.push(project)
  rememberRepo(store, { path: expandHome(repo) })
  return project
}

/** Why a PATCH may not move `from` to `to` — null when it may. */
export function researchModeChangeError(from: string, to: string): string | null {
  if (from === to || (from !== 'research' && to !== 'research')) return null
  return 'a project cannot become or stop being a research project — make one with POST /api/projects {mode: "research", repo, title, research: {outcome}}'
}

/**
 * PATCH /api/projects/:id {research: {outcome}} — change a research project's
 * outcome instruction ('' or null clears it). Refused (400) on any other mode,
 * or for an outcome that isn't text.
 */
export function patchResearch(project: Project, value: unknown): void {
  if (project.mode !== 'research') {
    throw createError({ statusCode: 400, statusMessage: `${project.key} is not a research project — only a research project has an outcome instruction` })
  }
  const research = researchInput(value)
  if (!research.ok) throw createError({ statusCode: 400, statusMessage: research.why })
  project.research = research.research
}
