// The merge button. Squash-merges the PR's head branch onto its base (the
// integration branch) with plumbing — no checkout, the working tree is never
// touched — then deletes the head branch and moves the ticket to 'merged'. A
// PR bringing upstream history the base lacks lands as a real merge instead
// (mergedAs: 'merge'), so upstream stays an ancestor of the base.
// Everything stays local; pushing the integration branch is a separate,
// explicit action (the roll-up PR, POST /api/projects/:id/integration-pr).
//
// A PR whose head has no commit its base lacks (a ticket that changed
// nothing) is closed and answered 200 with `noop: true` — there is nothing to
// merge, and a refusal would leave a merge sweep with a PR it can never land.
//
// A conflict refuses cleanly: the repo is left exactly as it was, the PR is
// marked 'conflicted' with the files recorded, and the answer is a 409 —
// rebase the head branch onto the base, then merge again.
import { assertContractCanFinish } from '../../../utils/contractGate'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const store = loadStore()
  const pr = findPrRef(store, id)
  if (!pr) throw createError({ statusCode: 404, statusMessage: 'PR not found' })
  if (pr.status === 'merged') throw createError({ statusCode: 409, statusMessage: `${pr.key} is already merged` })
  if (pr.status === 'closed') throw createError({ statusCode: 409, statusMessage: `${pr.key} is closed — reopen it first` })

  const project = store.projects.find((p) => p.id === pr.projectId)
  if (!project) throw createError({ statusCode: 400, statusMessage: 'the PR\'s project is gone' })
  const path = resolveRepoDir(project.repo)

  // Merging finishes the ticket ('merged'): a research ticket passes the
  // findings gate first, a plan's Figure-out ticket the decision gate —
  // refused (409) before any git work.
  const gated = store.tickets.find((t) => t.id === pr.ticketId)
  if (gated && !isFinishedStatus(gated.status)) {
    await assertResearchCanFinish(store, { ...gated, status: 'merged' }, gated)
    await assertDecisionCanFinish(store, { ...gated, status: 'merged' }, gated)
    assertContractCanFinish(store, { ...gated, status: 'merged' }, gated)
  }

  // A PR with no commit its base lacks has nothing to land: closed as a
  // no-op, not refused — the ticket keeps the status its session gave it.
  const empty = await emptyPrHead(path, { head: pr.headBranch, base: pr.baseBranch })
  if (empty) {
    pr.status = 'closed'
    pr.conflictFiles = []
    pr.updatedAt = now()
    saveStore(store)
    return {
      ...withPrDerived(store, pr, path),
      ...empty,
      noop: true,
      why: `${pr.headBranch} has no commits that ${pr.baseBranch} lacks — nothing to merge, so ${pr.key} was closed`,
    }
  }

  // The squash commit reads like the PR: title as subject, description as body.
  const message = pr.description ? `${pr.title}\n\n${pr.description}` : pr.title
  const result = await squashMergePr(path, { head: pr.headBranch, base: pr.baseBranch, message })

  const ts = now()
  if (!result.ok) {
    pr.status = 'conflicted'
    pr.conflictFiles = result.conflictFiles
    pr.updatedAt = ts
    saveStore(store)
    throw createError({
      statusCode: 409,
      statusMessage: `merge conflicts in: ${result.conflictFiles.join(', ')}`.slice(0, 500),
    })
  }

  pr.status = 'merged'
  pr.conflictFiles = []
  pr.mergeCommit = result.commit
  pr.mergeParent = result.parent
  pr.mergedAt = ts
  pr.updatedAt = ts

  // Merging the PR is the event that means the ticket landed.
  const ticket = store.tickets.find((t) => t.id === pr.ticketId)
  if (ticket) {
    ticket.completedAt = stampCompletion(ticket, 'merged', ts)
    ticket.status = 'merged'
    ticket.updatedAt = ts
  }

  saveStore(store)
  return {
    ...withPrDerived(store, pr, path),
    headDeleted: result.headDeleted,
    headWorktree: result.headWorktree,
    mergedAs: result.mergedAs,
  }
})
