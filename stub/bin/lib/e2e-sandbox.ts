import type { StackContext } from './docker.js'
import type { DockerRun } from './stack.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
 *   so the home's `node_modules/.bin` goes first on PATH (`withHomeBinsOnPath`).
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

/** Pure. The home's binaries: where `playwright`, `nuxt` and `tsx` are for a sandbox. */
export function homeBinDir(home: string): string {
  return path.join(home, 'node_modules', '.bin')
}

/** Pure. PATH with the home's binaries first, once. */
export function withHomeBinsOnPath(currentPath: string | undefined, home: string): string {
  const bin = homeBinDir(home)
  return [bin, ...(currentPath ?? '').split(path.delimiter).filter(entry => entry && entry !== bin)].join(path.delimiter)
}

function readIfPresent(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  }
  catch {
    return null
  }
}

/**
 * Whether the sandbox at `projectDir` may run on its home's host install, and
 * why not when it may not: the home has one, the sandbox's lockfile is the
 * home's, and the home's install is the one that lockfile describes (pnpm's
 * copy of it, `node_modules/.pnpm/lock.yaml`, is the same bytes). A branch
 * that moved the lockfile would otherwise run E2E on the home's older tree.
 */
export function borrowHomeDeps(projectDir: string, home: string): { ok: true } | { ok: false, why: string } {
  if (!fs.existsSync(homeBinDir(home)))
    return { ok: false, why: `its home, ${home}, has no host install (${homeBinDir(home)}) to borrow: run \`pnpm install\` there` }
  const mine = readIfPresent(path.join(projectDir, LOCKFILE))
  const theirs = readIfPresent(path.join(home, LOCKFILE))
  if (mine === null || mine !== theirs)
    return { ok: false, why: `this branch's ${LOCKFILE} is not its home's, so the home's host install is not this branch's: run E2E in a slot on this branch` }
  switch (judgeInstall({ lockfile: theirs, installed: readIfPresent(path.join(home, INSTALLED_LOCKFILE)) })) {
    case 'match':
      return { ok: true }
    case 'no-install':
      return { ok: false, why: `its home's host install, in ${home}, has no ${INSTALLED_LOCKFILE}, so it cannot be shown to match ${LOCKFILE}: run \`pnpm install\` there` }
    default:
      return { ok: false, why: `its home's host install, in ${home}, is not the one its ${LOCKFILE} describes: run \`pnpm install\` there` }
  }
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
