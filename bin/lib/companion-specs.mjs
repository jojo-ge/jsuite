// Companion specs of a branch (TICK-1856): specs in apps/jticket/tests that
// read files far from the ones that turn them red. A ticket that changed a
// file under stub/ or a skill ran its own specs, never these, and the
// integration tip went red. `./jsuite verify --light` adds the rows that the
// branch's changed files call for; the full form runs every spec anyway, and
// names them in `--dry-run`.
//
// A new case is one more row here and its spec named in CLAUDE.md's
// Verification section (tests/suiteDocs.test.ts fails until it is).
//
// Pure: no git, no disk. bin/verify.mjs finds the changed files.

const SUITE_DOCS = 'tests/suiteDocs.test.ts'
const SUITE_WIRING = 'tests/suiteWiring.test.ts'
const NAMES_EXIST = 'it checks that the docs, the skills and the site name only endpoints, pages and skills that exist'
const WIRING_AGREES = 'it checks that the launcher, the edge, the shared packages and the skill manifest agree'

/**
 * `changedPrefix` is from the repo root; `spec` is from apps/jticket, as
 * `pnpm test` takes it; `why` is the clause printed after the changed file.
 */
export const COMPANION_SPECS = [
  {
    changedPrefix: 'stub/',
    spec: 'tests/stubNew.test.ts',
    why: 'it reads every file a made app is copied from (no jTicket key, the rename, the skills, the ADRs, the lockfiles)',
  },
  ...['CLAUDE.md', '.claude/skills/', 'apps/jticket/.claude/skills/', 'www/', 'docs/', 'apps/jticket/server/api/'].flatMap(
    (changedPrefix) => [
      { changedPrefix, spec: SUITE_DOCS, why: NAMES_EXIST },
      { changedPrefix, spec: SUITE_WIRING, why: WIRING_AGREES },
    ],
  ),
]

/** The specs `paths` call for, each once, in table order, with the first changed file that did and the row's why. */
export function companionsOf(paths) {
  const found = new Map()
  for (const { changedPrefix, spec, why } of COMPANION_SPECS) {
    if (found.has(spec)) continue
    const file = paths.find((p) => p.startsWith(changedPrefix))
    if (file !== undefined) found.set(spec, { spec, file, why })
  }
  return [...found.values()]
}
