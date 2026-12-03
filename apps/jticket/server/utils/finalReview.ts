// A build's final review, read for the project page and a graph briefing
// (app/utils/finalReview.ts holds the reading; this gathers what it needs:
// the branch tip from git, and — for a record from before it kept the head
// its reviewers read — that head off the review record).

import { finalReviewFact, type FinalReviewFact } from '../../app/utils/finalReview'
import { resolveRepoDir } from './github'
import { branchOid } from './gitBranch'
import { reviewHead } from './reviewStore'
import type { Project, Store } from './store'

/** The integration branch's tip, or null when there's none to read. */
async function branchTip(project: Project): Promise<string | null> {
  const branch = project.integrationBranch.trim()
  if (!branch || !project.repo.trim()) return null
  try {
    return await branchOid(resolveRepoDir(project.repo), branch)
  } catch {
    return null
  }
}

/** A build's final review as a fact; null for any other project type. */
export async function readFinalReview(store: Store, project: Project): Promise<FinalReviewFact | null> {
  if (project.mode !== 'standard') return null
  const auto = project.auto ?? null
  // Every ticket, not just the build's: a fix ticket is read by its key wherever it sits.
  const fact = finalReviewFact({ auto, tickets: store.tickets, branchTip: auto?.finalReview ? await branchTip(project) : null })
  if (fact.last && !fact.last.head) fact.last.head = await reviewHead(fact.last.reviewKey).catch(() => '')
  return fact
}

/** The fact from the stored record alone — no git, no review file: the branch tip unknown, so never stale. What a briefing shows when the full read is slow. */
export function storedFinalReview(store: Store, project: Project): FinalReviewFact | null {
  return project.mode === 'standard' ? finalReviewFact({ auto: project.auto ?? null, tickets: store.tickets }) : null
}
