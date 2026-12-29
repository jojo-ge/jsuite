// The codebase scope — which local repo the whole UI is looking at.
//
// jTicket is codebase-first: the entry point is picking a repo folder
// (/codebases), and every page then shows only that codebase's projects,
// tickets, docs and PRs. There is no "all codebases" view — switching is the
// header dropdown. The selection is a cookie (not localStorage) so SSR renders
// the right scope and the global middleware can redirect to the picker before
// anything unscoped flashes.
//
// Nothing here is persisted server-side: a codebase IS a remembered repo
// (GET /api/repos), and membership is derived from each project's resolved
// repoPath — the same rule the server's ?repo= filters apply.
import type { Project } from '~/composables/useTracker'
import type { PromptOverrides } from '~/utils/prompts'
import { isReviewProject } from '~/utils/prReview'
import { isMonitorProject } from '~/utils/monitors'
import { isResearchProject } from '~/utils/research'
import type { FleetRecord, FleetRecordState } from '~/utils/fleet'
import type { VerifyCeiling } from '~/utils/runPlan'
import type { KnownFlake } from '~/utils/gateIssues'

// A codebase's worktree guide and links — see server/utils/worktrees.ts.
export interface WorktreeGuide {
  body: string
  root: string
  sources: Array<{ path: string; hash: string }>
  verified: boolean
  author: string
  updatedAt: string
}
export interface WorktreeLink {
  branch: string
  path: string
  notes: string
  author: string
  linkedAt: string
}
export type GuideState = 'missing' | 'ready' | 'stale'

export type VerificationCategory = 'test' | 'e2e' | 'lint' | 'typecheck' | 'guards' | 'build'
export const VERIFICATION_CATEGORIES: VerificationCategory[] = ['test', 'e2e', 'lint', 'typecheck', 'guards', 'build']
export interface VerificationRule {
  id: string
  category: VerificationCategory
  // A JS regular expression matched against the whole Bash command.
  pattern: string
}

// A row of GET /api/repos: a KnownRepo (with its settings) plus the derived
// exists/projects and the worktree guide's current standing.
export interface Codebase {
  path: string
  slug: string
  defaultBranch: string
  lastUsedAt: string
  exists: boolean
  projects: string[]
  prompts: PromptOverrides
  // Extra command patterns the analytics classify as verification runs in this
  // codebase (on top of the built-in vitest/pytest/eslint/… rules).
  verificationRules: VerificationRule[]
  // Whole-suite commands every ticket session must run here, an auto run's
  // included — Gate health doesn't count them as wasted.
  requiredInAuto?: string[]
  worktreeGuide: WorktreeGuide | null
  worktreeLinks: WorktreeLink[]
  worktree: { state: GuideState; changed: string[] }
  // How to see and drive the codebase's local dev environments — null until
  // its fleet setup has run (~/utils/fleet.ts) — and that record's standing.
  fleet: FleetRecord | null
  fleetStanding: { state: FleetRecordState; changed: string[] }
  // The most any check jTicket asks for here may run: 'light' = no whole
  // suite, ever (~/utils/runPlan.ts). The server always sends it.
  verifyCeiling: VerifyCeiling
  // Gate health's unsolved test issues here, most seen first — the hand-offs
  // that run the checks without /jimplement name them (~/utils/prompts.ts gateHealthNote); /jimplement reads the list itself.
  knownFlakes?: KnownFlake[]
}

export function useCodebase() {
  const selectedPath = useCookie<string | null>('jticket-codebase', {
    default: () => null,
    maxAge: 60 * 60 * 24 * 365,
  })
  const codebases = useState<Codebase[]>('jticket-codebases', () => [])
  const { projects, tickets, docs, prs, refresh } = useTracker()

  async function refreshCodebases() {
    const res = await $fetch<{ repos: Codebase[] }>('/api/repos')
    codebases.value = res.repos
  }

  const current = computed(() => codebases.value.find((c) => c.path === selectedPath.value) ?? null)

  /** The codebase a project belongs to — its settings are the project's codebase layer. */
  function codebaseOf(project: Pick<Project, 'repoPath'> | null | undefined): Codebase | null {
    const path = project?.repoPath
    return path ? (codebases.value.find((c) => c.path === path) ?? null) : null
  }

  /** Merge-patch a codebase's prompt overrides: a kind set to '' drops back to the global default. */
  async function saveCodebasePrompts(path: string, patch: PromptOverrides) {
    const res = await $fetch<{ path: string; prompts: PromptOverrides }>('/api/repos', {
      method: 'PATCH',
      query: { path },
      body: { prompts: patch },
    })
    const row = codebases.value.find((c) => c.path === res.path)
    if (row) row.prompts = res.prompts
  }

  /** Replace a codebase's verification rules (the whole list — it is small). */
  async function saveCodebaseVerificationRules(path: string, rules: VerificationRule[]) {
    const res = await $fetch<{ path: string; verificationRules: VerificationRule[] }>('/api/repos', {
      method: 'PATCH',
      query: { path },
      body: { verificationRules: rules },
    })
    const row = codebases.value.find((c) => c.path === res.path)
    if (row) row.verificationRules = res.verificationRules
  }

  /** Replace the whole-suite commands the codebase requires of every ticket session. */
  async function saveCodebaseRequiredInAuto(path: string, commands: string[]) {
    const res = await $fetch<{ path: string; requiredInAuto: string[] }>('/api/repos', {
      method: 'PATCH',
      query: { path },
      body: { requiredInAuto: commands },
    })
    const row = codebases.value.find((c) => c.path === res.path)
    if (row) row.requiredInAuto = res.requiredInAuto
  }

  /** Set the most any check here may run: 'light' holds every sweep, gate and hand-off to lint, typecheck and the changed tests. */
  async function saveCodebaseVerifyCeiling(path: string, verifyCeiling: VerifyCeiling) {
    const res = await $fetch<{ path: string; verifyCeiling: VerifyCeiling }>('/api/repos', {
      method: 'PATCH',
      query: { path },
      body: { verifyCeiling },
    })
    const row = codebases.value.find((c) => c.path === res.path)
    if (row) row.verifyCeiling = res.verifyCeiling
  }

  // 'owner/name' when known, else the folder name — same rule as the project
  // form's repo chips.
  function label(c?: { slug?: string; path?: string } | null): string {
    if (!c?.path) return 'Codebase'
    return c.slug || c.path.split('/').filter(Boolean).pop() || c.path
  }

  // Selecting a codebase is also what guarantees its TODO project exists —
  // get-or-create is idempotent, so re-selecting is harmless. Both calls are
  // best-effort: a moved folder still selects (the picker already warned), the
  // scope just has no TODO list until the path is back.
  async function select(path: string) {
    selectedPath.value = path
    await $fetch('/api/repos', { method: 'POST', body: { path } }).catch(() => {})
    await $fetch('/api/projects/todo', { method: 'POST', body: { repo: path } }).catch(() => {})
    await Promise.all([refresh(), refreshCodebases()])
    await navigateTo('/')
  }

  // ── Scoped views — what every list page renders instead of the raw arrays ──
  const scopedProjects = computed(() => projects.value.filter((p) => p.repoPath && p.repoPath === selectedPath.value))
  const scopedProjectIds = computed(() => new Set(scopedProjects.value.map((p) => p.id)))
  // Project-less tickets and docs belong to no codebase; they stay
  // visible under every scope so legacy loose work can't silently vanish.
  const scopedTickets = computed(() => tickets.value.filter((t) => !t.projectId || scopedProjectIds.value.has(t.projectId)))
  const scopedDocs = computed(() => docs.value.filter((d) => !d.projectId || scopedProjectIds.value.has(d.projectId)))
  const scopedPrs = computed(() => prs.value.filter((pr) => scopedProjectIds.value.has(pr.projectId)))

  // PR review projects have their own board (/reviews), so a review never
  // shows up as a project to work. Ticket modals, the project page and search
  // keep the full scoped views.
  // Monitor projects — one per run of a monitor — live on the Monitors page
  // (/monitors) the same way: a run's findings are records, not work to list.
  // Research projects are listed on their type page (/research).
  const reviewProjects = computed(() => scopedProjects.value.filter(isReviewProject))
  const monitorProjects = computed(() => scopedProjects.value.filter(isMonitorProject))
  const researchProjects = computed(() => scopedProjects.value.filter(isResearchProject))

  // Projects pointing at no repo, or at a path no known codebase has — hidden
  // from every scope, so /codebases lists them with an Attach action.
  const knownPaths = computed(() => new Set(codebases.value.map((c) => c.path)))
  const unattachedProjects = computed(() =>
    projects.value.filter((p) => !p.repoPath || !knownPaths.value.has(p.repoPath)),
  )

  return {
    selectedPath,
    codebases,
    refreshCodebases,
    current,
    codebaseOf,
    saveCodebasePrompts,
    saveCodebaseVerificationRules,
    saveCodebaseRequiredInAuto,
    saveCodebaseVerifyCeiling,
    label,
    select,
    scopedProjects,
    scopedProjectIds,
    scopedTickets,
    scopedDocs,
    scopedPrs,
    reviewProjects,
    monitorProjects,
    researchProjects,
    unattachedProjects,
  }
}
