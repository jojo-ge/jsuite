// The project's ONE real GitHub PR — integration branch → its base (the
// default branch, or the integration branch of the build it stacks on:
// project.integrationBase, app/utils/stacking.ts) — and the push that ends
// every run.
//
// Ticket-sized review happens in local PRs; the roll-up is what the world
// sees. Two callers: the Pull requests tab's button (POST …/integration-pr)
// and the auto loop, which ends every run that ends itself by pushing the
// branch and opening the PR (shipRun). Nothing else in jTicket pushes.
import type { Project, Store, Ticket } from './store'
import { editPrBodyArgs, effectiveBase, retargetPrArgs, rollupPrCreateArgs, rollupPrListArgs } from '../../app/utils/stacking'
import { STUB_PATTERN } from '../../app/utils/contractMarks'
import { withReleaseSection } from '../../app/utils/contracts'
import { openHitlTickets, stillToWalkSection, withStillToWalk } from '../../app/utils/stillToWalk'
import { isDraftTicket } from '../../app/utils/ticketDraft'
import { branchSharers } from '../../app/utils/graphs'
import { shipBlocker, shipsOnEnd, type RunEndReason, type RunShipped } from '../../app/utils/autoLoop'
import { projectTypeNoun } from '../../app/utils/projectType'
import { countRange, filesMatching } from './integrationSync'
import { draftsRefused, mustReplaceStubs, rollupNotice, setDraft, type OpenRollup } from './releases'
import { verifyCeilingFor } from './codebases'

export interface RollupPr {
  url: string
  number?: number
  /** This call opened it; false = it was open already and only the branch was pushed. */
  created: boolean
  branch: string
  base?: string
  /** Why its Still to walk section couldn't be written: the push stands, the description is as it was. */
  sectionError?: string
}

/** A project whose branch is never pushed and has no roll-up PR: a review's local mirror, a record-only project, research (no branch at all). */
export const hasNoRollupPr = (mode: Project['mode']) => mode === 'prreview' || mode === 'planreview' || mode === 'monitor' || mode === 'research'

/** The open HITL tickets behind the PR: the project's, and those of every build that shares its branch — their work lands in the same PR. */
function landingHitlTickets(store: Store, project: Project): Ticket[] {
  const sharers = new Set(branchSharers(store.projects, project))
  const landing = new Set(store.projects.filter((p) => p.id === project.id || sharers.has(p.key)).map((p) => p.id))
  return openHitlTickets(project.mode, store.tickets.filter((t) => !!t.projectId && landing.has(t.projectId) && !isDraftTicket(t)))
}

/**
 * Push the integration branch (so the PR reflects everything merged
 * locally), then open the roll-up PR via gh — or return the one already open,
 * so a repeat is safe. Either way its description lists the HITL tickets still
 * open (the Still to walk section, app/utils/stillToWalk.ts), written again on
 * every call — and, for a build of a graph that has a run, what holds its
 * release (releases.ts), which also says the branch it goes into and whether it
 * is a draft; on a PR already open nothing else of the description changes.
 * Throws: 409 for a project with no roll-up PR, a stacked
 * base that is gone from origin, or a branch with nothing ahead of its base
 * (`data.nothing` — the push still happened); 400 with no integration branch.
 */
export async function openRollupPr(store: Store, project: Project): Promise<RollupPr> {
  // A review project's branch is a local mirror of someone's PR head, with any
  // local fixes on top: it is never pushed, and has no roll-up PR.
  if (hasNoRollupPr(project.mode)) {
    throw createError({ statusCode: 409, statusMessage: `${project.key} is a ${projectTypeNoun(project.mode)} project — its branch is never pushed, and it has no roll-up PR` })
  }
  const path = resolveRepoDir(project.repo)
  const branch = project.integrationBranch.trim()
  if (!branch) throw createError({ statusCode: 400, statusMessage: `${project.key} has no integration branch` })
  if (!(await localBranchExists(path, branch))) {
    throw createError({ statusCode: 400, statusMessage: `integration branch not in this clone: ${branch}` })
  }

  await run('git', ['push', '--set-upstream', 'origin', `${branch}:${branch}`], path)
  // The branch is on origin now and a PR is about to exist: the GitHub panel
  // must not answer from what it held before (forgotten again once it does).
  forgetRepoGithub(path)

  // Already open? Reuse it — the roll-up PR is singular by design.
  const listed = await run('gh', rollupPrListArgs(branch), path)
  const existing = (JSON.parse(listed) as OpenRollup[])[0]
  const notice = rollupNotice(store, project)
  const section = stillToWalkSection(landingHitlTickets(store, project))
  if (existing) {
    const { number, url } = existing
    const before = existing.body ?? ''
    const body = withReleaseSection(withStillToWalk(before, section), notice.section)
    let sectionError = ''
    if (body !== before) {
      // The commits are on origin: a description that couldn't be written doesn't undo the push.
      try {
        await run('gh', editPrBodyArgs(number, body), path)
        forgetRepoGithub(path)
      } catch (err: any) {
        sectionError = String(err?.statusMessage ?? err?.message ?? err).slice(0, 300)
      }
    }
    try {
      await setDraft(path, existing, notice.draft)
      // Opened into the contract it was cut from, before the contract was one it carries. A PR aimed anywhere else by hand stays.
      const { defaultBranch } = await repoContext(path)
      const [cutFrom, into] = [effectiveBase(project.integrationBase, defaultBranch), effectiveBase(notice.base, defaultBranch)]
      if (into !== cutFrom && existing.baseRefName === cutFrom) await run('gh', retargetPrArgs(number, into), path)
    } catch (err: any) {
      sectionError ||= String(err?.statusMessage ?? err?.message ?? err).slice(0, 300)
    }
    return { number, url, created: false, branch, ...(sectionError ? { sectionError } : {}) }
  }

  const ctx = await repoContext(path)
  const base = effectiveBase(notice.base, ctx.defaultBranch)
  // A stacked PR needs its base on GitHub. Gone means the upstream was merged:
  // Sync from upstream moves this project onto what it merged into.
  if (base !== ctx.defaultBranch && !(await remoteBranchExists(path, base))) {
    throw createError({ statusCode: 409, statusMessage: `the base ${base} is not on origin — if the upstream build was merged, Sync from upstream first` })
  }
  // gh refuses a PR with no commits in it; say so in words instead. null = git
  // can't tell (no origin/<base> ref here) — let gh answer.
  if ((await countRange(path, `origin/${base}`, branch)) === 0) {
    throw createError({ statusCode: 409, statusMessage: `${branch} has nothing ahead of ${base} — it is pushed, and there is no pull request to open`, data: { nothing: true } })
  }
  const upstream = store.projects.find((p) => p.id !== project.id && p.repo === project.repo && p.integrationBranch.trim() === base) ?? upstreamProjectOf(store, project)
  const mergedTickets = store.prs
    .filter((pr) => pr.projectId === project.id && pr.status === 'merged')
    .map((pr) => store.tickets.find((t) => t.id === pr.ticketId))
    .filter((t): t is Ticket => !!t)
  const body = withReleaseSection(withStillToWalk([
    `${project.key} — ${project.title}`,
    '',
    ...(base !== ctx.defaultBranch ? [`Stacked on \`${base}\`${upstream ? ` (${upstream.key} ${upstream.title})` : ''}: this PR shows only its own work.`, ''] : []),
    ...(mergedTickets.length ? ['Tickets landed via local PRs:', ...mergedTickets.map((t) => `- ${t.key} ${t.title}`)] : []),
  ].join('\n'), section), notice.section)

  const pr = { branch, base, title: `${project.key} ${project.title}`, body }
  const out = await run('gh', rollupPrCreateArgs({ ...pr, draft: notice.draft }), path).catch((err) => {
    // No drafts on this repo: its section still says not to merge it.
    if (!notice.draft || !draftsRefused(err)) throw err
    return run('gh', rollupPrCreateArgs(pr), path)
  })
  forgetRepoGithub(path)
  const url = out.trim().split('\n').pop() ?? ''
  return { url, created: true, branch, base }
}

/** Why a build that must have replaced its contract's stubs may not ship yet ('' = it may). Unreadable = no answer: it holds nothing. */
async function stubsLeft(store: Store, project: Project, branch: string): Promise<string> {
  if (!branch || !mustReplaceStubs(store, project)) return ''
  let files: string[] = []
  try {
    files = await filesMatching(resolveRepoDir(project.repo), branch, STUB_PATTERN)
  } catch { /* the push says what is wrong with the repo */ }
  return files.length ? `a contract's stub is still in ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}` : ''
}

/**
 * The push that ends a run: the integration branch goes to origin and its
 * roll-up PR is opened (or, already open, just carries the new commits).
 * Called by the auto loop as a run ends itself — never for a run the human
 * turned off (shipsOnEnd), never for a project with no roll-up PR (null).
 *
 * It never throws and never holds the run open: a failed push (no remote,
 * gh logged out, a stacked base gone from origin, the sandbox's refusal) is
 * the record's `why`, shown on the project's strip beside the Pull requests
 * tab's button, which is the retry.
 *
 * It refuses — pushes nothing — when the tip's last merge report is not green
 * (shipBlocker), or a stub of a contract is still in a build that had to replace
 * them all: `refused`, with `why` naming the check or the files. That button is then
 * how the operator ships it anyway.
 */
export async function shipRun(projectId: string, reason: RunEndReason): Promise<RunShipped | null> {
  if (!shipsOnEnd(reason)) return null
  const store = loadStore()
  const project = findByRef(store.projects, projectId)
  if (!project || hasNoRollupPr(project.mode)) return null
  const at = now()
  const branch = project.integrationBranch.trim()
  const blocker = shipBlocker(project.auto?.tipGate ?? null, await integrationTip(project), verifyCeilingFor(store, project)) || (await stubsLeft(store, project, branch))
  if (blocker) {
    const why = `${blocker} — fix the tip and run again, or push it anyway with the Pull requests tab's roll-up PR button`
    return { at, ok: false, branch, base: '', url: '', created: false, why: why.slice(0, 500), refused: true }
  }
  try {
    const pr = await openRollupPr(store, project)
    return { at, ok: true, branch: pr.branch, base: pr.base ?? '', url: pr.url, created: pr.created, why: '', ...(pr.sectionError ? { sectionError: pr.sectionError } : {}) }
  } catch (err: any) {
    const why = String(err?.statusMessage ?? err?.message ?? err).slice(0, 300)
    // Pushed, with nothing to open a PR for (the run landed no commit): not a failure.
    return { at, ok: err?.data?.nothing === true, branch, base: '', url: '', created: false, why }
  }
}
