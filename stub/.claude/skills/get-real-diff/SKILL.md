---
name: get-real-diff
description: Show the "real" code diff on the current branch — the change to actual source, excluding tests, docs, migrations, stories, and generated/lock files. Use when the user asks for "the code diff", "the real diff", "what changed not counting tests/docs", a branch review summary, or wants the signal-only diffstat against the main branch.
---

# Get the real diff

Show the code diff on the current branch versus the main branch, excluding
noise that inflates a review (tests, docs, migrations, Storybook stories,
lock/generated files). The goal is **signal**: what actual source changed.

## What "main branch" means

This repo's main branch is `main`. Diff against the **merge-base**, not the
tip, so unrelated commits that landed on `main` after this branch forked
don't pollute the diff:

```sh
base=$(git merge-base main HEAD)
```

If the user is reviewing a different base (e.g. another branch or a specific
commit), substitute it for `main`.

## Exclusion pathspecs

Always exclude these globs. They're git pathspec exclusions appended to the
`git diff` command:

```
':(exclude)**/*.test.ts' ':(exclude)**/*.spec.ts'
':(exclude)test/**' ':(exclude)**/tests/**' ':(exclude)**/__tests__/**'
':(exclude)docs/**' ':(exclude)**/*.md'
':(exclude)**/migrations/**' ':(exclude)server/database/migrations/**'
':(exclude)**/*.stories.ts'
':(exclude)*.lock' ':(exclude)pnpm-lock.yaml' ':(exclude)skills-lock.json'
```

Tune these to the request — if the user explicitly wants docs or migrations
counted, drop the matching exclusion.

## Steps

1. **Confirm the base.** Print the merge-base and the branch's commits so the
   scope is visible:

   ```sh
   base=$(git merge-base main HEAD)
   echo "merge-base: $base"
   git log --oneline "$base"..HEAD
   ```

2. **Diffstat first.** Run a `--stat` diff with the exclusions to get the
   per-file picture and grand total (`N files changed, +X / -Y`):

   ```sh
   base=$(git merge-base main HEAD)
   git diff --stat "$base"..HEAD -- . <exclusion pathspecs from above>
   ```

   The stat list can be long — read it fully (page with `head`/`tail` if
   needed) before summarizing.

3. **Summarize for the user.** Lead with the grand total
   (`N files, +X / -Y → net ±Z lines`), then group the changed files into a
   few themes (new modules, deletions/retirements, renames, etc.) so the shape
   of the change is obvious at a glance. Renames with tiny line counts are
   noise — call them out as a group, not file by file.

4. **Offer the full diff.** End by offering to dump the actual `git diff` (drop
   `--stat`) for any single theme or file the user wants to read in detail.

## Notes

- This is read-only — never stage, commit, or modify anything.
- If `git merge-base` returns nothing (branch is `main`, or no common
  ancestor), fall back to diffing against `origin/main` or ask the user for
  the base.
