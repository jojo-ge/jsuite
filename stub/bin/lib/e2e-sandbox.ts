import type { StackContext } from './docker.js'
import type { DockerRun } from './stack.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { hostInstallCommand } from './host-install.js'
import { listWorkingTreeFiles, readIfPresent, syncMirror } from './host-mirror.js'
import { INSTALLED_LOCKFILE, judgeInstall, LOCKFILE } from './install-freshness.js'

/**
 * How `bin/test-e2e` runs inside a sandbox. E2E runs on the host: Playwright's
 * browser and the `pnpm dev` it boots are host processes. A sandbox has no
 * host install and publishes no port (docker-compose.wt.yml), so a run there
 * needs two things the sandbox does not have:
 *
 * - **Host dependencies.** The sandbox is `<home>/.worktrees/<slug>/`, so
 *   Node's module resolution walks up to its home's `node_modules` on its own.
 *   That install is borrowed only when it is the one the sandbox's lockfile
 *   describes (`borrowHomeDeps`). `pnpm exec` does not walk up for binaries,
 *   so the home's `node_modules/.bin` goes first on PATH (`withHostBinsOnPath`).
 *   Otherwise (the branch moved `pnpm-lock.yaml`, or the home's install is
 *   stale or missing) the run goes to the sandbox's host mirror,
 *   `<home>/.worktrees/.host/<slug>/` (wt.ts, `hostMirrorDir`): a copy of its
 *   working tree, refreshed on every run, with a host install of the
 *   branch's own lockfile, kept between runs (`prepareHostMirror`). Playwright
 *   and its dev server run from there; the sandbox's own `node_modules` is the
 *   container's and is never touched. `slot destroy-sandbox`, and so
 *   `wt-nuke` and `wt-merged --remove`, remove the mirror with the sandbox.
 * - **A way in to its test database.** `openDbRelay` starts one more container
 *   in the sandbox's compose project, from the image its `app` service built,
 *   that relays a free loopback port of the host to `db-test:5432`. The
 *   tracked compose file is never edited, and `db-test` is never recreated: a
 *   sweep runs `be` beside `e2e` on that same server, and a recreated
 *   database drops its connections mid-run. The relay goes when the run ends
 *   (`close`), and `slot destroy-sandbox` removes a leftover with the
 *   project's orphans.
 */

/** The relay's compose service, added by the override `dbRelayOverride` writes. */
export const DB_RELAY_SERVICE = 'e2e-db-relay'

/** The port the relay listens on in its container, and Postgres's on `db-test`. */
const PG_PORT = 5432

/**
 * Node, so the relay needs no image but the one the sandbox already built. No
 * `$` in it: compose interpolates the override.
 */
const RELAY_SCRIPT = `const net=require('node:net');net.createServer(c=>{const u=net.connect(${PG_PORT},'db-test');c.pipe(u).pipe(c);c.on('error',()=>u.destroy());u.on('error',()=>c.destroy())}).listen(${PG_PORT})`
const RELAY_PROBE = `require('node:net').connect(${PG_PORT},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`

/**
 * Pure. The compose override that adds the relay to the sandbox's project
 * `projectName`: compose names the image its `app` service built
 * `<project>-app`, and the relay never pulls or builds one. It publishes on
 * loopback only, on a port the host picks, and waits for `db-test` to be
 * healthy, so `up --wait` returns once the database answers through it.
 * It stops on SIGKILL, at once.
 */
export function dbRelayOverride(projectName: string): string {
  return [
    'services:',
    `  ${DB_RELAY_SERVICE}:`,
    `    image: ${projectName}-app`,
    '    pull_policy: never',
    `    command: ${JSON.stringify(['node', '-e', RELAY_SCRIPT])}`,
    // PID 1 with no init ignores SIGTERM, so a plain stop would wait docker's
    // 10s on every run, and outlast a hung run's grace before its SIGKILL.
    // The relay holds no state.
    '    stop_signal: SIGKILL',
    '    ports:',
    `      - "127.0.0.1::${PG_PORT}"`,
    '    depends_on:',
    '      db-test:',
    '        condition: service_healthy',
    '    healthcheck:',
    `      test: ${JSON.stringify(['CMD', 'node', '-e', RELAY_PROBE])}`,
    '      interval: 1s',
    '      timeout: 3s',
    '      retries: 30',
    '',
  ].join('\n')
}

/**
 * Pure. The host port of a `docker compose port` answer, or null. A service
 * that publishes nothing is no error to docker: it exits 0 and prints
 * `:0`-shaped text that a plain split would read as port 0.
 */
export function parseMappedPort(stdout: string): number | null {
  const line = stdout.trim().split('\n').map(l => l.trim()).filter(Boolean).pop()
  if (!line)
    return null
  const port = Number(line.split(':').pop())
  return Number.isInteger(port) && port > 0 ? port : null
}

/**
 * Pure. The sandbox's test database as a host process reaches it through the
 * relay: its URL inside the compose network (`db-test:5432`) with the host
 * and port swapped for the relay's. `127.0.0.1`, not `localhost`, which may
 * resolve to `::1` first, where the relay does not listen.
 */
export function relayedDatabaseUrl(testDatabaseUrl: string, port: number): string {
  const url = new URL(testDatabaseUrl)
  url.hostname = '127.0.0.1'
  url.port = String(port)
  return url.toString()
}

/** Pure. A host install's binaries, in `dir`: where `playwright`, `nuxt` and `tsx` are for a sandbox's run. */
export function hostBinDir(dir: string): string {
  return path.join(dir, 'node_modules', '.bin')
}

/** Pure. PATH with the binaries of the host install in `dir` first, once. */
export function withHostBinsOnPath(currentPath: string | undefined, dir: string): string {
  const bin = hostBinDir(dir)
  return [bin, ...(currentPath ?? '').split(path.delimiter).filter(entry => entry && entry !== bin)].join(path.delimiter)
}

/**
 * The one rule for "a whole host install of its lockfile", for the home and
 * the mirror both: whether the `node_modules` in `dir` is the one `dir`'s own
 * lockfile describes, by pnpm's copy of the lockfile it installed from
 * (`node_modules/.pnpm/lock.yaml`) being the same bytes.
 *
 * pnpm writes that copy once every package is linked and its build scripts
 * have run, and before the project's own scripts: the postinstall
 * `nuxt prepare`, husky's `prepare`. So a match shows a whole `node_modules`,
 * and shows nothing of what the postinstall leaves beside it, `.nuxt/`.
 * `borrowHomeDeps` asks no more: a borrowing run takes `node_modules` alone
 * from the home. A run from `dir` itself needs the postinstall's work too,
 * which is what the mirror's own record adds (`MIRROR_INSTALLED`).
 */
function hostInstallVerdict(dir: string) {
  return judgeInstall({ lockfile: readIfPresent(path.join(dir, LOCKFILE)), installed: readIfPresent(path.join(dir, INSTALLED_LOCKFILE)) })
}

/**
 * Whether the sandbox at `projectDir` may run on its home's host install, and
 * why not when it may not: the home has one, the sandbox's lockfile is the
 * home's, and the home's install is the one that lockfile describes
 * (`hostInstallVerdict`). A branch that moved the lockfile would otherwise
 * run E2E on the home's older tree. When it may not, the run takes the host
 * mirror (`prepareHostMirror`).
 *
 * pnpm's copy of the lockfile is trusted here with no record that the home's
 * postinstall finished, as the mirror keeps: the run borrows the home's
 * packages and binaries and nothing else. It runs in the sandbox, on the
 * `.nuxt/` `wt-create` prepared there, and its dev server builds into a
 * directory of its own (shared/e2e-build-dir.ts). A home install cut short in
 * its postinstall has a whole `node_modules` and a home `.nuxt/` this run
 * never reads.
 */
export function borrowHomeDeps(projectDir: string, home: string): { ok: true } | { ok: false, why: string } {
  if (!fs.existsSync(hostBinDir(home)))
    return { ok: false, why: `its home, ${home}, has no host install (${hostBinDir(home)}) to borrow` }
  const mine = readIfPresent(path.join(projectDir, LOCKFILE))
  const theirs = readIfPresent(path.join(home, LOCKFILE))
  if (mine === null || mine !== theirs)
    return { ok: false, why: `this branch's ${LOCKFILE} is not its home's, so the home's host install is not this branch's` }
  switch (hostInstallVerdict(home)) {
    case 'match':
      return { ok: true }
    case 'no-install':
      return { ok: false, why: `its home's host install, in ${home}, has no ${INSTALLED_LOCKFILE}, so it cannot be shown to match ${LOCKFILE}` }
    default:
      return { ok: false, why: `its home's host install, in ${home}, is not the one its ${LOCKFILE} describes` }
  }
}

/**
 * The mirror's record of the lockfile its last install finished from, written
 * only once the install, its postinstall `nuxt prepare` included, has exited
 * 0. pnpm writes its own copy (`node_modules/.pnpm/lock.yaml`) before the
 * postinstall runs, so that copy alone would take an install cut short for a
 * whole one. That matters in the mirror and not in the home
 * (`hostInstallVerdict`): Playwright and its dev server run from the mirror,
 * and the postinstall is the only thing that prepares a `.nuxt/` there.
 */
export const MIRROR_INSTALLED = '.host-mirror-installed'

/** Whether the host mirror in `dir` has no whole install of the lockfile it holds now: its `node_modules` is not that lockfile's (`hostInstallVerdict`), or no install of it ran to its end here (`MIRROR_INSTALLED`). */
export function mirrorNeedsInstall(dir: string): boolean {
  if (!fs.existsSync(hostBinDir(dir)))
    return true
  const lockfile = readIfPresent(path.join(dir, LOCKFILE))
  return lockfile === null || readIfPresent(path.join(dir, MIRROR_INSTALLED)) !== lockfile || hostInstallVerdict(dir) !== 'match'
}

/** A host `pnpm install` in `dir`, as `prepareHostMirror` runs it: its exit code. */
export type HostInstall = (dir: string, args: string[], env: NodeJS.ProcessEnv) => number

/** What `prepareHostMirror` did: the files the sync moved, and whether it installed. */
export interface MirrorPrepared {
  copied: number
  removed: number
  installed: boolean
}

/**
 * Brings the sandbox at `projectDir`'s host mirror (`mirror`, wt.ts's
 * `hostMirrorDir`) up to it: its working tree synced in, tracked and
 * untracked files git does not ignore, plus its `.env` (host-mirror.ts,
 * `syncMirror`), then a host install of the branch's own lockfile when the
 * mirror has none or an older one (`mirrorNeedsInstall`). The install runs
 * unattended (host-install.ts, `hostInstallCommand`), with `HUSKY=0`: the
 * `prepare` script would look for a `.git` the mirror does not have. Nothing
 * is ever committed from a mirror. A failed install answers why.
 */
export function prepareHostMirror(projectDir: string, mirror: string, install: HostInstall, hostEnv: NodeJS.ProcessEnv = process.env): MirrorPrepared | { problem: string } {
  const files = [...listWorkingTreeFiles(projectDir), '.env']
  const { copied, removed } = syncMirror(projectDir, mirror, files)
  if (!mirrorNeedsInstall(mirror))
    return { copied, removed, installed: false }
  const { args } = hostInstallCommand(mirror, { terminal: false })
  const record = path.join(mirror, MIRROR_INSTALLED)
  fs.rmSync(record, { force: true })
  const status = install(mirror, args, { ...hostEnv, HUSKY: '0' })
  if (status !== 0)
    return { problem: `\`pnpm ${args.join(' ')}\` exited ${status} in ${mirror}` }
  fs.copyFileSync(path.join(mirror, LOCKFILE), record)
  return { copied, removed, installed: true }
}

/** An open relay: the test database's host URL, and how to take the relay down. */
export interface DbRelay {
  testDatabaseUrl: string
  /** Stops and removes the relay and its override. Safe to call twice. */
  close: () => void
}

/**
 * Start the relay to the sandbox's `db-test` and read the port it got. Every
 * docker call goes through `run` (stack.ts's `runDocker`, or a spec's stub),
 * from the checkout and with the stack's environment, as `wt-create` started
 * the stack: compose then reads `db-test` as unchanged and leaves it running.
 * On a failure, whatever it started is taken down again before it answers why.
 */
export function openDbRelay(
  ctx: Pick<StackContext, 'compose' | 'projectName' | 'testDatabaseUrl' | 'projectDir' | 'env'>,
  run: DockerRun,
  tmpRoot: string = os.tmpdir(),
): DbRelay | { problem: string } {
  const docker = (args: string[]) => run(args, ctx.projectDir, ctx.env)
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'e2e-db-relay-'))
  const override = path.join(dir, 'db-relay.yml')
  fs.writeFileSync(override, dbRelayOverride(ctx.projectName))
  const compose = [...ctx.compose, '-f', override]
  let closed = false
  const close = () => {
    if (closed)
      return
    closed = true
    docker([...compose, 'rm', '--stop', '--force', DB_RELAY_SERVICE])
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const up = docker([...compose, 'up', '--detach', '--wait', DB_RELAY_SERVICE])
  if (up.status !== 0) {
    close()
    return { problem: `could not start ${DB_RELAY_SERVICE}, the relay to the sandbox's test database (is its stack up? \`./<app> wt-create\` starts it): ${up.stderr.trim() || `docker exited ${up.status}`}` }
  }
  const port = parseMappedPort(docker([...compose, 'port', DB_RELAY_SERVICE, String(PG_PORT)]).stdout)
  if (port === null) {
    close()
    return { problem: `${DB_RELAY_SERVICE} started, but docker names no host port for it` }
  }
  return { testDatabaseUrl: relayedDatabaseUrl(ctx.testDatabaseUrl, port), close }
}
