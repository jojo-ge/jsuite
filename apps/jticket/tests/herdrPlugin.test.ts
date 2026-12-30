import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// jTicket's herdr plugin (apps/jticket/herdr-plugin, DOC-92): the manifest herdr
// links, the scripts that talk to jTicket, and `./jsuite herdr` / setup, which
// link it and theme herdr + Ghostty only when asked. herdr itself is faked —
// nothing here touches a real herdr session, ~/.config or the live jTicket.

const ROOT = join(__dirname, '..', '..', '..')
const PLUGIN = join(ROOT, 'apps', 'jticket', 'herdr-plugin')
const MANIFEST_FILE = join(PLUGIN, 'herdr-plugin.toml')

// ── A TOML subset: comments, `key = value` (strings, string arrays), [[tables]] ──
type Table = Record<string, unknown>
function parseToml(source: string): Table & Record<string, Table[]> {
  const root: Record<string, unknown> = {}
  let current: Record<string, unknown> = root
  for (const raw of source.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const table = line.match(/^\[\[([a-z_]+)\]\]$/)
    if (table) {
      const list = ((root[table[1]!] as Table[] | undefined) ??= [])
      current = {}
      list.push(current)
      continue
    }
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/)
    if (!kv) throw new Error(`unparsed TOML line: ${line}`)
    // TOML basic strings and string arrays share JSON's escapes for what we use.
    current[kv[1]!] = JSON.parse(kv[2]!)
  }
  return root as Table & Record<string, Table[]>
}

const manifest = parseToml(readFileSync(MANIFEST_FILE, 'utf8'))
const actions = manifest.actions ?? []
const panes = manifest.panes ?? []
const linkHandlers = manifest.link_handlers ?? []

// herdr's own rules (src/app/api/plugins/manifest.rs, v0.9.5).
const PLUGIN_ID = /^[A-Za-z0-9:._-]{1,120}$/
const LOCAL_ID = /^[A-Za-z0-9:_-]{1,120}$/
const CONTEXTS = ['global', 'workspace', 'tab', 'pane', 'selection']
const PLACEMENTS = ['overlay', 'popup', 'split', 'tab', 'zoomed']

describe('the herdr plugin manifest', () => {
  it('names the plugin and needs herdr 0.9.5', () => {
    expect(manifest.id).toBe('jticket')
    expect(manifest.id).toMatch(PLUGIN_ID)
    expect(manifest.name).toBe('jTicket')
    expect(manifest.min_herdr_version).toBe('0.9.5')
    expect(manifest.platforms).toEqual(['macos'])
  })

  it('declares the startup hello, the five actions and the link action, the two popups and the link handler', () => {
    expect((manifest.startup ?? []).map((s) => s.command)).toEqual([['node', 'bin/hello.mjs']])
    expect(actions.map((a) => a.id).sort()).toEqual(['inbox', 'next-waiting', 'open', 'open-link', 'track', 'view'])
    expect(panes.map((p) => p.id).sort()).toEqual(['inbox', 'track'])
    expect(linkHandlers.map((h) => h.id)).toEqual(['jticket-link'])
  })

  it('keeps every local id legal and unique within its kind', () => {
    for (const kind of [actions, panes, linkHandlers]) {
      const ids = kind.map((x) => String(x.id))
      for (const id of ids) expect(id).toMatch(LOCAL_ID)
      expect(new Set(ids).size).toBe(ids.length)
    }
  })

  it('uses only contexts and placements herdr accepts, and sizes its popups', () => {
    for (const a of actions) for (const c of a.contexts as string[]) expect(CONTEXTS).toContain(c)
    for (const p of panes) {
      expect(PLACEMENTS).toContain(p.placement)
      expect(p.placement).toBe('popup')
      expect(p.width).toMatch(/^\d+%$/)
      expect(p.height).toMatch(/^\d+%$/)
    }
  })

  it('runs only scripts that exist, as node argv', () => {
    const commands = [...(manifest.startup ?? []), ...actions, ...panes].map((x) => x.command as string[])
    for (const command of commands) {
      expect(command[0]).toBe('node')
      expect(existsSync(join(PLUGIN, command[1]!)), command.join(' ')).toBe(true)
    }
  })

  it('points every link handler at a declared action, and matches only jTicket URLs', () => {
    const ids = actions.map((a) => a.id)
    for (const h of linkHandlers) expect(ids).toContain(h.action)
    const pattern = new RegExp(String(linkHandlers[0]!.pattern))
    expect(pattern.test('https://jticket.local/projects/PROJ-1')).toBe(true)
    expect(pattern.test('https://jexplain.local/e/abc')).toBe(true)
    expect(pattern.test('https://jreview.local/r/k')).toBe(true)
    expect(pattern.test('https://jsuite.local/')).toBe(false)
    expect(pattern.test('https://github.com/x/y/pull/1')).toBe(false)
  })

  it('opens only popups the manifest declares', () => {
    const openers = actions.filter((a) => (a.command as string[])[1] === 'bin/open-pane.mjs')
    expect(openers.map((a) => (a.command as string[])[2]).sort()).toEqual(panes.map((p) => p.id).sort())
    const known = readFileSync(join(PLUGIN, 'bin', 'open-pane.mjs'), 'utf8').match(/const PANES = (\[[^\]]*\])/)![1]!
    expect(JSON.parse(known.replace(/'/g, '"')).sort()).toEqual(panes.map((p) => p.id).sort())
  })
})

// ── The scripts against a stub jTicket ──────────────────────────────────────

interface Seen {
  method: string
  path: string
  query: Record<string, string>
  body: any
}
type Reply = { status?: number; json: unknown }

describe('the plugin scripts', () => {
  let server: Server
  let url = ''
  const seen: Seen[] = []
  let replies: Record<string, (s: Seen) => Reply> = {}
  const tmp: string[] = []
  /** Fires `news` whenever something a wait may be for has happened: the stub took a request in, a started process printed or exited. */
  const events = new EventEmitter()
  const children: ChildProcess[] = []
  /** When a wait gives up: just inside the running test's own limit, so its error is the one reported. */
  let deadline = 0

  beforeEach(({ task }) => {
    deadline = Date.now() + task.timeout - 1_000
  })
  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (d) => (raw += d))
      req.on('end', () => {
        const u = new URL(req.url!, 'http://stub')
        const s: Seen = { method: req.method!, path: u.pathname, query: Object.fromEntries(u.searchParams), body: raw ? JSON.parse(raw) : undefined }
        seen.push(s)
        const reply = replies[`${s.method} ${s.path}`]?.(s) ?? { json: { ok: true } }
        res.statusCode = reply.status ?? 200
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(reply.json))
        events.emit('news')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))
  afterEach(() => {
    for (const child of children.splice(0)) child.kill()
    seen.splice(0)
    replies = {}
    for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  const SOCKET = '/tmp/herdr-test/sessions/jticket/herdr.sock'

  /** A plugin config dir (sessions.json mapping SOCKET → the stub, unless told otherwise) and a fake herdr that logs its argv. */
  function rig(opts: { sessions?: Record<string, unknown> | null } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'herdr-plugin-'))
    tmp.push(dir)
    const config = join(dir, 'config')
    mkdirSync(config)
    const sessions = opts.sessions === undefined ? { [SOCKET]: { url, session: 'jticket' } } : opts.sessions
    if (sessions) writeFileSync(join(config, 'sessions.json'), JSON.stringify(sessions))
    const herdrLog = join(dir, 'herdr.log')
    const bin = join(dir, 'herdr')
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${herdrLog}'\n`)
    chmodSync(bin, 0o755)
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      HOME: dir,
      HERDR_ENV: '1',
      HERDR_SOCKET_PATH: SOCKET,
      HERDR_BIN_PATH: bin,
      HERDR_PLUGIN_ID: 'jticket',
      HERDR_PLUGIN_CONFIG_DIR: config,
      HERDR_PLUGIN_CONTEXT_JSON: JSON.stringify({ focused_pane_id: 'w1:p2', workspace_id: 'w1' }),
    }
    const herdrCalls = () => (existsSync(herdrLog) ? readFileSync(herdrLog, 'utf8').trim().split('\n').filter(Boolean) : [])
    return { env, herdrCalls, dir }
  }

  /** Run a bin script to completion (async: the stub answers from this process). */
  async function runScript(script: string, env: Record<string, string>, args: string[] = []) {
    const p = start([join(PLUGIN, 'bin', script), ...args], env)
    return { code: await p.exits(), stderr: p.errors() }
  }

  it('hello tells jTicket which herdr session restarted', async () => {
    const { env } = rig()
    expect((await runScript('hello.mjs', env)).code).toBe(0)
    expect(seen).toEqual([expect.objectContaining({ method: 'POST', path: '/api/herdr/hello', body: { socket: SOCKET } })])
  })

  it('open asks jTicket what the pane is, then has it show that URL', async () => {
    const { env, herdrCalls } = rig()
    replies['GET /api/herdr/context'] = () => ({ json: { url: 'https://jticket.local/projects/PROJ-1?ticket=TICK-9' } })
    expect((await runScript('open.mjs', env)).code).toBe(0)
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /api/herdr/context', 'POST /api/herdr/open'])
    expect(seen[0]!.query).toEqual({ socket: SOCKET, pane: 'w1:p2' })
    expect(seen[1]!.body).toEqual({ url: 'https://jticket.local/projects/PROJ-1?ticket=TICK-9' })
    expect(herdrCalls()).toEqual([])
  })

  it('open on a pane jTicket does not know says so in a toast and opens nothing', async () => {
    const { env, herdrCalls } = rig()
    replies['GET /api/herdr/context'] = () => ({ json: { url: null, message: 'Not jTicket work' } })
    await runScript('open.mjs', env)
    expect(seen.map((s) => s.path)).toEqual(['/api/herdr/context'])
    expect(herdrCalls()[0]).toContain('notification show jTicket --position top-right --sound none --body Not jTicket work')
  })

  it('open-link hands jTicket the Ctrl-clicked URL', async () => {
    const { env } = rig()
    await runScript('open-link.mjs', { ...env, HERDR_PLUGIN_CLICKED_URL: 'https://jexplain.local/e/k' })
    expect(seen).toEqual([expect.objectContaining({ path: '/api/herdr/open', body: { url: 'https://jexplain.local/e/k' } })])
  })

  it('next-waiting lets jTicket pick and focus, and relays what it says', async () => {
    const { env, herdrCalls } = rig()
    replies['POST /api/herdr/next-waiting'] = () => ({ json: { ok: true, message: 'TICK-9 is asking you' } })
    await runScript('next-waiting.mjs', env)
    expect(seen[0]!.body).toEqual({ socket: SOCKET, from: 'w1:p2' })
    expect(herdrCalls()[0]).toContain('--body TICK-9 is asking you')
  })

  it('view cycles the agent view and names the new one', async () => {
    const { env, herdrCalls } = rig()
    replies['POST /api/herdr/view'] = () => ({ json: { view: { label: 'Needs me' } } })
    await runScript('view.mjs', env)
    expect(seen[0]!.body).toEqual({ socket: SOCKET, cycle: true })
    expect(herdrCalls()[0]).toContain('--body Agent view: Needs me')
  })

  it('open-pane opens the popup with the pane it was invoked on, and refuses an undeclared one', async () => {
    const { env, herdrCalls } = rig()
    expect((await runScript('open-pane.mjs', env, ['inbox'])).code).toBe(0)
    expect(herdrCalls()).toEqual(['plugin pane open --plugin jticket --entrypoint inbox --env JTICKET_PANE=w1:p2 --env JTICKET_WORKSPACE=w1'])
    expect((await runScript('open-pane.mjs', env, ['board'])).code).toBe(1)
    expect(seen).toEqual([])
  })

  it('calls nothing for a herdr session jTicket is not watching', async () => {
    const { env, herdrCalls } = rig({ sessions: { '/elsewhere/herdr.sock': { url, session: 'other' } } })
    for (const script of ['hello.mjs', 'open.mjs', 'next-waiting.mjs', 'view.mjs']) {
      const { code, stderr } = await runScript(script, { ...env, JTICKET_URL: url })
      expect(code).toBe(0)
      expect(stderr).toContain("jTicket isn't watching this herdr session")
    }
    expect(seen).toEqual([])
    // The startup hello stays quiet; the three actions say why in a toast.
    expect(herdrCalls()).toHaveLength(3)
  })

  it('falls back to JTICKET_URL only when jTicket never wrote sessions.json', async () => {
    const { env } = rig({ sessions: null })
    await runScript('hello.mjs', { ...env, JTICKET_URL: url })
    expect(seen.map((s) => s.path)).toEqual(['/api/herdr/hello'])
    seen.splice(0)
    await runScript('hello.mjs', env)
    expect(seen).toEqual([])
  })

  it("surfaces jTicket's refusal as a failed action with its message", async () => {
    const { env, herdrCalls } = rig()
    replies['POST /api/herdr/next-waiting'] = () => ({ status: 409, json: { statusMessage: 'herdr bridge is down' } })
    const { code } = await runScript('next-waiting.mjs', env)
    expect(code).toBe(1)
    expect(herdrCalls()[0]).toContain('--body jTicket: herdr bridge is down')
  })

  // ── The popups, driven with keys on a pipe ──

  const popup = (script: string, env: Record<string, string>) => start([join(PLUGIN, 'bin', script)], env)

  /**
   * Start a node process and wait on what it does: a request reaching the
   * stub, text on its screen, its exit. Every wait is woken by the event it is
   * for and bounded by the test's own limit — how long a process takes to
   * start on a loaded machine is not for a wait to guess.
   */
  function start(args: string[], env: Record<string, string>) {
    const child = spawn('node', args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    children.push(child)
    let stdout = ''
    let stderr = ''
    let exit: number | undefined
    child.stdout.on('data', (d) => {
      stdout += d
      events.emit('news')
    })
    child.stderr.on('data', (d) => {
      stderr += d
      events.emit('news')
    })
    // 'close', not 'exit': its output is all in by then.
    child.on('close', (code) => {
      exit = code ?? 1
      events.emit('news')
    })

    /** Resolve once `look` finds something. Fails naming `what`, with all the process printed: at `until`, or as soon as it has exited without it. */
    function wait<T>(what: string, look: () => T | undefined, until = deadline) {
      return new Promise<T>((resolve, reject) => {
        const settle = (then: () => void) => {
          clearTimeout(timer)
          events.off('news', check)
          then()
        }
        const fail = (why: string) => settle(() => reject(new Error(`${why} waiting for ${what}\n── stdout ──\n${stdout}\n── stderr ──\n${stderr}`)))
        const check = () => {
          const found = look()
          if (found !== undefined) settle(() => resolve(found))
          else if (exit !== undefined) fail(`the process exited (${exit})`)
        }
        const timer = setTimeout(() => fail('timed out'), Math.max(0, until - Date.now()))
        events.on('news', check)
        check()
      })
    }

    return {
      child,
      output: () => stdout,
      errors: () => stderr,
      request: (method: string, path: string, until?: number) => wait(`${method} ${path}`, () => seen.find((s) => s.method === method && s.path === path), until),
      /**
       * Wait for the screen to say `text`. A popup drops the keys it gets before
       * its first reply is in, and the stub sees the request earlier than that:
       * type only once the loaded screen shows.
       */
      shows: (text: string) => wait(`${JSON.stringify(text)} on the screen`, () => stdout.includes(text) || undefined),
      exits: () => wait('its exit', () => exit),
    }
  }

  const ROWS = [
    { id: 'r1', kind: 'gate', project: { key: 'PROJ-4', title: 'Bridge' }, title: 'Run at gate after step 2', why: 'Continue when ready', since: new Date().toISOString(), actions: [{ id: 'continue', label: 'Continue' }, { id: 'focus', label: 'Focus' }] },
    { id: 'r2', kind: 'blocked', project: { key: 'PROJ-4', title: 'Bridge' }, ticket: { key: 'TICK-9', title: 'Mirror' }, title: 'Mirror', why: 'claude is asking', since: new Date().toISOString(), actions: [{ id: 'focus', label: 'Focus' }] },
  ]

  it('inbox lists what waits on you and sends the action jTicket offered', async () => {
    const { env } = rig({})
    replies['GET /api/herdr/inbox'] = () => ({ json: { rows: ROWS } })
    replies['POST /api/herdr/inbox/act'] = () => ({ json: { ok: true, message: 'Continued' } })
    const p = popup('inbox.mjs', { ...env, JTICKET_PANE: 'w1:p2' })
    await p.request('GET', '/api/herdr/inbox')
    await p.shows(ROWS[0]!.title)
    p.child.stdin.write('j2') // second row, its 2nd action — it has only one: nothing is sent
    p.child.stdin.write('k\r') // back to the first row, Enter = its first action
    await p.request('POST', '/api/herdr/inbox/act')
    p.child.stdin.end('q')
    expect(await p.exits()).toBe(0)
    const acts = seen.filter((s) => s.path === '/api/herdr/inbox/act')
    expect(acts.map((s) => s.body)).toEqual([{ socket: SOCKET, rowId: 'r1', action: 'continue' }])
    expect(seen.filter((s) => s.path === '/api/herdr/inbox')).toHaveLength(2) // loaded, then refreshed after the action
    expect(p.output()).toContain('TICK-9')
  })

  it('inbox closes when jTicket says the action is the last word', async () => {
    const { env } = rig({})
    replies['GET /api/herdr/inbox'] = () => ({ json: { rows: ROWS } })
    replies['POST /api/herdr/inbox/act'] = () => ({ json: { ok: true, close: true } })
    const p = popup('inbox.mjs', env)
    await p.request('GET', '/api/herdr/inbox')
    await p.shows(ROWS[0]!.title)
    p.child.stdin.write('2') // first row's second action: Focus
    expect(await p.exits()).toBe(0)
    expect(seen.find((s) => s.path === '/api/herdr/inbox/act')!.body.action).toBe('focus')
  })

  const TRACK = {
    pane: { paneId: 'w1:p2', workspaceId: 'w1', cwd: '/code/kraken', title: 'Content plan', status: 'idle' },
    sessionId: '019abc00-0000-7000-8000-000000000001',
    tracked: null,
    suggestion: { title: 'Content plan', repo: '/code/kraken', mode: 'plan' },
    modes: [{ id: 'standard', label: 'Build' }, { id: 'plan', label: 'Plan' }, { id: 'research', label: 'Research' }],
    projects: [],
  }

  it('track makes a project of the suggested type, title and repo for the whole workspace', async () => {
    const { env } = rig({})
    replies['GET /api/herdr/track'] = () => ({ json: TRACK })
    replies['POST /api/herdr/track'] = () => ({ json: { ok: true, message: 'PROJ-12 made', project: 'PROJ-12' } })
    const p = popup('track.mjs', { ...env, JTICKET_PANE: 'w1:p2' })
    await p.request('GET', '/api/herdr/track')
    await p.shows('Make project')
    expect(seen[0]!.query).toEqual({ socket: SOCKET, pane: 'w1:p2' })
    // Make project → (Plan preselected) → title: append " v2" → scope: the whole workspace.
    p.child.stdin.write('\r\r v2\r\r')
    await p.request('POST', '/api/herdr/track')
    p.child.stdin.end('x')
    expect(await p.exits()).toBe(0)
    expect(seen.find((s) => s.method === 'POST')!.body).toEqual({
      socket: SOCKET, pane: 'w1:p2', as: 'project', mode: 'plan', title: 'Content plan v2', repo: '/code/kraken', scope: 'workspace',
    })
  })

  it('track attaches to a ticket, or ignores the session', async () => {
    const { env } = rig({})
    replies['GET /api/herdr/track'] = () => ({ json: TRACK })
    const attach = popup('track.mjs', { ...env, JTICKET_PANE: 'w1:p2' })
    await attach.request('GET', '/api/herdr/track')
    await attach.shows('Attach to ticket')
    attach.child.stdin.write('j\r1142\r')
    await attach.request('POST', '/api/herdr/track')
    attach.child.stdin.end('x')
    await attach.exits()
    expect(seen.find((s) => s.method === 'POST')!.body).toEqual({ socket: SOCKET, pane: 'w1:p2', as: 'ticket', ticket: 'TICK-1142' })

    seen.splice(0)
    const ignore = popup('track.mjs', { ...env, JTICKET_PANE: 'w1:p2' })
    await ignore.request('GET', '/api/herdr/track')
    await ignore.shows('Ignore')
    ignore.child.stdin.write('jj\r')
    await ignore.request('POST', '/api/herdr/track')
    ignore.child.stdin.end('x')
    await ignore.exits()
    expect(seen.find((s) => s.method === 'POST')!.body).toEqual({ socket: SOCKET, pane: 'w1:p2', as: 'ignore' })
  })

  it('a wait that runs out, or outlives its process, names the request and prints what the process said', async () => {
    const { env } = rig({})
    const talk = "console.error('a warning'); console.log('on screen');"
    const silent = start(['-e', `${talk} setInterval(() => {}, 1000)`], env)
    await silent.shows('on screen')
    await expect(silent.request('POST', '/api/herdr/track', Date.now() + 100)).rejects.toThrow(
      /^timed out waiting for POST \/api\/herdr\/track\n── stdout ──\non screen\n\n── stderr ──\na warning\n$/,
    )
    const gone = start(['-e', `${talk} process.exitCode = 3`], env)
    await expect(gone.request('GET', '/api/herdr/inbox')).rejects.toThrow(
      /^the process exited \(3\) waiting for GET \/api\/herdr\/inbox\n── stdout ──\non screen\n\n── stderr ──\na warning\n$/,
    )
  })

  it('a popup in an unwatched session shows the note, calls nothing and closes on q', async () => {
    const { env } = rig({ sessions: {} })
    for (const script of ['inbox.mjs', 'track.mjs']) {
      const p = popup(script, env)
      p.child.stdin.end('q')
      expect(await p.exits()).toBe(0)
      expect(p.output()).toContain("jTicket isn't watching this herdr session")
    }
    expect(seen).toEqual([])
  })
})

// ── ./jsuite herdr and setup: optional, asked, flag-driven ──────────────────

describe('./jsuite herdr (setup’s plugin and theme steps)', () => {
  const tmp: string[] = []
  afterEach(() => {
    for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  /** A throwaway HOME, a fake herdr (version, a plugin registry in a file, link), and a fake theme apply. */
  function rig(version = '0.9.5') {
    const dir = mkdtempSync(join(tmpdir(), 'jsuite-herdr-'))
    tmp.push(dir)
    const log = join(dir, 'herdr.log')
    const registry = join(dir, 'plugins.json')
    writeFileSync(registry, '[]')
    const herdr = join(dir, 'herdr')
    writeFileSync(
      herdr,
      `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1 $2" in
  "--version ") echo "herdr ${version}" ;;
  "plugin list") printf '{"result":{"plugins":%s}}\\n' "$(cat '${registry}')" ;;
  "plugin link") printf '[{"plugin_id":"jticket","plugin_root":"%s"}]' "$3" > '${registry}' ;;
esac
`,
    )
    chmodSync(herdr, 0o755)
    const applyLog = join(dir, 'apply.log')
    const apply = join(dir, 'apply.mjs')
    writeFileSync(apply, `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(applyLog)}, process.argv.slice(2).join(' ') + '\\n')\nconsole.log('applied')\n`)
    const env = { PATH: process.env.PATH ?? '', HOME: dir, XDG_CONFIG_HOME: join(dir, '.config'), HERDR_BIN: herdr, JSUITE_THEME_APPLY: apply }
    const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [])
    return { env, links: () => lines(log).filter((l) => l.startsWith('plugin link')), applied: () => lines(applyLog), dir }
  }

  /** Run the launcher with stdin a pipe (not a terminal): nothing can be asked. */
  function jsuite(args: string[], env: Record<string, string>) {
    const res = spawnSync('bash', [join(ROOT, 'jsuite'), ...args], { env, encoding: 'utf8', input: '' })
    return { code: res.status, out: res.stdout + res.stderr }
  }

  it('without a terminal and without flags, links no plugin and themes nothing', () => {
    const { env, links, applied } = rig()
    const { code, out } = jsuite(['herdr'], env)
    expect(code).toBe(0)
    expect(links()).toEqual([])
    expect(applied()).toEqual([])
    expect(out).toContain('not linked')
    expect(out).toContain('unchanged')
  })

  it('--herdr-plugin links this checkout’s plugin with its rows and keys; once linked it is never linked again', () => {
    const { env, links, applied } = rig()
    expect(jsuite(['herdr', '--herdr-plugin'], env).code).toBe(0)
    expect(links()).toEqual([`plugin link ${PLUGIN}`])
    expect(applied()).toEqual(['--herdr-plugin'])
    // Linked already: asked outright, the rows and keys are refreshed; asked by default, nothing.
    const again = jsuite(['herdr', '--herdr-plugin'], env)
    expect(again.out).toContain('already linked')
    expect(links()).toHaveLength(1)
    expect(applied()).toEqual(['--herdr-plugin', '--herdr-plugin'])
    jsuite(['herdr'], env)
    expect(applied()).toHaveLength(2)
  })

  it('skips the plugin on a herdr older than 0.9.5, or none at all', () => {
    const old = rig('0.9.1')
    expect(jsuite(['herdr', '--herdr-plugin'], old.env).out).toContain('older than 0.9.5')
    expect(old.links()).toEqual([])
    const none = rig()
    expect(jsuite(['herdr', '--herdr-plugin'], { ...none.env, HERDR_BIN: join(none.dir, 'missing') }).out).toContain('not installed')
  })

  it('--theme applies both themes, --theme=<one> that one, --no-theme neither', () => {
    const both = rig()
    expect(jsuite(['herdr', '--theme'], both.env).code).toBe(0)
    expect(both.applied()).toEqual(['--herdr-theme --ghostty'])
    expect(both.links()).toEqual([])
    const ghostty = rig()
    jsuite(['herdr', '--theme=ghostty'], ghostty.env)
    expect(ghostty.applied()).toEqual(['--ghostty'])
    const named = rig()
    jsuite(['herdr', '--theme=herdr', '--theme=ghostty'], named.env)
    expect(named.applied()).toEqual(['--herdr-theme --ghostty'])
    const neither = rig()
    jsuite(['herdr', '--no-theme', '--no-herdr-plugin'], neither.env)
    expect(neither.applied()).toEqual([])
    expect(neither.links()).toEqual([])
  })

  it('the plugin and both themes go in one apply run', () => {
    const { env, applied } = rig()
    jsuite(['herdr', '--herdr-plugin', '--theme'], env)
    expect(applied()).toEqual(['--herdr-plugin --herdr-theme --ghostty'])
  })

  it('refuses an unknown flag — and setup refuses it before its slow steps', () => {
    const { env } = rig()
    expect(jsuite(['herdr', '--themes'], env).code).toBe(1)
    const setup = jsuite(['setup', '--themes'], env)
    expect(setup.code).toBe(1)
    expect(setup.out).toContain('unknown option')
    expect(setup.out).not.toContain('orbstack')
  })

  it('setup runs the same step with its own flags', () => {
    const launcher = readFileSync(join(ROOT, 'jsuite'), 'utf8')
    const setup = launcher.match(/^cmd_setup\(\) \{[\s\S]*?^\}/m)![0]
    expect(setup).toContain('cmd_herdr "$@"')
    expect(launcher).toMatch(/^\s*setup\) shift; cmd_setup "\$@" ;;$/m)
    // Skill links stay unconditional — never behind a question.
    expect(setup).toMatch(/^\s*link_skills /m)
  })

  const realApply = join(PLUGIN, 'theme', 'apply.mjs')
  it.skipIf(!existsSync(realApply))('the real theme apply writes only into a throwaway HOME', () => {
    const { env, dir } = rig()
    const { JSUITE_THEME_APPLY: _, ...rest } = env
    const herdrConfig = join(dir, '.config', 'herdr', 'config.toml')
    const res = jsuite(['herdr', '--herdr-plugin', '--theme'], { ...rest, HERDR_CONFIG_PATH: herdrConfig })
    expect(res.code, res.out).toBe(0)
    expect(res.out).not.toContain('refused')
    const written = readFileSync(herdrConfig, 'utf8')
    for (const action of ['inbox', 'next-waiting', 'view', 'track', 'open']) expect(written).toContain(`jticket.${action}`)
    expect(existsSync(join(dir, '.config', 'ghostty', 'themes', 'jticket'))).toBe(true)
    // Again: nothing left to change.
    const again = jsuite(['herdr', '--herdr-plugin', '--theme'], { ...rest, HERDR_CONFIG_PATH: herdrConfig })
    expect(again.code, again.out).toBe(0)
    expect(readFileSync(herdrConfig, 'utf8')).toBe(written)
  })
})
