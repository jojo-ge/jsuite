import type { EventHandler } from 'h3'
import type { ErrorCode, ValidationIssue } from '../../shared/api-error'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp, createRouter, toWebHandler } from 'h3'
import { defineApiHandler } from '../../server/utils/defineApiHandler'

/**
 * Serve route files the way Nitro does, in the plain-node server project: each
 * file's default export under the method and path its name gives, through h3,
 * so a spec sends a request and reads the status and body a caller would get —
 * a refusal included, as the error handler shapes it.
 *
 * Nothing here signs anyone in: the routes serve whoever asks.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const ROUTES_DIR = 'server/routes/'
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'
const ROUTE_FILE = /^(.*)\.(get|post|put|patch|delete)\.ts$/
const PARAM_SEGMENT = /^\[(\w+)\]$/

/**
 * Pure. The method and path Nitro gives a route file:
 * `server/routes/api/notes/[id].patch.ts` → `patch /api/notes/:id`, and
 * `index` names its folder.
 */
export function routeOf(file: string): { method: Method, path: string } {
  if (!file.startsWith(ROUTES_DIR))
    throw new Error(`${file} is not under ${ROUTES_DIR}`)
  const match = ROUTE_FILE.exec(file.slice(ROUTES_DIR.length))
  if (!match)
    throw new Error(`${file} names no method: a route file ends in .<method>.ts`)
  const segments = match[1]!.split('/').filter(segment => segment !== 'index')
  const routePath = `/${segments.map(segment => segment.replace(PARAM_SEGMENT, ':$1')).join('/')}`
  return { method: match[2] as Method, path: routePath }
}

/**
 * Import a route file. `defineApiHandler` is a Nitro auto-import the route calls
 * at module scope, so the real one goes on `globalThis` before the route is
 * imported, and comes off again as soon as it is: the route keeps the handler it
 * was handed, and the server project runs one file at a time, so nothing later
 * sees the swap.
 */
async function importRoute(file: string): Promise<EventHandler> {
  const g = globalThis as unknown as { defineApiHandler?: unknown }
  const original = g.defineApiHandler
  g.defineApiHandler = defineApiHandler
  try {
    const mod = await import(path.join(ROOT, file)) as { default: EventHandler }
    return mod.default
  }
  finally {
    g.defineApiHandler = original
  }
}

/** What one request got back: its status and its parsed JSON body (null when empty). */
export interface RouteAnswer<T> {
  status: number
  body: T
}

/** A refusal's body, as h3's error handler writes it for `createError`. */
export interface RefusalBody {
  statusCode: number
  statusMessage: string
  data: { code: ErrorCode, issues?: ValidationIssue[] }
}

/** Send one request; `T` is the body the caller expects back, the route's response type or a `RefusalBody`. */
export type RouteRequest = <T>(method: string, url: string, body?: unknown) => Promise<RouteAnswer<T>>

/**
 * Serve `files` (paths from the app's root) and hand back a function that sends
 * one request to them. A body is sent as JSON.
 */
export async function serveRoutes(files: readonly string[]): Promise<RouteRequest> {
  const router = createRouter()
  for (const file of files) {
    const { method, path: routePath } = routeOf(file)
    router[method](routePath, await importRoute(file))
  }
  const app = createApp()
  app.use(router)
  const handle = toWebHandler(app)

  return async (method, url, body) => {
    const response = await handle(new Request(new URL(url, 'http://localhost'), {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))
    const text = await response.text()
    return { status: response.status, body: (text ? JSON.parse(text) : null) as never }
  }
}
