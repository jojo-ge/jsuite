// A session that a run starts decides and records; it asks nothing (ADR 0007,
// "Decide and record"; TICK-2057). The one text of that rule for the hand-offs
// a run sends. A hand-off that opens with /jimplement or /jorchestrate only
// names it: those skills state it themselves, and such a hand-off is kept
// short (handoff.ts).
//
// Not for a session that is there to ask: a HITL ticket the operator launches,
// a Figure-out, a slot connection that no run started, anything dispatched by
// hand.
//
// Pure, and one line each: herdr submits a hand-off as typed input.

const API = 'http://localhost:43000'

/** How the record of a choice starts, wherever it is written. */
export const DECIDED_MARK = '**Decided during the run:**'

/**
 * The rule in full. `record` = where this session writes a choice down;
 * `stuck` = what it does when it cannot go on without the operator's answer.
 */
export function decideRule(projectKey: string, record: string, stuck: string): string {
  return [
    'Decide, record, do not ask: at a choice that nobody settled, take the option you would recommend, at once.',
    record,
    'What a feature does or is called is yours to decide too, when the ticket and the decision docs do not say; record it the same way.',
    'Three kinds of choice are never yours: (1) hard to undo — it deletes or overwrites data, changes production, or a revert cannot put it back; (2) money, accounts, secrets — a purchase, a login, a credential, or anything sent or published outside this Mac under the operator\'s name; (3) facts only the operator knows — company details, legal text, contact addresses, real names.',
    `For any of the three, file a HITL ticket in ${projectKey} with the question and your recommendation (POST ${API}/api/tickets with "labels": ["hitl", "review:question"]), then do the rest of your work.`,
    stuck,
  ].join(' ')
}

/** Where a ticket's session records a choice. */
export const ticketRecord = (ticketKey: string): string =>
  `Write it in a comment on ${ticketKey} that starts "${DECIDED_MARK}", with the choice and the reason, and put the same lines in its pull request's description.`

/**
 * How a ticket that cannot go on without the operator's answer is closed out:
 * the engine dispatches no ticket twice, so what is left is a new ticket and
 * its own ends done. `closes` = who marks it done: an implementer subagent
 * leaves that to its orchestrator.
 */
export function closeOutSteps(ticketKey: string, projectKey: string, closes: 'session' | 'orchestrator' = 'session'): string {
  const done = closes === 'session' ? `mark ${ticketKey} done` : `report back, saying so: your orchestrator marks ${ticketKey} done`
  return (
    `When a part of ${ticketKey} cannot go on without the answer, close it out in this order: ` +
    `(1) file what is left as a new AFK ticket in ${projectKey}, with the HITL ticket in its blockedBy; ` +
    `(2) add that new ticket to the blockedBy of each open ticket that ${ticketKey} blocks; ` +
    `(3) open the pull request of the work that is done, if there is any, and ${done}.`
  )
}

/** The rule for a merge sweep, which has no ticket of its own. */
export function sweepDecideRule(projectKey: string): string {
  return decideRule(
    projectKey,
    `Write it in a comment on the ticket of the PR it is about that starts "${DECIDED_MARK}", with the choice and the reason, and put the same lines in that PR's description (PATCH ${API}/api/prs/<key>) before you merge it; a choice about no PR goes in your report's "summary".`,
    'A PR that cannot land without the answer stays unmerged, like one you could not merge: name the HITL ticket as its reason in your report. What is said above about merging later PRs after it still holds.',
  )
}

/**
 * The rule for the slot connection a run starts while it waits for its slot:
 * the last word over the connect hand-off and the worktree guide, which both
 * say to ask. `slot` = the slot's value ('' = jTicket could not read it).
 */
export function connectDecideRule(projectKey: string, slot = ''): string {
  const report = `{"blocked": "<one sentence: what stops it>"${slot ? `, "slot": "${slot}"` : ''}}`
  return (
    `${projectKey}'s run started this connection and waits on it, and nobody is watching this pane. So wherever the guide or the text above says to stop, to ask me or only to say so, this holds instead. ` +
    decideRule(
      projectKey,
      `Write it in the "notes" of the link you record, on a line that starts "${DECIDED_MARK}", with the choice and the reason.`,
      `If you end with no link recorded — the answer is missing, the slot has uncommitted changes, the guide gives this project no worktree, or anything else stops you — POST ${API}/api/projects/${projectKey}/worktree with JSON ${report} and stop: the run takes it from there, or pauses and gives your reason.`,
    )
  )
}
