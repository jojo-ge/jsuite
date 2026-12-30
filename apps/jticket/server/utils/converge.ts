// Merging a lane into its convergence: the lane's pull request is pointed at
// the convergence's branch and merged there, on GitHub, and the local branch
// follows (the rules: app/utils/contracts.ts; the step: graphRun.ts).
//
// Whether it conflicts is asked of git first (merge-tree, in memory), so
// GitHub is never asked for a merge it would refuse. A conflict is an answer:
// one merge session settles it on the LANE's branch, by the contract's table of
// who owns which file, pushes it, and the next tick merges the pull request.
//
// Safe to repeat: a lane whose tip the branch already holds is merged, whoever
// did it.
import { mergePrArgs, readyPrArgs, retargetPrArgs, rollupPrListArgs } from '../../app/utils/stacking'
import { advanceBranch, branchOid, worktreeIsClean, worktreeOf } from './gitBranch'
import { forgetRepoGithub, hasOrigin, resolveRepoDir, run } from './github'
import { commitOid, conflictsBetween, fetchBranch, firstCommit, isAncestor, mergeIntoBranch, type MergeOutcome } from './integrationSync'
import { draftsRefused, type OpenRollup } from './releases'
import type { Project } from './store'

export type ConvergeOutcome =
  /** The branch holds the lane now. `pr` = the pull request merged ('' = it held it already, or there was none). */
  | { ok: true; pr: string }
  | { ok: false; reason: 'conflict'; files: string[] }
  /** The local branch can't follow: uncommitted changes where it is checked out. Nothing was merged. */
  | { ok: false; reason: 'dirty'; detail: string }
  /** Not now: GitHub hasn't settled whether it can merge, or can't be reached. */
  | { ok: false; reason: 'failed'; detail: string }

const errText = (err: any): string => String(err?.statusMessage ?? err?.message ?? err).replace(/\s+/g, ' ').trim().slice(0, 300)

/** A lane's branch merged into a convergence's here, with nothing pushed: what a merge-down does too. */
export const mergeLane = (path: string, branch: string, lane: Pick<Project, 'key' | 'integrationBranch'>, fetch = true): Promise<MergeOutcome> =>
  mergeIntoBranch(path, {
    branch,
    plan: { case: 'upstream-open', mergeFrom: lane.integrationBranch.trim(), newBase: null, retargetTo: null, useUpstreamTip: false },
    message: `Merge ${lane.integrationBranch.trim()} into ${branch} (${lane.key})`,
    fetch,
  })

/** Merge commits are switched off in the repo: the same merge is made here and pushed, and GitHub marks the pull request merged by it. */
const mergeCommitsOff = (err: any): boolean => /merge commits are not allowed|merge method/i.test(errText(err))

export async function convergeLane(into: Pick<Project, 'repo' | 'integrationBranch'>, lane: Pick<Project, 'key' | 'integrationBranch'>): Promise<ConvergeOutcome> {
  const path = resolveRepoDir(into.repo)
  const branch = into.integrationBranch.trim()
  const from = lane.integrationBranch.trim()
  if (!from) return { ok: false, reason: 'failed', detail: `${lane.key} has no integration branch` }
  const origin = await hasOrigin(path)
  const moved = (after: string, before: string) => advanceBranch(path, branch, { before, after, message: `Merge ${from} into ${branch} (${lane.key})` })
  let before = await branchOid(path, branch)
  if (origin) {
    await fetchBranch(path, from)
    await fetchBranch(path, branch)
    // A merge made on GitHub the local branch never followed: cut short, or its worktree was dirty.
    const there = await commitOid(path, `refs/remotes/origin/${branch}`)
    if (before && there && there !== before && (await isAncestor(path, before, there))) {
      const m = await moved(there, before)
      if (!m.ok) return { ok: false, reason: 'dirty', detail: dirtyWords(branch, m.worktree) }
      before = there
    }
  }
  const tip = await firstCommit(path, [`refs/remotes/origin/${from}`, `refs/heads/${from}`])
  if (!before || !tip) return { ok: false, reason: 'failed', detail: `${before ? from : branch} is not in this clone` }
  if (await isAncestor(path, tip[1], before)) return { ok: true, pr: '' }

  const files = await conflictsBetween(path, before, tip[1])
  if (files.length) return { ok: false, reason: 'conflict', files }
  const checkedOut = await worktreeOf(path, branch)
  if (checkedOut && !(await worktreeIsClean(checkedOut))) return { ok: false, reason: 'dirty', detail: dirtyWords(branch, checkedOut) }

  const locally = () => mergeLane(path, branch, lane, false)
  if (!origin) return settled(await locally(), '')
  try {
    // GitHub merges what is on origin: the branch goes there first, with what was synced into it.
    await run('git', ['push', '--set-upstream', 'origin', `${branch}:${branch}`], path)
    const pr = (JSON.parse(await run('gh', rollupPrListArgs(from), path)) as OpenRollup[])[0]
    if (!pr) return settled(await pushed(path, branch, await locally()), '')
    if (pr.baseRefName !== branch) await run('gh', retargetPrArgs(pr.number, branch), path)
    if (pr.isDraft) await run('gh', readyPrArgs(pr.number, true), path).catch((err) => { if (!draftsRefused(err)) throw err })
    try {
      await run('gh', mergePrArgs(pr.number, tip[1]), path)
    } catch (err) {
      if (!mergeCommitsOff(err)) throw err
      return settled(await pushed(path, branch, await locally()), pr.url)
    }
    forgetRepoGithub(path)
    await fetchBranch(path, branch)
    const after = await commitOid(path, `refs/remotes/origin/${branch}`)
    if (!after || !(await isAncestor(path, tip[1], after))) return { ok: false, reason: 'failed', detail: `${pr.url} was merged, and origin's ${branch} doesn't show it yet` }
    const m = await moved(after, before)
    return m.ok ? { ok: true, pr: pr.url } : { ok: false, reason: 'dirty', detail: dirtyWords(branch, m.worktree) }
  } catch (err) {
    return { ok: false, reason: 'failed', detail: errText(err) }
  }
}

const dirtyWords = (branch: string, worktree: string) => `${branch} is checked out in ${worktree} with uncommitted changes — commit or clear them`

async function pushed(path: string, branch: string, outcome: MergeOutcome): Promise<MergeOutcome> {
  if (outcome.ok) {
    await run('git', ['push', 'origin', `${branch}:${branch}`], path)
    forgetRepoGithub(path)
  }
  return outcome
}

function settled(o: MergeOutcome, pr: string): ConvergeOutcome {
  if (o.ok) return { ok: true, pr }
  if (o.reason === 'conflict') return { ok: false, reason: 'conflict', files: o.conflictFiles }
  if (o.reason === 'dirty-worktree') return { ok: false, reason: 'dirty', detail: dirtyWords('the branch', o.worktree) }
  return { ok: false, reason: 'failed', detail: o.detail }
}

/** The hand-off of the session that settles a lane's conflicts. */
export function convergePrompt(i: { into: Pick<Project, 'key' | 'integrationBranch'>; lane: Pick<Project, 'key' | 'integrationBranch'>; contract: Pick<Project, 'key'> | null; repo: string; files: readonly string[] }): string {
  const { into, lane } = i
  return (
    `Settle the merge conflicts between ${lane.key} (branch ${lane.integrationBranch}) and ${into.key} (branch ${into.integrationBranch}) in ${i.repo}. They conflict in: ${i.files.slice(0, 20).join(', ')}${i.files.length > 20 ? ` and ${i.files.length - 20} more` : ''}. ` +
    `Fetch both, then in a scratch worktree with a detached HEAD at origin/${lane.integrationBranch}, merge origin/${into.integrationBranch} into it — a merge commit, never a rebase. ` +
    (i.contract ? `${i.contract.key} is the contract both sides were built against: its documents and tickets (GET http://localhost:43000/api/projects/${i.contract.key}) say who owns which file and what each seam looks like. Keep each owner's version of its files, and both sides' additions to a shared one. ` : 'Keep what each side set out to do: read both projects\' tickets where the diff alone does not say. ') +
    `Replace no stub and change no behaviour: that is ${into.key}'s own work. Run lint, typecheck and the tests of the files that conflicted, commit, push with git push origin HEAD:refs/heads/${lane.integrationBranch} (never forced), and remove the worktree. ` +
    `Merge no pull request: jTicket merges ${lane.key}'s once the branch no longer conflicts. Nobody is at the keyboard, so ask nothing. If the two sides contradict each other so that only the operator can choose, push nothing and say so as a comment on ${lane.key}'s last ticket.`
  )
}
