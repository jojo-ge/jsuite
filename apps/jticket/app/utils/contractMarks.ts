// The labels, the mark in the code and the role names that contracts are read
// by. A file of its own, importing nothing: graphs.ts, graphRun.ts and
// graphQuestions.ts read these too, and contracts.ts is built on those.

/** The ticket on a contract build that the operator closes to approve it. */
export const CONTRACT_LABEL = 'contract:approval'
/** The HITL ticket the operator settles a contract's decisions on, on the build's Contract tab, before any of its code is written (contractPage.ts). */
export const DECISIONS_LABEL = 'contract:decisions'
/** The AFK ticket jTicket files when an answer changes after the contract's code was begun. */
export const CHANGE_LABEL = 'contract:change'
/** A HITL ticket that holds the release of the build it is on, and no build. */
export const RELEASE_LABEL = 'release:check'
/** What stands behind a seam nobody has built yet, in the code: `CONTRACT-STUB(TICK-n)`, naming the ticket that replaces it. */
export const STUB_MARK = 'CONTRACT-STUB'
/** The mark with its ticket, as `git grep -E` and a person reading find it: prose about stubs is none. */
export const STUB_PATTERN = `${STUB_MARK}\\(TICK-[0-9]+\\)`

export type BuildRole = 'contract' | 'lane' | 'convergence' | 'build'

export const ROLE_LABEL: Record<Exclude<BuildRole, 'build'>, string> = { contract: 'Contract', lane: 'Lane', convergence: 'Convergence' }
export const ROLE_HINT: Record<Exclude<BuildRole, 'build'>, string> = {
  contract: 'Writes the shared interfaces first, with stubs. You approve it, and every lane after it starts at once.',
  lane: 'Built against the contract, side by side with the other lanes.',
  convergence: "Merges the lanes' pull requests, replaces the stubs and proves the pieces fit.",
}
