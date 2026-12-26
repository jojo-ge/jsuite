// The sidebar's page per project type. Plans, Builds and Research
// each list one mode on one shared layout (ProjectTypePage.vue): Up next in
// the manual order, Recently finished, the hidden projects, Done.
// All projects (/, the homepage) is the same layout over all three at once.
// What is running lives on Running (/running); PR reviews and plan reviews on
// the Reviews board; monitor runs on Monitors; backlog items on Backlog; a
// codebase's two standing projects (Pre-deploy, Post-deploy — builds carrying
// `standing`) and its older per-audit boards (mode 'predeploy') on Deploys.
// The old /projects redirects to the homepage, the old /predeploy to Deploys.
//
// Import-free on purpose (modes are plain strings), so a test reads it as is.

export type ListedMode = 'research' | 'plan' | 'standard'

/** A project's mode, or the project itself — which also says whether it is one of its codebase's standing two. */
export type PagedProject = string | null | undefined | { mode?: string | null; standing?: string | null }

/** Where a codebase's deploys live: its standing projects, its deploy records, its old audit boards. */
export const DEPLOYS_PAGE = { to: '/deploys', label: 'Deploys', icon: 'i-lucide-rocket', home: 'Deploys' } as const

const isStandingProject = (of: PagedProject): boolean => !!of && typeof of === 'object' && (of.standing === 'predeploy' || of.standing === 'postdeploy')
const modeOf = (of: PagedProject): string => (!of ? '' : typeof of === 'string' ? of : (of.mode ?? ''))

export interface TypePage {
  mode: ListedMode
  // The page's path, and its sidebar entry and heading.
  to: string
  label: string
  icon: string
  // The type mid-sentence: "no build projects yet".
  noun: string
  // A project's back link to this page: "All builds".
  home: string
  // The button that makes one: "New build project".
  newLabel: string
  // One line under the heading.
  blurb: string
}

// In the order the work moves. The sidebar places each by mode in its Run
// tier (AppSidebar.vue), Reviews between Builds and Predeploy.
export const TYPE_PAGES: readonly TypePage[] = [
  {
    mode: 'research',
    to: '/research',
    label: 'Research',
    icon: 'i-lucide-telescope',
    noun: 'research',
    home: 'All research',
    newLabel: 'New research project',
    blurb: 'Each ticket is a question answered with sources; the project ends in the outcome its instruction asks for.',
  },
  {
    mode: 'plan',
    to: '/plans',
    label: 'Plans',
    icon: 'i-lucide-compass',
    noun: 'plan',
    home: 'All plans',
    newLabel: 'New plan project',
    blurb: 'A map with research and decision tickets, worked until the way to the destination is clear.',
  },
  {
    mode: 'standard',
    to: '/builds',
    label: 'Builds',
    icon: 'i-lucide-hammer',
    noun: 'build',
    home: 'All builds',
    newLabel: 'New build project',
    blurb: 'Tickets that get implemented, merged into the integration branch and reviewed.',
  },
]

/** The homepage: every listed type's projects as one list, in the one saved order. */
export const ALL_PROJECTS_PAGE: Omit<TypePage, 'mode'> = {
  to: '/',
  label: 'All projects',
  icon: 'i-lucide-folder-tree',
  noun: '',
  home: 'All projects',
  newLabel: 'New project',
  blurb: 'Every research, plan and build project of this codebase, in one order.',
}

/** Where what there is to do waits before it has a type (app/utils/backlog.ts) — a page of its own, not a type page. */
export const BACKLOG_PAGE = '/backlog'

const BY_MODE = new Map<string, TypePage>(TYPE_PAGES.map((p) => [p.mode, p]))

/**
 * The page that lists this project (or projects of this mode), or null for
 * one no type page lists — a standing project among them: it is a build, but
 * it never finishes, so it lives on Deploys instead of in Up next for good.
 */
export function typePageFor(of: PagedProject): TypePage | null {
  if (isStandingProject(of)) return null
  const mode = modeOf(of)
  return BY_MODE.get(mode === 'wayfinder' ? 'plan' : mode) ?? null
}

/** Whether a type page lists this project (or projects of this mode). */
export const isListedMode = (of: PagedProject): boolean => typePageFor(of) !== null

/**
 * Where a project's back link (and a delete) leads: its type's page; a PR
 * review or plan review's the Reviews board, a monitor run's the Monitors
 * page, a backlog item's the Backlog, the TODO list's the homepage (All
 * projects links to it), a standing project's and an old audit board's
 * Deploys. Anything else goes to Running.
 */
export function projectHome(of: PagedProject): { to: string; label: string } {
  const page = typePageFor(of)
  if (page) return { to: page.to, label: page.home }
  const mode = modeOf(of)
  if (isStandingProject(of) || mode === 'predeploy') return { to: DEPLOYS_PAGE.to, label: DEPLOYS_PAGE.home }
  if (mode === 'prreview' || mode === 'planreview') return { to: '/reviews', label: 'All reviews' }
  if (mode === 'monitor') return { to: '/monitors', label: 'All monitors' }
  if (mode === 'backlog') return { to: BACKLOG_PAGE, label: 'Backlog' }
  if (mode === 'todo') return { to: ALL_PROJECTS_PAGE.to, label: ALL_PROJECTS_PAGE.home }
  return { to: '/running', label: 'Running' }
}

/** The anchor of a project's card on the Running page. */
export const runCardId = (key: string) => `run-${key}`
