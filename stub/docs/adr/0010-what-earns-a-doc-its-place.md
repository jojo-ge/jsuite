# What earns a doc its place

**A doc earns its place only if it carries knowledge the code cannot.** Three
kinds qualify:

- a **decision** and the alternatives it rejected;
- a **recipe** for work not yet done;
- a **fact about the outside world**: a vendor's behaviour, a device matrix, a
  constraint no file in the repo can state.

A doc that narrates work already in `git log` is deleted when the work ships.
The test is what a doc carries, not how old it is, who links it, or whether
its ticket is closed.

## Considered options

- **A tense rule: a doc stays only if it describes what is true now.**
  Rejected. A design brief describes work not yet done, so it is false in the
  present tense by construction, and that is when it is most valuable.
- **A reachability rule: a doc stays if something that stays links to it.**
  Rejected as the retention rule. It is the one rule a machine can check, but
  it is a proxy: a doc can be linked and wrong, and a doc that carries a real
  decision can sit unlinked. It survives as the backstop instead.
- **An expiry rule: a brief goes when its ticket closes.** Rejected. It
  removes judgement, and with it the rare brief that turned out to carry a
  decision.

## Consequences

- Docs are sorted by what they carry, not by the stage of work that produced
  them. A brief that carries a decision is promoted into this register; the
  rest go when their work ships.
- Applying the rule is a judgement every time. The machine checks only the
  backstop: `doc-corpus-guard` (`bin/lib/doc-corpus-guard.ts`, run by
  `check`) fails a link that points at nothing and a doc nothing reaches, and
  `adr-register-guard` fails a citation of an ADR that is not there.
- A few docs are read by name, not found by a link: the guard lists them in
  `ENTRY_POINT_DOCS`, each with its reason. Every other doc is reached from
  one of them, or deleted.
