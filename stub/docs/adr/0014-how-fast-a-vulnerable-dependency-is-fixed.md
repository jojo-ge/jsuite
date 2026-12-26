# How fast a vulnerable dependency is fixed

A dependency with a known vulnerability is fixed within a time limit that its
severity sets. Every other dependency is updated once a month.

## The limits

| Severity | Fix within |
| --- | --- |
| Critical | 7 days |
| High | 30 days |
| Medium | 90 days |
| Low | The next routine update |

**The clock starts when the app's dependency scanner reports the advisory**,
not when the advisory is published upstream. The severity is the one the
scanner gives; a change of severity changes the limit from the date of that
change.

A fix is a version in the lockfile on the default branch that the scanner no
longer flags. A bump of the parent package, or a floor in the `overrides:`
block of `pnpm-workspace.yaml`, both count.

## The routine update

Once a month, the dependencies move to their latest versions that pass the
release-age window and the trust policy below. Low advisories close in this
update.

## Exceptions

An exception is a snooze in the scanner with a written reason. The reason
names the advisory, says why the fix cannot ship within the limit, and gives a
review date. A snooze without all three is no exception, and the limit still
runs. A finding that does not apply to the app (a dev-only path, code the app
never reaches) is dismissed, and its reason says why.

## The controls that support it

Two local controls stop a bad package or a leaked secret before the scanner
sees it, so they shorten the window the limits bound:

- **Release age and trust policy.** `pnpm-workspace.yaml` sets
  `minimumReleaseAge: 4320` (three days) and `trustPolicy: no-downgrade`. pnpm
  refuses a version younger than the window, or one with weaker trust evidence
  than its predecessor. A security fix younger than the window goes in
  `minimumReleaseAgeExclude:` with its reason, as the file says.
- **Secret scan.** `.husky/pre-commit` runs gitleaks 8.25.0 or later over the
  staged changes and stops the commit on a hit.
