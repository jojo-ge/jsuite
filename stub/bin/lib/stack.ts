import type { AppFile, Service } from './app.js'
import { execFile, spawnSync } from 'node:child_process'
import path from 'node:path'
import { appNames, environmentEnv, portVar, SERVICES } from './app.js'
import { parseEnv } from './env-text.js'
import { slotUpstreams } from './slot.js'

/**
 * The app's stacks. The main stack, environment 0: the app, its database, its
 * test database and Caddy, in `docker-compose.yml` under a compose project
 * named after the app. A slot, environment 1 to 4: its databases and a
 * sleeping `app` container for the runners, in `docker-compose.slot.yml`
 * under `<app>-slot-<n>` (slot.ts). Everything here is pure but `runDocker`
 * and its asynchronous form, `runDockerAsync` (with `capture` under it);
 * `bin/lib/main-stack.ts` and `bin/lib/slot-ops.ts` do the running.
 */

export const COMPOSE_FILE = 'docker-compose.yml'
export const CADDYFILE = 'Caddyfile'

/** The label compose puts on every container, network and volume of a project. */
export const PROJECT_LABEL = 'com.docker.compose.project'

/**
 * One captured `docker <args>` call from `cwd`: its exit status and its output
 * as text. The OrbStack check takes it as a parameter, so its spec passes a stub.
 * `env`, when given, is the call's whole environment: a compose call that must
 * interpolate as `up` did passes the stack's.
 */
export type DockerRun = (args: string[], cwd: string, env?: NodeJS.ProcessEnv) => { status: number | null, stdout: string, stderr: string }

/** The real `DockerRun`: `spawnSync('docker', …)`. */
export const runDocker: DockerRun = (args, cwd, env) => {
  const result = spawnSync('docker', args, { cwd, encoding: 'utf8', ...(env ? { env } : {}) })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/** What one captured call gives, blocking or not: its exit status (null when it could not start) and its output as text. */
export type Captured = ReturnType<DockerRun>

/**
 * `DockerRun` without blocking: one captured `docker <args>` call from `cwd`,
 * for a reader that asks Docker several things at once (slot-status.ts). A
 * spec passes a stub.
 */
export type DockerRunAsync = (args: string[], cwd: string) => Promise<Captured>

/** One `<command> <args>` from `cwd`, run without blocking: its exit status (null when it could not start) and its output. */
export function capture(command: string, args: string[], cwd?: string): Promise<Captured> {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const status = error ? (typeof error.code === 'number' ? error.code : null) : 0
      resolve({ status, stdout: stdout ?? '', stderr: stderr ?? '' })
    })
  })
}

/** The real `DockerRunAsync`: `execFile('docker', …)`. */
export const runDockerAsync: DockerRunAsync = (args, cwd) => capture('docker', args, cwd)

/**
 * Why the app cannot start here, in one line, or null when Docker is OrbStack.
 * The app's `.local` names come from an OrbStack label on its Caddy, so on any
 * other Docker the stack would start and its names would never resolve.
 */
export function orbstackProblem(run: DockerRun, cwd: string): string | null {
  const result = run(['info', '--format', '{{.OperatingSystem}}'], cwd)
  if (result.status !== 0) {
    const why = (result.stderr || result.stdout).trim().split('\n').find(Boolean)
    return `Docker is not answering${why ? ` (${why})` : ''}. The app needs OrbStack: start it, then run this again.`
  }
  const os = result.stdout.trim()
  if (os !== 'OrbStack')
    return `Docker here is ${os ? `"${os}"` : 'not named'}, not OrbStack. The app needs OrbStack: its .local names come from OrbStack's labels.`
  return null
}

/**
 * The `docker` arguments that start every compose call on a stack: the
 * checkout at `root`, its compose file (the main stack's unless `file` names
 * a slot's) and its project. The project is named with `-p`, and the main
 * stack's in its compose file too, so a `COMPOSE_PROJECT_NAME` left in a
 * shell or in `.env` cannot point a call at another project.
 */
export function composeArgs(root: string, project: string, file: string = COMPOSE_FILE): string[] {
  const dir = path.resolve(root)
  return ['compose', '-p', project, '-f', path.join(dir, file), '--project-directory', dir]
}

/**
 * The variables compose interpolates for a stack: environment `environment`'s
 * values worked out from app.json, over the passwords `.env` holds, and the
 * slots' upstreams the main stack's Caddy routes `wt<n>.<app>.local` to. They
 * are handed to compose in its environment, which wins over `.env`, so the
 * ports always follow app.json even when `.env` was written for an older
 * base. The environment is the caller's StackContext's (docker.ts), never
 * decided here.
 */
export function stackEnv(app: AppFile, environment: number, envText: string): Record<string, string> {
  return { ...environmentEnv(app, environment, parseEnv(envText)), ...slotUpstreams(app.portBase) }
}

/**
 * Host names that are this machine: a URL on one reaches nothing from inside a
 * container. An empty host is one too, as libpq reads it. `postgresql:` is not
 * a scheme `URL` lowercases, so the match ignores case.
 */
function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === '' || host === 'localhost' || host === '0.0.0.0' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)
}

/**
 * Pure. The test database URL as the `app` container reaches it, which `test-be`
 * hands its specs. It is read from
 * `DATABASE_URL_TEST`: the shell's when it is set, else the checkout's `.env`
 * (`envText`), so the command runs from any shell. With neither it throws one
 * line that names the key.
 *
 * The value names the database as a session's shell reaches it, which from
 * inside the container is wrong: a URL on `localhost` at the port the stack
 * publishes its test database on is the same database as `db-test:5432` inside
 * the compose network, and is handed over as that, its user, password and name
 * kept. A `localhost` URL on any other port reaches nothing from the container
 * and is refused, naming the port to use. Any other host is handed over as
 * given. The published port is environment `environment`'s, from app.json.
 */
export function containerTestDatabaseUrl(app: AppFile, environment: number, shellEnv: Record<string, string | undefined>, envText: string): string {
  const fromShell = shellEnv.DATABASE_URL_TEST
  const given = fromShell || parseEnv(envText).DATABASE_URL_TEST
  const where = fromShell ? 'the shell' : '.env'
  if (!given)
    throw new Error(`DATABASE_URL_TEST is set in neither the shell nor .env: run \`./${app.name} env\`, which writes it into .env.`)
  let url: URL
  try {
    url = new URL(given)
  }
  catch {
    throw new Error(`DATABASE_URL_TEST in ${where} is not a URL.`)
  }
  if (!isLoopback(url.hostname))
    return given
  const published = stackEnv(app, environment, envText)[portVar('dbTest')]
  if (url.port !== published)
    throw new Error(`DATABASE_URL_TEST in ${where} names ${url.host || 'no host'}, which the app container cannot reach: this stack publishes its test database on localhost:${published}. Run \`./${app.name} env\` to write it.`)
  url.hostname = 'db-test'
  url.port = '5432'
  return url.toString()
}

/** The `docker` arguments that list one project's objects of a kind by its label: that project's alone, matched whole. */
export function labelListArgs(kind: 'container' | 'network' | 'volume' | 'image', project: string): string[] {
  const filter = ['--filter', `label=${PROJECT_LABEL}=${project}`]
  if (kind === 'container')
    return ['ps', '-aq', ...filter]
  if (kind === 'image')
    return ['images', '-q', ...filter]
  return [kind, 'ls', '-q', ...filter]
}

/** The project name a compose file's top-level `name:` sets, or null when it sets none. */
export function composeProjectName(text: string): string | null {
  const match = text.match(/^name:[ \t]*['"]?([^'"\s#]+)/m)
  return match ? match[1]! : null
}

const PORT_ENTRY = /^\$\{(PORT_[A-Z0-9_]+)\}:\d+(?:\/(?:tcp|udp))?$/

/**
 * Every `ports:` entry of a compose file whose host side is not a variable the
 * service table names, with its line number: `'${PORT_DB}:5432'` passes, and a
 * literal, another variable, a host address or the long syntax does not.
 */
export function composePortProblems(text: string, services: readonly Service[] = SERVICES): string[] {
  const allowed = new Set(services.map(s => portVar(s.name)))
  const problems: string[] = []
  const lines = text.split('\n')
  let listIndent: number | null = null
  lines.forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, '')
    if (!line.trim() || line.trim().startsWith('#'))
      return
    const indent = line.length - line.trimStart().length
    // A list may sit at its key's own indent, so a `-` there is still in it.
    if (listIndent !== null && !(indent > listIndent || (indent === listIndent && line.trimStart().startsWith('-'))))
      listIndent = null
    const key = line.match(/^(\s*)ports:\s*(.*)$/)
    if (key) {
      if (key[2]!.trim())
        problems.push(`line ${i + 1}: ports written inline; list each one as '\${PORT_<NAME>}:<port>'`)
      listIndent = key[1]!.length
      return
    }
    if (listIndent === null)
      return
    const item = line.trim().match(/^-\s*(.*)$/)
    if (!item) {
      problems.push(`line ${i + 1}: a port in the long syntax; write it as '\${PORT_<NAME>}:<port>'`)
      return
    }
    const value = item[1]!.trim().replace(/^(['"])(.*)\1$/, '$2')
    const entry = value.match(PORT_ENTRY)
    if (!entry)
      problems.push(`line ${i + 1}: "${value}" publishes a host port that is not '\${PORT_<NAME>}:<port>'`)
    else if (!allowed.has(entry[1]!))
      problems.push(`line ${i + 1}: ${entry[1]} is not a variable of the service table (${[...allowed].join(', ')})`)
  })
  return problems
}

/**
 * Every line of a Caddyfile that holds a literal port, with its number. A port
 * is written as a `{$PORT_<NAME>}` placeholder or an upstream compose names;
 * a site address with no port is plain HTTP on Caddy's default.
 */
export function caddyfilePortProblems(text: string): string[] {
  const problems: string[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/(^|\s)#.*$/, '')
    const literal = line.match(/:\d+\b/)
    if (literal)
      problems.push(`line ${i + 1}: "${line.trim()}" holds the literal port ${literal[0]}`)
  })
  return problems
}
