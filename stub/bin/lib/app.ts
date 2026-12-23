import fs from 'node:fs'
import path from 'node:path'
import { parseEnv, setEnvValues } from './env-text.js'

/**
 * Everything per app is worked out here, from the two values in `app.json` at
 * the repo root: the app's name and the base of its block of 100 host ports.
 * No other file writes a host port as a number or spells out a name the app's
 * name prefixes.
 *
 * Inside the block, environment n (0 = the main stack, 1 to 4 = the slots)
 * takes the ten ports from base + 10n, one per row of `SERVICES`. Ports from
 * base + 90 are kept back for things an app has once.
 *
 * Everything here is pure but `readAppFile`.
 */

/** One row of the service table: a service that publishes a host port, and its place among its environment's ten. */
export interface Service {
  /** camelCase; its compose variable is `PORT_<NAME>`, e.g. `dbTest` → `PORT_DB_TEST`. */
  name: string
  /** 0 to 9. */
  offset: number
}

/**
 * The service table. An app adds a service of its own with one row here, such
 * as `{ name: 'mocks', offset: 3 }`: every environment then gets `PORT_MOCKS`,
 * which the service's compose entry publishes as `${PORT_MOCKS}:<its port>` and
 * a process on the host reads.
 */
export const SERVICES: readonly Service[] = [
  { name: 'app', offset: 0 },
  { name: 'db', offset: 1 },
  { name: 'dbTest', offset: 2 },
]

/** The main stack (0) and the four slots. */
export const ENVIRONMENTS = [0, 1, 2, 3, 4] as const

export const PORTS_PER_ENVIRONMENT = 10
export const BLOCK_SIZE = 100
export const BASE_MIN = 21000
export const BASE_MAX = 42900

const APP_NAME = /^[a-z][a-z0-9]*$/
const SERVICE_NAME = /^[a-z][a-zA-Z0-9]*$/
const CAMEL_BOUNDARY = /([a-z0-9])([A-Z])/g

/** What is wrong with a port base, in one line, or null when it is a usable one. */
export function baseProblem(base: unknown): string | null {
  if (typeof base !== 'number' || !Number.isInteger(base) || base % BLOCK_SIZE !== 0 || base < BASE_MIN || base > BASE_MAX)
    return `The port base must be a multiple of ${BLOCK_SIZE} from ${BASE_MIN} to ${BASE_MAX}; got ${JSON.stringify(base) ?? String(base)}.`
  return null
}

/** What is wrong with an app's name, in one line, or null when it is a usable one. */
export function nameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !APP_NAME.test(name))
    return `The app's name must be lowercase letters and digits, starting with a letter; got ${JSON.stringify(name) ?? String(name)}.`
  return null
}

/** What is wrong with a service table, in one line, or null when every row has its own name and offset under ten. */
export function servicesProblem(services: readonly Service[]): string | null {
  const names = new Set<string>()
  const offsets = new Set<number>()
  for (const { name, offset } of services) {
    if (!SERVICE_NAME.test(name))
      return `A service's name must be camelCase letters and digits; got ${JSON.stringify(name)}.`
    if (!Number.isInteger(offset) || offset < 0 || offset >= PORTS_PER_ENVIRONMENT)
      return `Service "${name}" has offset ${offset}; an offset is a whole number from 0 to ${PORTS_PER_ENVIRONMENT - 1}.`
    if (names.has(name))
      return `Service "${name}" is in the table twice.`
    if (offsets.has(offset))
      return `Service "${name}" takes offset ${offset}, which another service has.`
    names.add(name)
    offsets.add(offset)
  }
  return null
}

/** What is wrong with an environment number, in one line, or null for 0 (the main stack) to 4. */
export function environmentProblem(n: number): string | null {
  return (ENVIRONMENTS as readonly number[]).includes(n) ? null : `There is no environment ${n}: 0 is the main stack and 1 to 4 are the slots.`
}

function refuse(problem: string | null): void {
  if (problem)
    throw new Error(problem)
}

/** Environment n's host port for each service: base + 10n + the service's offset. */
export function portsFor(base: number, n: number, services: readonly Service[] = SERVICES): Record<string, number> {
  refuse(baseProblem(base))
  refuse(environmentProblem(n))
  refuse(servicesProblem(services))
  return Object.fromEntries(services.map(s => [s.name, base + PORTS_PER_ENVIRONMENT * n + s.offset]))
}

/** The compose variable that carries a service's host port: `dbTest` → `PORT_DB_TEST`. */
export function portVar(service: string): string {
  return `PORT_${service.replace(CAMEL_BOUNDARY, '$1_$2').toUpperCase()}`
}

/** Environment n's ports as the `PORT_<NAME>` variables compose interpolates. */
export function portVars(base: number, n: number, services: readonly Service[] = SERVICES): Record<string, string> {
  return Object.fromEntries(Object.entries(portsFor(base, n, services)).map(([name, port]) => [portVar(name), String(port)]))
}

/** The names the app's name prefixes, so no two apps on one machine meet on any of them. */
export function appNames(name: string) {
  refuse(nameProblem(name))
  const sandboxPrefix = `${name}-wt-`
  return {
    /** The main stack's compose project, set in the compose file rather than taken from the folder. */
    project: name,
    /** Every sandbox project starts with this; with no hyphen in a name, no other app's project can. */
    sandboxPrefix,
    slotProject: (n: number) => `${name}-slot-${n}`,
    sandboxProject: (slug: string) => `${sandboxPrefix}${slug}`,
    database: name,
    databaseUser: name,
    testDatabase: `${name}_test`,
    testDatabaseUser: `${name}_test`,
    /** The main stack's `.local` host. */
    host: `${name}.local`,
    /** The one OrbStack label the app's Caddy carries: the main host and every name under it. */
    hostLabel: `${name}.local,*.${name}.local`,
  }
}

/** Environment n's compose project: the app's name for the main stack, `<app>-slot-<n>` for a slot. */
export function environmentProject(name: string, n: number): string {
  refuse(environmentProblem(n))
  const names = appNames(name)
  return n === 0 ? names.project : names.slotProject(n)
}

/** Environment n's `.local` host: `<app>.local` for the main stack, `wt<n>.<app>.local` for a slot. */
export function environmentHost(name: string, n: number): string {
  refuse(environmentProblem(n))
  const { host } = appNames(name)
  return n === 0 ? host : `wt${n}.${host}`
}

/** Environment n's address, scheme and all: `https://` and its `.local` host. `.env` names it as APP_URL. */
export function environmentUrl(name: string, n: number): string {
  return `https://${environmentHost(name, n)}`
}

/**
 * The hosts the dev server accepts besides localhost, from `.env`'s APP_URL:
 * the URL's hostname and every name under it, written with Vite's leading dot
 * (`.wt1.stubapp.local`). A bare host, as `.env` held it before APP_URL carried
 * its scheme, is read as that hostname; nothing, or something that names no
 * host, adds none.
 */
export function allowedHostsFor(appUrl: string | undefined): string[] {
  const value = appUrl?.trim()
  if (!value)
    return []
  try {
    const { hostname } = new URL(value.includes('://') ? value : `https://${value}`)
    return hostname ? [`.${hostname}`] : []
  }
  catch {
    return []
  }
}

export interface AppFile {
  name: string
  portBase: number
}

export const APP_FILE = 'app.json'

/** `app.json` at `root`, checked; a bad name or base throws with one line that says why. */
export function readAppFile(root: string): AppFile {
  const file = path.join(root, APP_FILE)
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch (error) {
    throw new Error(`Cannot read ${APP_FILE}: ${(error as Error).message.split('\n')[0]}`)
  }
  const { name, portBase } = (parsed ?? {}) as Record<string, unknown>
  refuse(nameProblem(name))
  refuse(baseProblem(portBase))
  return { name: name as string, portBase: portBase as number }
}

/**
 * The values environment n's `.env` gets from the app's name and block: the
 * app's address, the database URLs on the environment's published ports, the
 * databases' names and users, and every `PORT_<NAME>`. A process on the host,
 * or a session's shell, reaches each database at `localhost:<port>`.
 *
 * Passwords are not derived: each is the one `current` holds, or, where it
 * holds none, the user's name, as in the source.
 */
export function environmentEnv(app: AppFile, n: number, current: Record<string, string> = {}, services: readonly Service[] = SERVICES): Record<string, string> {
  const names = appNames(app.name)
  const ports = portsFor(app.portBase, n, services)
  if (ports.db === undefined || ports.dbTest === undefined)
    throw new Error('The service table needs its db and dbTest rows: the database URLs are written from them.')
  const password = current.POSTGRES_PASSWORD || names.databaseUser
  const testPassword = current.POSTGRES_TEST_PASSWORD || names.testDatabaseUser
  return {
    APP_URL: environmentUrl(app.name, n),
    DATABASE_URL: `postgresql://${names.databaseUser}:${password}@localhost:${ports.db}/${names.database}`,
    DATABASE_URL_TEST: `postgresql://${names.testDatabaseUser}:${testPassword}@localhost:${ports.dbTest}/${names.testDatabase}`,
    POSTGRES_USER: names.databaseUser,
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: names.database,
    POSTGRES_TEST_USER: names.testDatabaseUser,
    POSTGRES_TEST_PASSWORD: testPassword,
    POSTGRES_TEST_DB: names.testDatabase,
    ...portVars(app.portBase, n, services),
  }
}

/**
 * Environment n's `.env`: `envText` line for line, with the values
 * `environmentEnv` derives replacing the keys they name, and the rest
 * appended under a note. Every other line, secrets included, is kept.
 */
export function renderEnv(envText: string, app: AppFile, n: number, services: readonly Service[] = SERVICES): string {
  const values = environmentEnv(app, n, parseEnv(envText), services)
  const { text, unset } = setEnvValues(envText, values)
  if (!unset.length)
    return text.endsWith('\n') ? text : `${text}\n`
  const rest = unset.map(k => `${k}=${values[k]}`)
  return `${text.trimEnd()}\n\n# Worked out from app.json by \`./${app.name} env\`. Change app.json, then run it again.\n${rest.join('\n')}\n`
}
