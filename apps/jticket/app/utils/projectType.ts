// What people are shown for a project's `mode` — its type.
//
// The two main types are Build (mode 'standard': tickets that get implemented,
// merged and reviewed) and Review (mode 'prreview': one GitHub pull request
// under review). Plan review (mode 'planreview') reviews one plan project's
// spec and ticket plan before its builds run. Monitor (mode 'monitor') is one
// run of a codebase's monitor — what it found. Research (mode 'research') is
// research questions ending in an outcome the operator chose. Backlog (mode
// 'backlog') is something to do, written down before it has a type. A
// codebase's two standing projects — builds carrying `standing`
// (app/utils/deploys.ts) — read **Pre-deploy** and **Post-deploy**, and an
// older per-audit project (mode 'predeploy', retired) reads **Audit board**;
// pass the project, not just its mode, wherever those two should be told
// from a build. Only the
// wording is here: the stored modes, the API and what each mode does keep their names, so nothing on disk or on the wire changed
// when 'standard' started reading "Build" and 'prreview' "Review".
//
// Import-free on purpose (mode is a plain string): the server's refusal
// messages read it too.

const PROJECT_TYPE_LABEL: Record<string, string> = {
  standard: 'Build',
  plan: 'Plan',
  todo: 'TODO list',
  predeploy: 'Audit board',
  'standing:predeploy': 'Pre-deploy',
  'standing:postdeploy': 'Post-deploy',
  prreview: 'Review',
  planreview: 'Plan review',
  monitor: 'Monitor',
  research: 'Research',
  backlog: 'Backlog',
}

/** A project's mode, or the project itself — which also says whether it is one of its codebase's standing two. */
export type ProjectTyped = string | null | undefined | { mode?: string | null; standing?: string | null }

function typeKey(of: ProjectTyped): string {
  if (!of || typeof of === 'string') return of ?? ''
  return of.standing === 'predeploy' || of.standing === 'postdeploy' ? `standing:${of.standing}` : (of.mode ?? '')
}

/** A badge or option label: "Build", "Review", "Plan"… An unknown mode reads as Build, as the store coerces it to 'standard'. */
export function projectTypeLabel(of: ProjectTyped): string {
  return PROJECT_TYPE_LABEL[typeKey(of)] ?? PROJECT_TYPE_LABEL.standard!
}

const PROJECT_TYPE_NOUN: Record<string, string> = {
  standard: 'build',
  plan: 'plan',
  todo: 'TODO',
  predeploy: 'audit board',
  'standing:predeploy': 'pre-deploy',
  'standing:postdeploy': 'post-deploy',
  prreview: 'review',
  planreview: 'plan review',
  monitor: 'monitor',
  research: 'research',
  backlog: 'backlog',
}

/** The type mid-sentence: "this is a review project", "auto mode drives build projects". */
export function projectTypeNoun(of: ProjectTyped): string {
  return PROJECT_TYPE_NOUN[typeKey(of)] ?? PROJECT_TYPE_NOUN.standard!
}
