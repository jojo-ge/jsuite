# Architecture Decision Records

The decisions about this app's code that the code alone cannot explain: what
was decided, why, and what was rejected. One decision per file, numbered in
order.

## The register

| # | Decision |
|---|---|
| [0001](0001-mutation-composables-share-one-factory.md) | Mutation composables share one `useMutation` factory |
| [0002](0002-mutations-own-their-cache-invalidation.md) | Mutations own their cache invalidation |
| [0003](0003-read-composables-share-query-factories.md) | Read composables share query factories |
| [0004](0004-the-ui-layer-has-its-own-types-and-imports-nothing-from-the-server.md) | The UI layer has its own types and imports nothing from the server |
| [0005](0005-the-handler-context-supplies-the-database-and-the-time.md) | The handler context supplies the database and the time |
| [0006](0006-e2e-specs-seed-through-factories.md) | E2E specs seed through factories |
| [0007](0007-cross-boundary-types-are-twinned-policy-is-shared.md) | Cross-boundary types are twinned, policy is shared |
| [0008](0008-reads-modules-sit-beside-services.md) | Reads modules sit beside services |
| [0009](0009-responses-carry-answers-not-ingredients.md) | Responses carry answers, not ingredients |
| [0010](0010-what-earns-a-doc-its-place.md) | What earns a doc its place |
| [0011](0011-the-server-owns-now.md) | The server owns "now" |
| [0012](0012-response-types-describe-json.md) | Response types describe JSON |
| [0013](0013-zod-schemas-are-the-input-rules.md) | Zod schemas are the input rules |
| [0014](0014-how-fast-a-vulnerable-dependency-is-fixed.md) | How fast a vulnerable dependency is fixed |
| [0015](0015-app-code-calls-the-api-through-apifetch.md) | App code calls the API through `apiFetch` |

## The rules

**What earns a record.** A decision that is hard to reverse, surprising without
its context, and the result of a real trade-off. If any of the three is
missing, it needs no record: the code says what the app does. The decision
about docs in general is [0010](0010-what-earns-a-doc-its-place.md).

**The format.** A file is `NNNN-slug.md`, the slug the decision in a few words.
It opens with a title that states the decision, then a few sentences: the
context, what was decided, and why. **Considered options** and **Consequences**
are sections only when they earn their place. A record describes the code as it
is; it carries no history of how it got there.

**Taking a number.** Take the next free number, and free means free on every
branch, not only this one. `ls docs/adr` answers what this branch holds, not what
an unmerged branch has already claimed. Before writing the file, ask git:

```sh
for b in $(git branch --format='%(refname:short)'); do
  git ls-tree -r --name-only "$b" -- docs/adr/
done | grep -oE '[0-9]{4}' | sort -u | tail -3
```

A number that a branch cited and never merged stays a gap: issuing it again
would make the branch history lie.

**Citing a record.** Code and docs cite a record by number, `ADR-0005`, or by a
link to its file. The reasoning a comment leans on is said in the comment too,
so the citation is where to read more, not the whole argument.

**When a decision changes.** The code moves first. Then write a new record for
the new decision, list the old approach in its **Considered options** ("we did
this, and dropped it, because…"), delete the old record, and repoint every
citation of it in the same commit. Git keeps the old file. A record is never
patched in place with a dated note.

## What keeps it whole

`bin/lib/adr-register-guard.ts`, run by `check`, holds three checks over the
files git tracks, so a file not yet `git add`ed is invisible to it:

- **No number is claimed twice:** two `docs/adr/NNNN-*.md` files sharing a
  number fail.
- **Every cited number has a file:** an `ADR-NNNN` written anywhere in the
  tracked tree with no file behind it fails, naming the file and the line.
- **Every linked path lands on a file:** a link into `docs/adr/` that names a
  file git does not track fails, whether it is written from the repo root or
  as a bare sibling from inside this folder. When only the slug went stale,
  the message names the file that number carries now.

The guard cannot tell whether a citation names the decision its author meant.
A renumbering that moves a decision to a number another decision used to hold
passes it, which is why a number is never issued twice.
