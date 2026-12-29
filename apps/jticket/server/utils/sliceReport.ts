// The slice report's hand-off prompt — what one session is told between a
// run plan's steps, so the next implement step's sessions can read what the
// slice built and decided instead of reconstructing it from the diff. Pure
// (no Nuxt, no store): the engine (autoLoop.ts) gathers the inputs; the
// `jslice-report` skill carries the writing contract, how the slice is read
// from git and how to report back — the hand-off is short enough to run as
// that skill's command (app/utils/handoff.ts).
export interface SliceReportInput {
  project: { key: string; title: string; repo: string; integrationBranch: string }
  /** The implement step (1-based) that reads this report. */
  step: number
  /** The integration tip the slice runs from (the last report's checkpoint, or the plan's start) … */
  from: string
  /** … to the tip now. */
  tip: string
  /** The tickets the slice landed (implement and fix tickets of the steps since the last report). */
  tickets: string[]
  /** The jReview reviews the slice ran (consensus and architectural). */
  reviews: string[]
  /** The previous slice report (DOC-n), for the chain. */
  previousDoc: string | null
  /** The job's id (its dispatch time), echoed in its report so a replaced session's is never taken for it. */
  job?: string
}

/** One line — herdr submits the prompt as typed input. */
export function sliceReportPrompt({ project, step, from, tip, tickets, reviews, previousDoc, job = '' }: SliceReportInput): string {
  const range = from && tip ? `${from.slice(0, 12)}..${tip.slice(0, 12)}` : `the commits since ${from.slice(0, 12) || 'the plan started'}`
  return [
    `/jslice-report ${project.key} step=${step} from=${from} to=${tip}${previousDoc ? ` previous=${previousDoc}` : ''}${job ? ` job=${job}` : ''}`,
    `— jTicket's run plan waits on this before implement step ${step}: what landed on ${project.integrationBranch} in ${range}, in ${project.repo}.`,
    `Don't ask questions — nobody is watching this pane.`,
    // Last: a long slice's list is the part a typed hand-off leaves for the session to fetch.
    `The slice's tickets: ${tickets.join(', ') || 'none recorded'}${reviews.length ? `; its reviews: ${reviews.join(', ')}` : ''}.`,
  ].join(' ')
}
