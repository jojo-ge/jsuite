// The Herdr desktop app as jTicket's terminal face (JTICKET_HERDR_BACKEND=app).
//
// The app is a different program from the `herdr` multiplexer: its terminals
// run in herdr-core, driven with `hc`, and its window — spaces, tabs, panes —
// with `herdr-app`. Nothing else in jSuite knows that: every caller keeps
// speaking the herdr CLI's commands (`['pane', 'close', id]`, …) to
// herdrJson, and this module answers each one in the CLI's own shape.
//
//   workspace  ↔  a space          herdr-app do space.new / space.close
//   tab        ↔  a tab            herdr-app do tab.new / tab.rename / tab.close
//   pane       ↔  a pane           herdr-app do pane.split / pane.rename / pane.close
//                 (a space's last pane closes the space, as a workspace's does)
//   agent      ↔  a terminal whose program reports a status (claude does),
//                 named by jTicket's `jticket.agent` label on it — read,
//                 typed into and waited on through herdr-core's API
//
// Two sources, so a closed window costs little: what the window shows comes
// from `herdr-app ls` (it needs the Herdr window open — without it there is
// nowhere to put a pane, and dispatch is unavailable), while agents and their
// status come from herdr-core alone, so the watchdog and the "claude is
// asking" notifier keep reading sessions that are still running there.
//
// jTicket's own: the app's window also holds the human's spaces, which
// jTicket must never list, pack panes into or sweep. The spaces jTicket made
// are recorded in .data/herdr/app-spaces.json, and every listing here is of
// those alone. A sandbox has its own .data, so it sees only its own spaces
// and agents — what the `jsuite-sandbox` session does for the CLI.
//
// What the app has no word for: pane geometry (`pane layout` — the 2×2 pack
// falls back to list order, which is the app's split order) and everything on
// herdr's socket (events, metadata, agent views, plugins — socket.mjs refuses
// those, and jTicket's herdr bridge stays off).
import { execFile, spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import { appDataFile } from '@jsuite/data'
import { HerdrError } from './errors.mjs'
import { trustDialogKeys } from './screens.mjs'

const pExecFile = promisify(execFile)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** One `herdr-app` call or one short herdr-core request. */
const CALL_TIMEOUT_MS = 30_000
/** A send waits for a person's unfinished draft in that pane — up to a minute — before it types. */
const SEND_TIMEOUT_MS = 90_000
/** How often a wait looks at the terminal again. */
const POLL_MS = 300
/** A pane the app just made shows in `herdr-app ls` within a moment; how long that gets. */
const PANE_SEEN_MS = 5_000

// ── The two binaries ────────────────────────────────────────────────────────
// Both install to ~/.local/bin, which a dev server's PATH may lack. HC_BIN and
// HERDR_APP_BIN override.
const BINS = {
  hc: { env: 'HC_BIN', names: ['hc'], what: 'herdr-core (hc)' },
  app: { env: 'HERDR_APP_BIN', names: ['herdr-app'], what: 'the Herdr app (herdr-app)' },
}
const resolved = new Map()
/** A missing binary is looked for again after this long — installing one needs no restart. */
const MISSING_RETRY_MS = 30_000

async function binFor(kind) {
  const hit = resolved.get(kind)
  if (hit && (hit.bin || Date.now() - hit.at < MISSING_RETRY_MS)) return hit.bin
  const { env, names } = BINS[kind]
  const candidates = [
    ...(process.env[env] ? [process.env[env]] : []),
    ...names,
    ...names.map((n) => `${process.env.HOME}/.local/bin/${n}`),
  ]
  for (const bin of candidates) {
    try {
      await pExecFile(bin, ['--version'], { timeout: 5_000 })
      resolved.set(kind, { bin, at: Date.now() })
      return bin
    } catch { /* next candidate */ }
  }
  resolved.set(kind, { bin: null, at: Date.now() })
  return null
}

async function requireBin(kind) {
  const bin = await binFor(kind)
  if (!bin) throw new HerdrError(`${BINS[kind].what} is not installed (or set ${BINS[kind].env} to where it lives)`, 503)
  return bin
}

// ── herdr-core: one JSON-RPC request over `hc connect` ──────────────────────
let rpcSeq = 0

/**
 * One request to herdr-core. No `caller` is ever sent, so what jTicket types
 * arrives as typed — never wrapped in the tags hc puts on one agent's message
 * to another. Rejects HerdrError carrying herdr-core's error kind as `code`.
 */
async function hcRpc(method, params = {}, opts = {}) {
  const hc = await requireBin('hc')
  const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS
  const id = ++rpcSeq
  return new Promise((resolve, reject) => {
    const child = spawn(hc, ['connect'], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    let settled = false
    const done = (fn, v) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.stdin.end() } catch { /* already closed */ }
      child.kill()
      fn(v)
    }
    const timer = setTimeout(
      () => done(reject, new HerdrError(`herdr-core ${method} did not answer within ${Math.round(timeoutMs / 1000)}s`, 504, 'cli_timeout')),
      timeoutMs,
    )
    child.on('error', (e) => done(reject, new HerdrError(`herdr-core: ${e?.message ?? e}`, 503, 'server_not_running')))
    child.stdin.on('error', () => { /* the close handler reports it */ })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { err += chunk })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      out += chunk
      let i
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i)
        out = out.slice(i + 1)
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg?.id !== id) continue
        if (msg.error) {
          const kind = msg.error.data?.kind
          return done(reject, new HerdrError(`herdr-core ${method}: ${String(msg.error.message ?? kind ?? 'failed').slice(0, 300)}`, 502, kind))
        }
        return done(resolve, msg.result)
      }
    })
    child.on('close', () =>
      done(reject, new HerdrError(`herdr-core ${method}: ${err.trim().slice(0, 300) || 'the connection closed without an answer'}`, 503, 'server_not_running')),
    )
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

// ── The window: `herdr-app ls` and `herdr-app do` ───────────────────────────

async function appCli(args) {
  const app = await requireBin('app')
  try {
    const { stdout } = await pExecFile(app, args, { maxBuffer: 16 * 1024 * 1024, timeout: CALL_TIMEOUT_MS, killSignal: 'SIGKILL' })
    return JSON.parse(stdout)
  } catch (err) {
    if (err?.killed) throw new HerdrError(`herdr-app ${args.slice(0, 2).join(' ')} did not answer within ${CALL_TIMEOUT_MS / 1000}s`, 504, 'cli_timeout')
    // A refused command is `{ "error": "no pane \"x\"" }` on stdout, exit 1.
    let refused
    try { refused = JSON.parse(String(err?.stdout ?? ''))?.error } catch { /* not that */ }
    if (refused) {
      const text = String(refused)
      throw new HerdrError(`herdr-app: ${text.slice(0, 300)}`, 502, /^no (pane|tab|space|terminal)\b/i.test(text) ? 'not_found' : 'app_error')
    }
    const msg = String(err?.stderr || err?.message || err).trim()
    if (/no Herdr window/i.test(msg)) {
      throw new HerdrError('the Herdr app is not open — open it, or set JTICKET_HERDR_BACKEND=cli to use the herdr CLI', 503, 'server_not_running')
    }
    throw new HerdrError(`herdr-app: ${msg.slice(0, 300)}`, 502)
  }
}

const appDo = (command, args = {}) => appCli(['do', command, JSON.stringify(args)])

// ── jTicket's own spaces ────────────────────────────────────────────────────

function ownedPath() {
  return appDataFile('herdr', 'app-spaces.json')
}

/** The ids of the spaces jTicket made in the app → `{ label, at }`. */
function readOwned() {
  try {
    const spaces = JSON.parse(readFileSync(ownedPath(), 'utf8'))?.spaces
    return spaces && typeof spaces === 'object' ? spaces : {}
  } catch {
    return {} // none made yet
  }
}

function writeOwned(mutate) {
  const spaces = readOwned()
  mutate(spaces)
  writeFileSync(ownedPath(), JSON.stringify({ spaces }, null, 2) + '\n', 'utf8')
}

// ── Reading ─────────────────────────────────────────────────────────────────

const URGENCY = ['blocked', 'done', 'working', 'idle']
/** The most urgent of several statuses, as herdr rolls a tab's and a workspace's up. */
function rollUp(statuses) {
  return URGENCY.find((s) => statuses.includes(s)) ?? 'unknown'
}

/**
 * herdr-core's word for what a program is doing, in the herdr CLI's: `error`
 * (the program stopped on a failure) reads `idle` — stopped, and it takes a
 * prompt — since the CLI has no such status and `blocked` means a question.
 */
function cliStatus(word) {
  const s = String(word ?? '')
  if (s === 'error') return 'idle'
  return URGENCY.includes(s) ? s : 'unknown'
}

/** A live terminal's status, or null when its program reports none (a shell, or claude gone). */
function statusOf(terminal) {
  const word = terminal?.state === 'live' ? terminal?.status?.state : null
  return word ? cliStatus(word) : null
}

/** jTicket's spaces as the window shows them: `herdr-app ls`, filtered to the recorded ones. */
async function ownedSpaces() {
  const owned = readOwned()
  const ls = await appCli(['ls'])
  return (Array.isArray(ls?.spaces) ? ls.spaces : []).filter((s) => owned[s.id])
}

/** Every pane of jTicket's spaces, in the window's own order (a tab's panes in split order). */
function panesOf(spaces) {
  const panes = []
  for (const space of spaces) {
    for (const tab of space.tabs ?? []) {
      for (const t of tab.terminals ?? []) {
        if (!t?.pane) continue
        panes.push({ paneId: t.pane, terminal: t.terminal, tabId: tab.id, workspaceId: space.id, status: t.status ? cliStatus(t.status) : null, name: t.name ?? '' })
      }
    }
  }
  return panes
}

/** herdr-core's live terminals that sit in jTicket's spaces. Needs no window. */
async function ownedTerminals() {
  const owned = readOwned()
  const list = await hcRpc('terminal.list', {})
  return (Array.isArray(list?.terminals) ? list.terminals : []).filter((t) => t?.state === 'live' && owned[t.labels?.['herdr.space']])
}

function agentShape(t) {
  return {
    name: t.labels?.['jticket.agent'] ?? '',
    agent: t.status?.app === 'claude-code' ? 'claude' : String(t.status?.app ?? ''),
    agent_status: statusOf(t) ?? 'unknown',
    pane_id: t.labels?.['jticket.pane'] ?? '',
    tab_id: t.labels?.['herdr.tab'] ?? '',
    workspace_id: t.labels?.['herdr.space'] ?? '',
    terminal_title_stripped: String(t.title ?? ''),
    cwd: t.foreground?.cwd ?? t.cwd ?? '',
    terminal: t.address,
  }
}

/**
 * The terminal an agent's name stands for: jTicket's `jticket.agent` label,
 * the one with a program reporting first (a name can outlive its claude on a
 * pane that was dispatched into again). A pane id or a terminal address
 * names one too — the focus buttons pass those.
 */
async function terminalOfAgent(name) {
  const mine = await ownedTerminals()
  const named = mine.filter((t) => t.labels?.['jticket.agent'] === name)
  const hit = named.find((t) => statusOf(t)) ?? named.at(-1) ?? mine.find((t) => t.labels?.['jticket.pane'] === name || t.address === name)
  if (!hit) throw new HerdrError(`herdr-core: no agent ${name}`, 502, 'agent_not_found')
  return hit
}

/** The terminal showing in a pane: jTicket's `jticket.pane` label, else what the window says. */
async function terminalOfPane(paneId) {
  const labelled = (await ownedTerminals()).find((t) => t.labels?.['jticket.pane'] === paneId)
  if (labelled) return labelled
  const shown = panesOf(await ownedSpaces()).find((p) => p.paneId === paneId)
  if (!shown) throw new HerdrError(`herdr-app: no pane ${paneId}`, 502, 'not_found')
  return hcRpc('terminal.get', { terminal: shown.terminal })
}

async function screenOf(address) {
  return String((await hcRpc('terminal.read', { terminal: address, lines: 0 }))?.text ?? '')
}

// ── Making panes ────────────────────────────────────────────────────────────

/** The pane the window gave a terminal it just made (space.new and tab.new answer with the terminal alone). */
async function paneOfTerminal(address) {
  const deadline = Date.now() + PANE_SEEN_MS
  for (;;) {
    const ls = await appCli(['ls'])
    for (const space of ls?.spaces ?? []) {
      for (const tab of space.tabs ?? []) {
        const hit = (tab.terminals ?? []).find((t) => t.terminal === address)
        if (hit?.pane) return hit.pane
      }
    }
    if (Date.now() > deadline) throw new HerdrError(`herdr-app: terminal ${address} never got a pane`, 502, 'not_found')
    await sleep(100)
  }
}

/**
 * Mark a terminal jTicket made: which pane it shows in (so agents are read
 * without the window) and the folder its session should start in (a split
 * inherits its neighbour's folder, whatever cwd was asked for). Best-effort:
 * a terminal that refuses its labels still works, found through the window.
 */
async function markTerminal(address, paneId, cwd) {
  try {
    await hcRpc('terminal.label', { terminal: address, labels: { 'jticket.pane': paneId, ...(cwd ? { 'jticket.cwd': cwd } : {}) } })
  } catch (err) {
    console.warn(`[herdr] could not label ${address}: ${err?.message ?? err}`)
  }
}

async function createWorkspace(flags) {
  const label = String(flags.label ?? '')
  const made = await appDo('space.new', { name: label, ...(flags.cwd ? { folder: flags.cwd } : {}), focus: !flags['no-focus'] })
  if (!made?.space || !made?.terminal) throw new HerdrError('herdr-app: space.new answered without a space', 502)
  // Recorded before anything else can fail: an unrecorded space is one jTicket would never find again.
  writeOwned((spaces) => { spaces[made.space] = { label, at: new Date().toISOString() } })
  const paneId = await paneOfTerminal(made.terminal)
  await markTerminal(made.terminal, paneId, flags.cwd)
  return { workspace: { workspace_id: made.space, label }, tab: { tab_id: made.tab }, root_pane: { pane_id: paneId } }
}

async function createTab(flags) {
  const owned = readOwned()
  if (!owned[flags.workspace]) throw new HerdrError(`herdr-app: no workspace ${flags.workspace}`, 502, 'not_found')
  const made = await appDo('tab.new', { name: String(flags.label ?? ''), space: flags.workspace, ...(flags.cwd ? { folder: flags.cwd } : {}), focus: !flags['no-focus'] })
  if (!made?.tab || !made?.terminal) throw new HerdrError('herdr-app: tab.new answered without a tab', 502)
  const paneId = await paneOfTerminal(made.terminal)
  await markTerminal(made.terminal, paneId, flags.cwd)
  return { tab: { tab_id: made.tab, label: String(flags.label ?? '') }, root_pane: { pane_id: paneId } }
}

async function splitPane(paneId, flags) {
  const made = await appDo('pane.split', { direction: flags.direction === 'down' ? 'down' : 'right', pane: paneId })
  if (!made?.pane || !made?.terminal) throw new HerdrError('herdr-app: pane.split answered without a pane', 502)
  await markTerminal(made.terminal, made.pane, flags.cwd)
  return { pane: { pane_id: made.pane } }
}

/**
 * Close a pane, as the CLI does: a tab's last pane takes the tab with it, and
 * a workspace's last pane the workspace. The app closes an emptied tab by
 * itself, but refuses to close a space's last pane unasked — that ends the
 * space — so there the tab is closed with the confirmation it wants.
 */
async function closePane(paneId) {
  try {
    await appDo('pane.close', { pane: paneId })
  } catch (err) {
    if (!/confirmed/i.test(String(err?.message ?? ''))) throw err
    const space = (await ownedSpaces()).find((s) => panesOf([s]).some((p) => p.paneId === paneId))
    const last = space && panesOf([space])
    // Only ever jTicket's own space, and only when this pane is all it holds.
    if (!space || last.length !== 1) throw err
    await appDo('tab.close', { id: last[0].tabId, confirmed: true })
    writeOwned((spaces) => { delete spaces[space.id] })
  }
}

// ── Agents ──────────────────────────────────────────────────────────────────

const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', 'dash', 'ksh', 'nu'])

/** Is this terminal a shell at its prompt — nothing reporting a status, a shell in the foreground? */
function isFreeShell(t) {
  if (statusOf(t)) return false
  const program = basename(String(t.foreground?.name ?? t.foreground?.argv?.[0] ?? t.argv?.[0] ?? '')).replace(/^-/, '')
  return SHELLS.has(program)
}

/** One word of a shell command line, quoted when it needs to be. */
function shellWord(text) {
  const s = String(text)
  return /^[A-Za-z0-9_/.:=@%+,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * Start claude in a pane's shell under `name`: type the launch line and wait
 * for claude to report a status. Throws what the herdr CLI throws, so the
 * caller's retries hold: `agent_pane_busy` ("not an available shell") while
 * the shell isn't at its prompt, `agent_not_ready` when claude stopped at a
 * startup screen, `timeout` when it never showed.
 */
async function startAgent(name, flags, claudeArgs) {
  const paneId = String(flags.pane ?? '')
  const timeoutMs = Number(flags.timeout) || 30_000
  const t = await terminalOfPane(paneId)
  if (!isFreeShell(t)) throw new HerdrError(`herdr-core: agent target pane ${paneId} is not an available shell`, 502, 'agent_pane_busy')

  // The name is this pane's now: a pane that carried it for an earlier session gives it up.
  for (const other of await ownedTerminals()) {
    if (other.address !== t.address && other.labels?.['jticket.agent'] === name && !statusOf(other)) {
      await hcRpc('terminal.label', { terminal: other.address, labels: { 'jticket.agent': '' } }).catch(() => {})
    }
  }
  await hcRpc('terminal.label', { terminal: t.address, labels: { 'jticket.agent': name } })

  const cwd = t.labels?.['jticket.cwd'] ?? ''
  const here = t.foreground?.cwd ?? t.cwd ?? ''
  const launch = ['claude', ...claudeArgs].map(shellWord).join(' ')
  await hcRpc('terminal.send', { terminal: t.address, text: cwd && cwd !== here ? `cd ${shellWord(cwd)} && ${launch}` : launch }, { timeoutMs: SEND_TIMEOUT_MS })

  const deadline = Date.now() + timeoutMs
  for (let look = 1; ; look++) {
    const now = await hcRpc('terminal.get', { terminal: t.address })
    const status = statusOf(now)
    const notReady = () => new HerdrError(`herdr-core: agent ${name} is blocked during startup and is not ready for prompts`, 502, 'agent_not_ready')
    if (status === 'blocked') throw notReady()
    if (status) return { agent: agentShape(now), type: 'agent_started' }
    if (now?.state !== 'live') throw new HerdrError(`herdr-core: pane ${paneId}'s terminal ended`, 502, 'not_found')
    // claude says nothing while its folder-trust dialog is up: look for it on screen.
    if (look % 5 === 0 && trustDialogKeys(await screenOf(t.address).catch(() => ''))) throw notReady()
    if (Date.now() > deadline) throw new HerdrError('herdr-core: timed out waiting for agent readiness', 502, 'timeout')
    await sleep(POLL_MS)
  }
}

/** Wait until the agent's status is one of `until`; throws `timeout`. */
async function waitForAgent(name, until, timeoutMs) {
  const t = await terminalOfAgent(name)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const now = await hcRpc('terminal.get', { terminal: t.address })
    if (until.includes(statusOf(now) ?? 'unknown')) return { agent: agentShape(now) }
    if (Date.now() > deadline) throw new HerdrError('herdr-core: timed out waiting for agent state', 502, 'timeout')
    await sleep(POLL_MS)
  }
}

/**
 * Type a prompt into an agent and, with `--wait`, see it start: a status in
 * `until`, or a turn that already went by. Throws `agent_prompt_stalled` when
 * nothing moved — the caller then looks at the screen before acting.
 * herdr-core refuses to type into a program that is asking a question
 * (`blocked`); that refusal is thrown as it is.
 */
async function promptAgent(name, prompt, flags) {
  const t = await terminalOfAgent(name)
  const before = Number(t.turn ?? 0)
  await hcRpc('terminal.send', { terminal: t.address, text: prompt }, { timeoutMs: SEND_TIMEOUT_MS })
  if (!flags.wait) return { agent: agentShape(t) }
  const until = flags.until?.length ? flags.until : ['working', 'blocked']
  const deadline = Date.now() + (Number(flags.timeout) || 15_000)
  for (;;) {
    const now = await hcRpc('terminal.get', { terminal: t.address })
    if (until.includes(statusOf(now) ?? 'unknown') || Number(now?.turn ?? 0) > before) return { agent: agentShape(now) }
    if (Date.now() > deadline) throw new HerdrError('herdr-core: no agent activity observed after prompt submission', 502, 'agent_prompt_stalled')
    await sleep(POLL_MS)
  }
}

/** Text as key presses, for `pane send-text` — which types and presses no Enter. Letters, digits and spaces only. */
function textKeys(text) {
  const chars = [...String(text)]
  if (!chars.every((c) => /^[A-Za-z0-9 ]$/.test(c))) throw new HerdrError('herdr-core: only letters, digits and spaces can be typed without Enter', 502, 'unsupported')
  return chars.map((c) => (c === ' ' ? 'space' : c))
}

// ── Focus ───────────────────────────────────────────────────────────────────

async function focusTab(tabId) {
  const space = (await ownedSpaces()).find((s) => (s.tabs ?? []).some((t) => t.id === tabId))
  if (!space) throw new HerdrError(`herdr-app: no tab ${tabId}`, 502, 'not_found')
  await appDo('space.select', { id: space.id })
  await appDo('tab.select', { id: tabId })
}

// ── The herdr CLI's commands ────────────────────────────────────────────────

const BOOLEAN_FLAGS = new Set(['no-focus', 'wait'])

/** `--flag value` pairs (and the bare ones) → an object; `--until` repeats; everything after `--` is `rest`. */
function parseFlags(args) {
  const flags = {}
  const positional = []
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i])
    if (a === '--') return { flags, positional, rest: args.slice(i + 1).map(String) }
    if (!a.startsWith('--')) {
      positional.push(a)
      continue
    }
    const key = a.slice(2)
    if (BOOLEAN_FLAGS.has(key)) flags[key] = true
    else if (key === 'until') (flags.until ??= []).push(String(args[++i]))
    else flags[key] = String(args[++i] ?? '')
  }
  return { flags, positional, rest: [] }
}

const ok = (result = { type: 'ok' }) => JSON.stringify({ result })

/**
 * Answer one herdr CLI command through the Herdr app, as the CLI's stdout:
 * `{ "result": … }` JSON, or the screen's text for the two `read`s. Throws
 * HerdrError for a command the app can't do (`unsupported`).
 */
export async function appRun(args) {
  const [noun, verb] = args
  const id = String(args[2] ?? '')
  const { flags, positional, rest } = parseFlags(args.slice(2))

  if (noun === 'workspace') {
    if (verb === 'list') {
      const workspaces = (await ownedSpaces()).map((s, i) => ({
        workspace_id: s.id,
        label: String(s.name ?? ''),
        number: i + 1,
        focused: !!s.active,
        agent_status: rollUp(panesOf([s]).map((p) => p.status)),
      }))
      return ok({ type: 'workspace_list', workspaces })
    }
    if (verb === 'create') return ok(await createWorkspace(flags))
    if (verb === 'close') {
      if (!readOwned()[id]) throw new HerdrError(`herdr-app: no workspace ${id}`, 502, 'not_found')
      await appDo('space.close', { id, confirmed: true })
      writeOwned((spaces) => { delete spaces[id] })
      return ok()
    }
    if (verb === 'focus') {
      await appDo('space.select', { id })
      return ok()
    }
  }

  if (noun === 'tab') {
    if (verb === 'list') {
      const tabs = []
      for (const space of await ownedSpaces()) {
        if (flags.workspace && space.id !== flags.workspace) continue
        for (const tab of space.tabs ?? []) {
          const panes = panesOf([{ ...space, tabs: [tab] }])
          tabs.push({ tab_id: tab.id, workspace_id: space.id, label: String(tab.name ?? ''), pane_count: panes.length, agent_status: rollUp(panes.map((p) => p.status)), focused: !!tab.active && !!space.active })
        }
      }
      return ok({ type: 'tab_list', tabs })
    }
    if (verb === 'create') return ok(await createTab(flags))
    if (verb === 'rename') {
      await appDo('tab.rename', { id, name: String(args[3] ?? '') })
      return ok()
    }
    if (verb === 'close') {
      await appDo('tab.close', { id, confirmed: true })
      return ok()
    }
    if (verb === 'focus') {
      await focusTab(id)
      return ok()
    }
  }

  if (noun === 'pane') {
    if (verb === 'list') {
      const [spaces, terminals] = await Promise.all([ownedSpaces(), ownedTerminals().catch(() => [])])
      const byAddress = new Map(terminals.map((t) => [t.address, t]))
      const panes = panesOf(spaces)
        .filter((p) => !flags.workspace || p.workspaceId === flags.workspace)
        .map((p) => {
          const t = byAddress.get(p.terminal)
          return {
            pane_id: p.paneId,
            tab_id: p.tabId,
            workspace_id: p.workspaceId,
            label: t?.labels?.['jticket.label'] ?? '',
            agent: t?.labels?.['jticket.agent'] ?? '',
            agent_status: (t ? statusOf(t) : p.status) ?? 'unknown',
            cwd: t?.foreground?.cwd ?? t?.cwd ?? '',
            terminal: p.terminal,
          }
        })
      return ok({ type: 'pane_list', panes })
    }
    if (verb === 'split') return ok(await splitPane(id, flags))
    if (verb === 'rename') {
      const label = String(args[3] ?? '')
      await appDo('pane.rename', { pane: id, name: label })
      // Kept on the terminal too: the window's listing doesn't say what a pane is called.
      const t = await terminalOfPane(id).catch(() => null)
      if (t) await hcRpc('terminal.label', { terminal: t.address, labels: { 'jticket.label': label } }).catch(() => {})
      return ok()
    }
    if (verb === 'close') {
      await closePane(id)
      return ok()
    }
    if (verb === 'read') return screenOf((await terminalOfPane(id)).address)
    if (verb === 'send-text') {
      await hcRpc('terminal.keys', { terminal: (await terminalOfPane(id)).address, keys: textKeys(args[3]) })
      return ok()
    }
    if (verb === 'send-keys') {
      await hcRpc('terminal.keys', { terminal: (await terminalOfPane(id)).address, keys: args.slice(3).map(String) })
      return ok()
    }
  }

  if (noun === 'agent') {
    if (verb === 'list') {
      const agents = (await ownedTerminals()).filter((t) => statusOf(t)).map(agentShape)
      return ok({ type: 'agent_list', agents })
    }
    if (verb === 'start') return ok(await startAgent(String(positional[0] ?? ''), flags, rest))
    if (verb === 'get') return ok({ agent: agentShape(await terminalOfAgent(id)) })
    if (verb === 'wait') return ok(await waitForAgent(id, flags.until ?? [], Number(flags.timeout) || 30_000))
    if (verb === 'prompt') return ok(await promptAgent(id, String(args[3] ?? ''), parseFlags(args.slice(4)).flags))
    if (verb === 'send-keys') {
      await hcRpc('terminal.keys', { terminal: (await terminalOfAgent(id)).address, keys: args.slice(3).map(String) })
      return ok()
    }
    if (verb === 'read') return screenOf((await terminalOfAgent(id)).address)
    if (verb === 'focus') {
      const t = await terminalOfAgent(id)
      await appDo('agent.focus', { terminal: t.address }).catch(() => appDo('pane.focus', { terminal: t.address }))
      return ok()
    }
  }

  throw new HerdrError(`herdr: the Herdr app has no "${[noun, verb].filter(Boolean).join(' ')}"`, 502, 'unsupported')
}

/** Is the Herdr app installed at all? (Whether its window is open is `workspace list`'s to say.) */
export async function appInstalled() {
  return !!(await binFor('app')) && !!(await binFor('hc'))
}

/** The bundle a "go to herdr" button brings to the front. */
export const HERDR_APP_BUNDLE_ID = 'dev.herdr.app'
