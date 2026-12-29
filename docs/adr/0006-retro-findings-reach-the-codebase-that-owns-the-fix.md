# 0006. Retro findings reach the codebase that owns the fix

- Status: Accepted
- Date: 2026-12-29
- Decision doc: [DOC-414 — Retro findings reach the codebase that owns the fix: decisions](https://jticket.local/e/retro-findings-reach-the-codebase-that-owns-the-fix-decisions)
- Plan: PROJ-192 (Run time and gate health in jTicket)
- Corrected in part by: [0008](0008-plan-review-1-corrections.md) (Decision 4) and [0009](0009-plan-review-2-corrections.md) (Decisions 4 and 5)

## Context

On 2026-12-29 the store held 44 retro findings, all from tnt's retros, and jSuite's Retros page was empty. Of the open ones, 23 need their fix in jSuite: 22 were covered by jSuite tickets with no link, and RF-3 was already fixed. Another 6 need their fix in tnt: 5 were fixed by merged tickets with no link, and only RF-33 had no ticket. Five filed findings pointed at tickets that had been merged into others and could never read fixed.

The causes are in the model: a finding belongs to the codebase whose retro reported it, can be filed only there, and is linked one to one with a ticket.

## Decision

- **Owner:** a finding names the codebase that owns its fix. The retro session names it from the codebases jTicket knows; with none named, it is the codebase that reported the finding. The operator can change it on the Retros page, but not while the finding's ticket is open. The finding still records which projects saw it. A codebase's settings in jTicket, such as its worktree guide, count as that codebase.
- **Two codebases, two findings:** a fix that needs a change in two codebases is reported as one finding each, naming the other. A retro reads the findings of every codebase it can name as owner, so one engine problem seen from two codebases stays one finding.
- **One ticket, many findings:** a ticket links any number of findings, and when it finishes all of them read fixed. A finding has one ticket at a time.
- **The operator files:** they tick findings on the Retros page and file them as one ticket on a project of the owning codebase. A retro never makes or proposes a ticket.
- **Links to existing tickets:** a field on the ticket, set by a session or the operator, links findings to any ticket that exists. A ticket that is deleted or has no project holds no finding, so the finding reads open again. A session that merges one ticket into another moves the links.
- **One-time step:** it links 32 findings to the tickets that really cover them, sets jSuite as owner of the engine findings and dismisses RF-3. It can be run again with the same result. The table of links is in the decision doc and is checked against the tickets when the build runs.
- **Fixed, and open again:** a finding is fixed when its ticket finishes. Seen again on code that had the fix, the same finding reopens with its history and old ticket. The retro session judges whether the session that shows the problem ran with the fix, and jTicket refuses to reopen for a session that ran before the ticket finished. A dismissed finding stays dismissed and counts the sighting.
- **The page lists by owner:** a codebase's Retros page lists what that codebase must fix, whoever reported it. A second, folded section lists what its own retros reported for other codebases, with owner and status.
- **Risk:** nothing here is high risk, the one-time step included.

## Options rejected

- An owner worked out from file paths in the text; an owner only the operator can set; a finding with two owners.
- One ticket per finding; a finding that waits for several tickets.
- Tickets a retro files by itself, or proposes for approval.
- Links read from a "Covers: RF-n" line: a ticket that only mentions a finding could close it.
- A finding that stays filed on an empty ticket.
- A new finding for a problem that comes back.
- "Fixed" only once the pull request is on the default branch, or only once later retros are silent. Most findings were seen once, so silence proves little.
- One list for all codebases; a page that hides what was reported for others.

## Consequences

- An engine finding from a tnt retro shows on jSuite's Retros page, can be filed there with others as one ticket, and reads fixed with them when that ticket finishes.
- A ticket finishes when it merges into its build's branch, so until that build is on the default branch other runs can still hit the old problem. Those sightings must not reopen the finding.
- After the one-time step, RF-33 is the one finding open with no ticket. Its owner is tnt.
- The work is one build, PROJ-214, in the graph's main line.
