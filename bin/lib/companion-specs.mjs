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

const STUB_NEW = 'tests/stubNew.test.ts'
const SUITE_DOCS = 'tests/suiteDocs.test.ts'
const SUITE_WIRING = 'tests/suiteWiring.test.ts'
const NAMES_EXIST = 'it checks that the docs, the skills and the site name only endpoints, pages and skills that exist'
const WIRING_AGREES = 'it checks that the launcher, the edge, the shared packages and the skill manifest agree'

/**
 * `changedPrefix` is from the repo root: a folder (`stub/`) or the start of a
 * name (`bin/lib/stub.`) takes in what begins with it, any other is that one
 * file (`jsuite`, which `jsuite-x` is not); `spec` is from apps/jticket, as
 * `pnpm test` takes it; `why` is the clause printed after the changed file.
 */
export const COMPANION_SPECS = [
  {
    changedPrefix: 'stub/',
    spec: STUB_NEW,
    why: 'it reads every file a made app is copied from (no jTicket key, the rename, the skills, the ADRs, the lockfiles)',
  },
  ...['bin/stub.mjs', 'bin/lib/stub.', 'bin/stub-nuxt-ui/'].map((changedPrefix) => ({
    changedPrefix,
    spec: STUB_NEW,
    why: 'it runs the wizard and holds its Nuxt UI option to the stub it is laid over',
  })),
  { changedPrefix: 'README.md', spec: SUITE_DOCS, why: NAMES_EXIST },
  ...['CLAUDE.md', '.claude/skills/', 'apps/jticket/.claude/skills/', 'www/', 'docs/', 'apps/jticket/server/api/'].flatMap(
    (changedPrefix) => [
      { changedPrefix, spec: SUITE_DOCS, why: NAMES_EXIST },
      { changedPrefix, spec: SUITE_WIRING, why: WIRING_AGREES },
    ],
  ),
  ...['jsuite', 'Caddyfile', 'docker-compose.yml', 'package.json', 'apps/jticket/j-setup', 'bin/stub.mjs', 'bin/lib/stub.'].map((changedPrefix) => ({
    changedPrefix,
    spec: SUITE_WIRING,
    why: WIRING_AGREES,
  })),
  ...['bin/verify.mjs', 'bin/lib/verify-lists.mjs', 'bin/lib/companion-specs.mjs'].map((changedPrefix) => ({
    changedPrefix,
    spec: 'tests/verify.test.ts',
    why: 'it runs the gate itself: its steps, its lists and this table',
  })),
]

const takesIn = (prefix, path) => (/[/.]$/.test(prefix) ? path.startsWith(prefix) : path === prefix)

/** The specs `paths` call for, each once, in table order, with the first changed file that did and the row's why. */
export function companionsOf(paths) {
  const found = new Map()
  for (const { changedPrefix, spec, why } of COMPANION_SPECS) {
    if (found.has(spec)) continue
    const file = paths.find((p) => takesIn(changedPrefix, p))
    if (file !== undefined) found.set(spec, { spec, file, why })
  }
  return [...found.values()]
}
