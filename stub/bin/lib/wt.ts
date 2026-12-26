import type { AppFile } from './app.js'
import path from 'node:path'
import { appNames, environmentEnv } from './app.js'
import { parseEnv, setEnvValues } from './env-text.js'
import { isSandboxDirName, WORKTREES_DIR } from './slot.js'

/**
 * A sandbox is a ticket's checkout: a git worktree at
 * `<home>/.worktrees/<slug>/`, cut in the main checkout or in a slot (its
 * home), with a sleeping `app` container and its own test database in Docker
 * (`docker-compose.wt.yml`, under the compose project `<app>-wt-<slug>`). It
 * publishes no host port and serves no app: the runners exec into its `app`
 * container. A pooled sandbox is one made detached, under a name rather than a
 * branch, and switched from branch to branch.
 *
 * Everything here is pure: `bin/lib/sandbox.ts` reads the directories and
 * does the running.
 */

/** A sandbox's compose file. It sits in every checkout, so a sandbox runs the one its own branch holds. */
export const WT_COMPOSE_FILE = 'docker-compose.wt.yml'

/** The longest slug a branch gives: the compose project and the volumes are named after it. */
const SLUG_MAX = 40

/**
 * The directory name, and the compose project's suffix, a branch or a pooled
 * sandbox's name gives: lowercase letters, digits and hyphens, at most 40.
 * Throws, saying why, for one that leaves nothing, or one a slot's directory
 * would read as.
 */
export function slugify(branch: string): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '')
  if (!slug)
    throw new Error(`"${branch}" gives no sandbox name: it needs a letter or a digit.`)
  if (!isSandboxDirName(slug))
    throw new Error(`"${branch}" gives the sandbox name "${slug}", which reads as a slot's directory. Pick another name.`)
  return slug
}

/** Sandbox `slug`'s checkout, cut in `home`. */
export function sandboxDir(home: string, slug: string): string {
  return path.join(path.resolve(home), WORKTREES_DIR, slug)
}

/**
 * The directory under `<home>/.worktrees/` that holds the sandboxes' host
 * mirrors. A dot-name, so no reader takes it for a sandbox (slot.ts,
 * `isSandboxDirName`).
 */
export const HOST_MIRROR_PARENT = '.host'

/**
 * Sandbox `slug`'s host mirror: a copy of its working tree with a host
 * install of the branch's own lockfile, where `test-e2e` runs when the home's
 * install is not the branch's (e2e-sandbox.ts, `prepareHostMirror`). It sits
 * beside the sandbox, outside the directory its `app` container mounts, so
 * the host install never meets the container's.
 */
export function hostMirrorDir(home: string, slug: string): string {
  return path.join(hostMirrorsRoot(home), slug)
}

/** The directory that holds the host mirrors of the sandboxes cut in `home`. */
export function hostMirrorsRoot(home: string): string {
  return path.join(path.resolve(home), WORKTREES_DIR, HOST_MIRROR_PARENT)
}

/** Sandbox `slug`'s compose project: `<app>-wt-<slug>`. */
export function sandboxProject(app: string, slug: string): string {
  return appNames(app).sandboxProject(slug)
}

/**
 * Pure. Whether a compose project is one of `app`'s sandboxes: its name starts
 * with `<app>-wt-`. An app's name has no hyphen, so no other app's project can
 * start so (`brain-wt-x` is never `brainx`'s, nor `brainx-wt-x` `brain`'s).
 */
export function isSandboxProject(app: string, project: string): boolean {
  const { sandboxPrefix } = appNames(app)
  return project.startsWith(sandboxPrefix) && project.length > sandboxPrefix.length
}

/** Pure. The slug of one of `app`'s sandbox projects, or null for any other project. */
export function sandboxSlugOf(app: string, project: string): string | null {
  return isSandboxProject(app, project) ? project.slice(appNames(app).sandboxPrefix.length) : null
}

/**
 * Pure. Every project of `app`'s sandboxes Docker has (`projects`) but those
 * of the slugs in `claimed`; another app's projects are never taken. Given
 * every home's sandbox directories, these are the directory-less projects,
 * each of which slot-status.ts's `orphanHome` gives one home.
 */
export function ownSandboxProjects(app: string, projects: Iterable<string>, claimed: Iterable<string>): string[] {
  const foreign = new Set([...claimed].map(slug => sandboxProject(app, slug)))
  return [...new Set(projects)].filter(p => isSandboxProject(app, p) && !foreign.has(p)).sort()
}

/**
 * Pure. The test database URL inside a sandbox's compose network, as its
 * `app` container reaches it. Nothing on the host reaches it: a sandbox
 * publishes no port.
 */
export function sandboxTestDatabaseUrl(env: Record<string, string>): string {
  return `postgresql://${env.POSTGRES_TEST_USER}:${env.POSTGRES_TEST_PASSWORD}@db-test:5432/${env.POSTGRES_TEST_DB}`
}

/**
 * How a sandbox's `.env` starts, and so the mark that `wt-create` made the
 * directory it is in: no other tool writes this line. sandbox-mark.ts reads
 * it, and says who honours it.
 */
export const SANDBOX_ENV_MARK = '# A sandbox\'s .env, written by `wt-create`'

/** Pure. Whether `envText` is a sandbox's `.env`: it starts with `SANDBOX_ENV_MARK`. */
export function isSandboxEnvText(envText: string): boolean {
  return envText.startsWith(SANDBOX_ENV_MARK)
}

/**
 * Pure. A sandbox's `.env`: its home's, secrets kept, with its home
 * environment's values worked out from app.json, then the database URLs
 * pointed at the sandbox's own test database inside its compose network. A
 * sandbox has no dev database and serves no app, so `DATABASE_URL` names the
 * test database too, and `APP_URL` and every `PORT_<NAME>` are empty: nothing
 * in a sandbox reaches its home's databases or ports by `.env`. Its first
 * line is `SANDBOX_ENV_MARK`.
 */
export function sandboxEnvText(homeEnvText: string, app: AppFile, environment: number): string {
  const derived = environmentEnv(app, environment, parseEnv(homeEnvText))
  const url = sandboxTestDatabaseUrl(derived)
  const noPorts = Object.fromEntries(Object.keys(derived).filter(k => k.startsWith('PORT_')).map(k => [k, '']))
  const values: Record<string, string> = { ...derived, ...noPorts, APP_URL: '', DATABASE_URL: url, DATABASE_URL_TEST: url }
  const { text, unset } = setEnvValues(homeEnvText, values)
  const rest = unset.map(k => `${k}=${values[k]}`)
  const header = `${SANDBOX_ENV_MARK} from its home's. A sandbox publishes\n# no port: both database URLs name its own test database in its compose network.\n`
  return `${header}${text.trimEnd()}${rest.length ? `\n\n${rest.join('\n')}` : ''}\n`
}

/** One entry of `git worktree list --porcelain`. */
export interface WorktreeEntry {
  dir: string
  /** The commit checked out; '' for a bare entry. */
  head: string
  /** The branch checked out, without `refs/heads/`; null when detached or bare. */
  branch: string | null
}

/** Pure. The entries of `git worktree list --porcelain`, in its order. */
export function parseWorktreeList(porcelain: string): WorktreeEntry[] {
  return porcelain.split(/\n\s*\n/).flatMap((block) => {
    const fields = new Map(block.split('\n').map((line) => {
      const space = line.indexOf(' ')
      return space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)]
    }))
    const dir = fields.get('worktree')
    if (!dir)
      return []
    const ref = fields.get('branch')
    return [{ dir, head: fields.get('HEAD') ?? '', branch: ref ? ref.replace(/^refs\/heads\//, '') : null }]
  })
}

/** Pure. The local branch a base names: `origin/x`, `refs/remotes/<remote>/x` and `refs/heads/x` are `x`. */
export function baseBranchName(base: string): string {
  return base.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, '').replace(/^origin\//, '')
}

/**
 * Pure. Whether the checkout at `<x>/.worktrees/<name>` is a ticket's sandbox
 * on `branch`: its directory is the branch's slug, as `wt-create <branch>`
 * names it. A slot's is not (no branch's slug reads as a slot's directory),
 * nor a pooled sandbox's, named for itself and switched onto a branch.
 */
function isTicketSandbox(name: string, branch: string): boolean {
  try {
    return slugify(branch) === name
  }
  catch {
    return false
  }
}

/**
 * Pure. The worktrees `wt-merged <base> [<branch>]` asks git about: every one
 * with a branch, but never the main checkout (`mainRoot`), a slot (a
 * `.worktrees/slot-<n>` directory), the worktree that holds the base's
 * branch, a detached one (a review checkout, a pool between tickets) or a
 * pooled sandbox on a branch, which its orchestrator still holds: under a
 * `.worktrees/` directory only a ticket's sandbox is taken. With `only`, just
 * the worktree on that branch. Whether the base contains each is git's
 * question, asked in sandbox.ts.
 */
export function mergedCandidates(entries: WorktreeEntry[], mainRoot: string, base: string, only?: string): (WorktreeEntry & { branch: string })[] {
  const main = path.resolve(mainRoot)
  const baseBranch = baseBranchName(base)
  return entries.filter((e): e is WorktreeEntry & { branch: string } => {
    if (path.resolve(e.dir) === main || e.branch === null || !e.head)
      return false
    if (path.basename(path.dirname(e.dir)) === WORKTREES_DIR && !isTicketSandbox(path.basename(e.dir), e.branch))
      return false
    return e.branch !== baseBranch && (only === undefined || e.branch === only)
  })
}
