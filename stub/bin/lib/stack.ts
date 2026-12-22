import type { AppFile, Service } from './app.js'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { appNames, environmentEnv, portVar, SERVICES } from './app.js'
import { parseEnv } from './env-text.js'

/**
 * The main stack, environment 0: the app, its database, its test database and
 * Caddy, in `docker-compose.yml` under a compose project named after the app.
 * Everything here is pure but `runDocker`; `bin/lib/main-stack.ts` does the
 * running.
 */

export const COMPOSE_FILE = 'docker-compose.yml'
export const CADDYFILE = 'Caddyfile'

/** The label compose puts on every container, network and volume of a project. */
export const PROJECT_LABEL = 'com.docker.compose.project'

/**
 * One captured `docker <args>` call from `cwd`: its exit status and its output
 * as text. The OrbStack check takes it as a parameter, so its spec passes a stub.
 */
export type DockerRun = (args: string[], cwd: string) => { status: number | null, stdout: string, stderr: string }

/** The real `DockerRun`: `spawnSync('docker', …)`. */
export const runDocker: DockerRun = (args, cwd) => {
  const result = spawnSync('docker', args, { cwd, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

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
 * The `docker` arguments that start every compose call on the main stack. The
 * project is named with `-p` as well as in the compose file, from the same
 * name, so a `COMPOSE_PROJECT_NAME` left in a shell or in `.env` cannot point
 * a call at another project.
 */
export function composeArgs(root: string, project: string): string[] {
  const dir = path.resolve(root)
  return ['compose', '-p', project, '-f', path.join(dir, COMPOSE_FILE), '--project-directory', dir]
}

/**
 * The variables compose interpolates for a stack: environment `environment`'s
 * values worked out from app.json, over the passwords `.env` holds. They are
 * handed to compose in its environment, which wins over `.env`, so the ports
 * always follow app.json even when `.env` was written for an older base. The
 * environment is the caller's StackContext's (docker.ts), never decided here.
 */
export function stackEnv(app: AppFile, environment: number, envText: string): Record<string, string> {
  return environmentEnv(app, environment, parseEnv(envText))
}

/**
 * Pure. The test database's URL as the `app` container reaches it: `db-test:5432`
 * inside the compose network, with the user, password and name the stack's
 * environment gives `db-test` (`POSTGRES_TEST_*`). `.env`'s `DATABASE_URL_TEST`
 * names the published port on `localhost` instead, which is right for a
 * session's shell and reaches nothing from inside the container, so a runner
 * that execs specs there hands them this one.
 */
export function containerTestDatabaseUrl(env: Record<string, string | undefined>): string {
  const { POSTGRES_TEST_USER: user, POSTGRES_TEST_PASSWORD: password, POSTGRES_TEST_DB: db } = env
  if (!user || !password || !db)
    throw new Error('The stack names no test database: POSTGRES_TEST_USER, POSTGRES_TEST_PASSWORD and POSTGRES_TEST_DB are all needed.')
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@db-test:5432/${encodeURIComponent(db)}`
}

/** The `docker` arguments that list one project's objects of a kind by its label: that project's alone, matched whole. */
export function labelListArgs(kind: 'container' | 'network' | 'volume', project: string): string[] {
  const filter = ['--filter', `label=${PROJECT_LABEL}=${project}`]
  if (kind === 'container')
    return ['ps', '-aq', ...filter]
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
