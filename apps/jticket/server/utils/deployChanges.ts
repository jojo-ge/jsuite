// What a deploy's window changed — the release notes' raw material, read off
// git and GitHub and joined to jTicket's own records: every commit on the
// deployed branch's own line, every pull request merged in the window, and
// for each the project whose integration branch it carried (with the tickets
// that project finished by then) or the one ticket whose own branch it was.
// What jTicket can't place is listed as it is, so the notes leave nothing
// out. Reads only: git log / rev-list / diff, and one `gh pr list`.
//
// The rules (which PR a subject names, which tickets a merge shipped) are
// app/utils/deploys.ts; this file only asks git and gh.
import { mergedBranchOf, prNumberOf, ticketsShippedBy, type ChangeCommit, type ChangePr, type ChangeTicket, type Deploy } from '../../app/utils/deploys'
import { projectTypeLabel } from '../../app/utils/projectType'
import { projectRepoPath } from './codebases'
import { resolveRepoDir, run } from './github'
import type { Project, Store, Ticket } from './store'

/** The first-parent line is what a reader of release notes follows; a window is rarely longer. */
const COMMITS_MAX = 500
const PRS_ASKED = 300

export interface DeployChanges {
  deploy: string
  base: string
  head: string
  /** '' when the window could be read; else why not (a commit git doesn't have) — everything below is then empty. */
  problem: string
  /** Every commit in the window, however it got there. */
  commitCount: number
  /** `git diff --shortstat` over the window, as git says it. */
  stat: string
  /** The deployed branch's own line, newest first (capped). */
  commits: ChangeCommit[]
  /** The pull requests merged in the window, newest first, each with what jTicket knows it carried. */
  prs: ChangePr[]
  /** Commits on that line that merged no pull request — pushed straight to the branch. */
  direct: ChangeCommit[]
  /** '' when GitHub answered; else why the PR titles and branches come from commit subjects alone. */
  ghError: string
}

interface GhMerged {
  number: number
  title: string
  url: string
  headRefName: string
  mergedAt: string
  mergeCommit?: { oid?: string } | null
}

const ticketLine = (t: Ticket): ChangeTicket => ({ key: t.key, title: t.title, type: t.type, labels: t.labels, completedAt: t.completedAt })
const keyNumber = (key: string) => Number(key.split('-').pop()) || 0

async function tryGit(args: string[], cwd: string): Promise<string | null> {
  try {
    return await run('git', args, cwd)
  } catch {
    return null
  }
}

/** What jTicket knows a merged branch carried: a project's integration branch, or a ticket's own. */
function carriedBy(store: Store, projects: Project[], branch: string, mergedAt: string, previousMergedAt: string): Pick<ChangePr, 'project' | 'tickets'> {
  if (!branch) return { project: null, tickets: [] }
  const describe = (p: Project) => ({ key: p.key, title: p.title, type: projectTypeLabel(p) })
  const project = projects.filter((p) => p.integrationBranch.trim() === branch).sort((a, b) => keyNumber(b.key) - keyNumber(a.key))[0]
  if (project) {
    const mine = store.tickets.filter((t) => t.projectId === project.id && !t.plannedFor)
    const shipped = ticketsShippedBy(mine, mergedAt, previousMergedAt).sort((a, b) => keyNumber(a.key) - keyNumber(b.key))
    return { project: describe(project), tickets: shipped.map(ticketLine) }
  }
  const ids = new Set(projects.map((p) => p.id))
  const ticket = store.tickets.find((t) => t.branch === branch && !!t.projectId && ids.has(t.projectId))
  if (!ticket) return { project: null, tickets: [] }
  const owner = projects.find((p) => p.id === ticket.projectId)
  return { project: owner ? describe(owner) : null, tickets: [ticketLine(ticket)] }
}

/** GET /api/deploys/:key/changes — the window, read now. */
export async function deployChanges(store: Store, deploy: Deploy): Promise<DeployChanges> {
  const out: DeployChanges = { deploy: deploy.key, base: deploy.base, head: deploy.head, problem: '', commitCount: 0, stat: '', commits: [], prs: [], direct: [], ghError: '' }
  const cwd = resolveRepoDir(deploy.repo)
  for (const sha of [deploy.base, deploy.head]) {
    if ((await tryGit(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], cwd)) === null) {
      out.problem = `git has no commit ${sha} in ${deploy.repo} — fetch, or correct the deploy's window`
      return out
    }
  }
  const range = `${deploy.base}..${deploy.head}`
  const windowShas = new Set(((await tryGit(['rev-list', range], cwd)) ?? '').split('\n').filter(Boolean))
  out.commitCount = windowShas.size
  out.stat = ((await tryGit(['diff', '--shortstat', range], cwd)) ?? '').trim()
  const log = (await tryGit(['log', '--first-parent', `--max-count=${COMMITS_MAX}`, '--format=%H%x1f%s%x1f%an%x1f%aI', range], cwd)) ?? ''
  out.commits = log.split('\n').filter(Boolean).map((row) => {
    const [sha = '', subject = '', author = '', date = ''] = row.split('\x1f')
    return { sha, subject, author, date, pr: prNumberOf(subject) }
  })
  out.direct = out.commits.filter((c) => c.pr === null)

  let merged: GhMerged[] = []
  try {
    merged = JSON.parse(await run('gh', ['pr', 'list', '--state', 'merged', '--limit', String(PRS_ASKED), '--json', 'number,title,url,headRefName,mergedAt,mergeCommit'], cwd)) as GhMerged[]
  } catch (err: any) {
    out.ghError = String(err?.statusMessage ?? err?.message ?? err).slice(0, 300)
  }
  const projects = store.projects.filter((p) => projectRepoPath(p) === deploy.repo)
  const bySubject = new Map(out.commits.filter((c) => c.pr !== null).map((c) => [c.pr!, c]))
  const inWindow = merged.filter((pr) => (pr.mergeCommit?.oid && windowShas.has(pr.mergeCommit.oid)) || bySubject.has(pr.number))
  // A branch that lands again and again (a standing project's) credits each ticket to one merge: the one after it finished.
  const previousMerge = (pr: GhMerged) =>
    merged
      .filter((other) => other.headRefName === pr.headRefName && other.number !== pr.number && other.mergedAt < pr.mergedAt)
      .map((other) => other.mergedAt)
      .sort()
      .pop() ?? ''
  const seen = new Set<number>()
  for (const pr of inWindow) {
    seen.add(pr.number)
    out.prs.push({ number: pr.number, title: pr.title, url: pr.url, branch: pr.headRefName, mergedAt: pr.mergedAt, ...carriedBy(store, projects, pr.headRefName, pr.mergedAt, previousMerge(pr)) })
  }
  // What GitHub didn't list (gh down, or more merged PRs than were asked for): the commit subject still names the PR.
  for (const [number, commit] of bySubject) {
    if (seen.has(number)) continue
    const branch = mergedBranchOf(commit.subject)
    out.prs.push({ number, title: commit.subject, url: '', branch, mergedAt: commit.date, ...carriedBy(store, projects, branch, '', '') })
  }
  out.prs.sort((a, b) => b.mergedAt.localeCompare(a.mergedAt))
  return out
}
