# Contracts and stubs

`CONTRACT-STUB(TICK-n)` in the code marks a body that TICK-n will write: the seam around
it is settled, and others are building against it now. What it means for your ticket:

- **You write the contract** (the ticket says so): write each seam exactly as the ticket
  has it. A section **Settled by the operator** in it decides over the rest of the ticket;
  its code shows the shape, and the names follow the codebase. Each seam has a stub
  behind it that compiles, returns the right shape or throws, and carries the mark with
  the ticket that replaces it. Every existing test still passes.
- **You build a lane**: replace the stubs marked with your ticket and take each mark out.
  Leave the others: a sibling is writing them at this moment. Change only files the
  contract gives your lane. You may **add** to a seam — an optional field, a new function
  — and say so in the pull request. **Changing or removing** part of one breaks the lanes
  beside you, and the human approved it: file it as a HITL question, the way "A
  choice nobody settled" in [SKILL.md](../SKILL.md) files one, and build what you can on the seam as it stands.
- **You bring lanes together**: the lanes are merged already. Replace every stub left
  (`git grep -nE 'CONTRACT-STUB\(TICK-[0-9]+\)'` finds none), then run the contract's **Fit** checks.

How such work is cut, and what the contract ticket holds:
[to-jticket's contracts.md](../../to-jticket/reference/contracts.md).
