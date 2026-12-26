// @jsuite/herdr with the Herdr desktop app as its backend
// (JTICKET_HERDR_BACKEND=app): the herdr CLI's commands answered through
// `herdr-app` and `hc`. Both are scripted fakes (tests/fixtures/fake-herdr-app)
// over one state file — a window of spaces, tabs and panes, and herdr-core's
// terminals — so the packing, the claude launch and every refusal replay
// exactly. The CLI backend's own suite is tests/herdr.test.ts.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'herdr-app-test-'))
const FIXTURES = join(__dirname, 'fixtures', 'fake-herdr-app')
const STATE = join(dir, 'state.json')
const LOG = join(dir, 'calls.log')
// Set before the adapter loads: it resolves each binary once.
process.env.HC_BIN = join(FIXTURES, 'hc.mjs')
process.env.HERDR_APP_BIN = join(FIXTURES, 'herdr-app.mjs')
process.env.FAKE_HERDR_APP_STATE = STATE
process.env.FAKE_HERDR_APP_LOG = LOG
process.env.JSUITE_HERDR_LOCK = join(dir, 'dispatch.lock')

const backendWas = process.env.JTICKET_HERDR_BACKEND
const dataDirWas = process.env.JSUITE_DATA_DIR
let herdr: typeof import('@jsuite/herdr')
let dataDirs = 0
beforeAll(async () => {
  chmodSync(process.env.HC_BIN!, 0o755)
  chmodSync(process.env.HERDR_APP_BIN!, 0o755)
  herdr = await import('@jsuite/herdr')
})
afterAll(() => {
  if (backendWas === undefined) delete process.env.JTICKET_HERDR_BACKEND
  else process.env.JTICKET_HERDR_BACKEND = backendWas
  process.env.JSUITE_DATA_DIR = dataDirWas
})

interface FakeTerminal { address: string; state: string; labels: Record<string, string>; status: { state: string } | null; typed: string[]; foreground: { name: string; cwd: string }; turn: number }
interface FakeState { spaces: Array<{ id: string; name: string; tabs: Array<{ id: string; name: string; panes: Array<{ pane: string; terminal: string; name?: string }> }> }>; terminals: Record<string, FakeTerminal> }

/** A fresh window (holding `spaces` — the human's own) and a fresh .data, so no space is jTicket's yet. */
function scenario(s: Record<string, unknown> = {}) {
  writeFileSync(STATE, JSON.stringify({ seq: 0, spaces: [], terminals: {}, ...s }))
  writeFileSync(LOG, '')
  const data = join(dir, `data-${++dataDirs}`)
  mkdirSync(data, { recursive: true })
  process.env.JSUITE_DATA_DIR = data
  process.env.JTICKET_HERDR_BACKEND = 'app'
  herdr.invalidateHerdrState()
  return data
}
const state = () => JSON.parse(readFileSync(STATE, 'utf8')) as FakeState
const patch = (mutate: (s: any) => void) => {
  const s = state()
  mutate(s)
  writeFileSync(STATE, JSON.stringify(s))
}
const calls = () => readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as any[])
const appCalls = (command: string) => calls().filter((c) => c[0] === 'app' && c[2] === command).map((c) => c[3])
const hcCalls = (method: string) => calls().filter((c) => c[0] === 'hc' && c[1] === method).map((c) => c[2])
const terminalOf = (paneId: string) => {
  const s = state()
  const pane = s.spaces.flatMap((sp) => sp.tabs.flatMap((t) => t.panes)).find((p) => p.pane === paneId)!
  return s.terminals[pane.terminal]!
}
const code = (p: Promise<unknown>) => p.then(() => 'resolved', (e) => e?.code ?? `no code: ${e?.message}`)

beforeEach(() => scenario())

describe('picking the backend', () => {
  it('is the CLI unless JTICKET_HERDR_BACKEND says app', () => {
    delete process.env.JTICKET_HERDR_BACKEND
    expect(herdr.herdrBackend()).toBe('cli')
    process.env.JTICKET_HERDR_BACKEND = ' App '
    expect(herdr.herdrBackend()).toBe('app')
    process.env.JTICKET_HERDR_BACKEND = 'cli'
    expect(herdr.herdrBackend()).toBe('cli')
  })
  it('takes an unknown value for the CLI', () => {
    process.env.JTICKET_HERDR_BACKEND = 'tmux'
    expect(herdr.herdrBackend()).toBe('cli')
  })
  it('refuses the socket API, so nothing reads the CLI session by mistake', async () => {
    expect(await code(herdr.herdrRequest('jticket', 'session.snapshot'))).toBe('backend_app')
    expect(await code(herdr.subscribeHerdr('jticket', [], () => {}))).toBe('backend_app')
  })
})

describe('workspaces are spaces jTicket made', () => {
  it('makes a space without taking focus, and hands back its first tab and pane', async () => {
    const made = await herdr.ensureHerdrWorkspace('My project', '/repo')
    expect(appCalls('space.new')).toEqual([{ name: 'My project', folder: '/repo', focus: false }])
    const space = state().spaces[0]!
    expect(made).toEqual({ workspaceId: space.id, freshTab: { tabId: space.tabs[0]!.id, paneId: space.tabs[0]!.panes[0]!.pane } })
    // The pane and its folder are kept on the terminal, so agents read without the window.
    expect(terminalOf(made.freshTab!.paneId).labels).toMatchObject({ 'jticket.pane': made.freshTab!.paneId, 'jticket.cwd': '/repo' })
  })

  it('finds its own space by label the second time', async () => {
    const first = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const again = await herdr.ensureHerdrWorkspace('My project', '/repo')
    expect(again).toEqual({ workspaceId: first.workspaceId, freshTab: null })
    expect(appCalls('space.new')).toHaveLength(1)
  })

  it('never lists, or packs panes into, a space the human made — even one with the same name', async () => {
    scenario({ seq: 10, spaces: [{ id: 'sp-human', name: 'My project', folder: '/repo', active: true, tabs: [{ id: 'tb-human', name: '1', active: true, panes: [{ pane: 'pa-human', terminal: 't-human' }] }] }], terminals: { 't-human': { address: 't-human', state: 'live', labels: { 'herdr.space': 'sp-human', 'herdr.tab': 'tb-human' }, status: { app: 'claude-code', state: 'working' }, turn: 1, cwd: '/repo', foreground: { name: 'claude', cwd: '/repo' }, typed: [] } } })
    expect((await herdr.herdrState(true)).workspaces).toEqual([])
    expect((await herdr.herdrJson(['agent', 'list'])).result.agents).toEqual([])
    const made = await herdr.ensureHerdrWorkspace('My project', '/repo')
    expect(made.workspaceId).not.toBe('sp-human')
    const { workspaces } = await herdr.herdrState(true)
    expect(workspaces.map((w) => w.workspaceId)).toEqual([made.workspaceId])
  })

  it('reads the shape the boards use: tabs, pane counts, the most urgent status', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', null)
    patch((s) => { Object.values<any>(s.terminals)[0].status = { app: 'claude-code', state: 'working' }; Object.values<any>(s.terminals)[1].status = { app: 'claude-code', state: 'blocked' } })
    expect(await herdr.herdrState(true)).toEqual({
      available: true,
      workspaces: [{ workspaceId, label: 'My project', focused: false, agentStatus: 'blocked', tabs: [{ tabId: freshTab!.tabId, label: 'PROJ-1', paneCount: 2, agentStatus: 'blocked', focused: false }] }],
    })
  })

  it('closes only its own', async () => {
    const { workspaceId } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    patch((s) => { s.spaces.push({ id: 'sp-human', name: 'mine', folder: '/', active: false, tabs: [] }) })
    expect(await code(herdr.herdrJson(['workspace', 'close', 'sp-human']))).toBe('not_found')
    await herdr.herdrJson(['workspace', 'close', workspaceId])
    expect(state().spaces.map((s) => s.id)).toEqual(['sp-human'])
    expect((await herdr.herdrState(true)).workspaces).toEqual([])
  })

  it('is one .data’s own: another jTicket (a sandbox) sees none of it', async () => {
    await herdr.ensureHerdrWorkspace('My project', '/repo')
    const { freshTab } = await herdr.ensureHerdrWorkspace('Other', '/repo')
    await herdr.startClaudeIn(freshTab!.paneId, 'TICK-1', 'go')
    expect((await herdr.herdrJson(['agent', 'list'])).result.agents).toHaveLength(1)
    const sandbox = join(dir, 'sandbox-data')
    mkdirSync(sandbox, { recursive: true })
    process.env.JSUITE_DATA_DIR = sandbox
    expect((await herdr.herdrState(true)).workspaces).toEqual([])
    expect((await herdr.herdrJson(['agent', 'list'])).result.agents).toEqual([])
  })
})

describe('packing panes', () => {
  it('packs four to a tab — right, then each column down — and opens the next tab for the fifth', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const p1 = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    const p2 = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', null)
    const p3 = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', null)
    const p4 = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', null)
    expect(p1).toEqual(freshTab)
    expect(appCalls('tab.rename')).toEqual([{ id: freshTab!.tabId, name: 'PROJ-1' }])
    // The app has no pane geometry: the pack reads the window's split order instead.
    expect(appCalls('pane.split')).toEqual([
      { direction: 'right', pane: p1.paneId },
      { direction: 'down', pane: p1.paneId },
      { direction: 'down', pane: p2.paneId },
    ])
    expect(new Set([p1.tabId, p2.tabId, p3.tabId, p4.tabId]).size).toBe(1)

    const p5 = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', null)
    expect(p5.tabId).not.toBe(p1.tabId)
    expect(appCalls('tab.new')).toEqual([{ name: 'PROJ-1 · 2', space: workspaceId, folder: '/repo', focus: false }])
  })

  it('makes a job its own tab', async () => {
    const { workspaceId } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const job = await herdr.createJobTab(workspaceId, 'PROJ-1 · merge', '/repo')
    const again = await herdr.createJobTab(workspaceId, 'PROJ-1 · merge', '/repo')
    expect(appCalls('tab.new').map((a) => a.name)).toEqual(['PROJ-1 · merge', 'PROJ-1 · merge 2'])
    expect(job.paneId).not.toBe(again.paneId)
  })

  it('names a pane in the window and on its terminal, and closes one', async () => {
    const { freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    expect(await herdr.renamePane(freshTab!.paneId, 'TICK-7 · fix the thing')).toBe(true)
    expect(appCalls('pane.rename')).toEqual([{ pane: freshTab!.paneId, name: 'TICK-7 · fix the thing' }])
    const { panes } = (await herdr.herdrJson(['pane', 'list'])).result
    expect(panes).toMatchObject([{ pane_id: freshTab!.paneId, tab_id: freshTab!.tabId, label: 'TICK-7 · fix the thing', agent_status: 'unknown' }])
    expect(await code(herdr.herdrJson(['pane', 'close', 'wF9:p1']))).toBe('not_found')
  })

  it('closes a tab with its last pane, and the workspace with its last — as the CLI does', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const a = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    const job = await herdr.createJobTab(workspaceId, 'PROJ-1 · merge', '/repo')
    await herdr.herdrJson(['pane', 'close', job.paneId])
    expect((await herdr.herdrJson(['tab', 'list'])).result.tabs.map((t: any) => t.label)).toEqual(['PROJ-1'])
    // The app refuses to close a space's last pane unasked; jTicket's own space goes with it.
    await herdr.herdrJson(['pane', 'close', a.paneId])
    expect(appCalls('tab.close')).toEqual([{ id: a.tabId, confirmed: true }])
    expect(state().spaces).toEqual([])
    expect((await herdr.herdrState(true)).workspaces).toEqual([])
    // …and the next dispatch makes the project's workspace again.
    const again = await herdr.ensureHerdrWorkspace('My project', '/repo')
    expect(again.workspaceId).not.toBe(workspaceId)
    expect(again.freshTab).not.toBeNull()
  })

  it('says so for what the app has no word for', async () => {
    expect(await code(herdr.herdrJson(['pane', 'layout', '--pane', 'x']))).toBe('unsupported')
  })
})

describe('starting claude', () => {
  async function pane(cwd = '/repo') {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    return cwd === '/repo' ? herdr.acquirePackedPane(workspaceId, 'PROJ-1', cwd, freshTab) : herdr.createJobTab(workspaceId, 'review', cwd)
  }

  it('types the launch line into the pane’s shell, waits for claude, then sends the prompt', async () => {
    const p = await pane()
    const name = await herdr.startClaudeIn(p.paneId, 'TICK-7', '/jimplement TICK-7', { args: ['--model', 'claude-opus-5-5', '--session-id', 'abc', '--append-system-prompt', "it's two words"] })
    expect(name).toBe('tick-7')
    const t = terminalOf(p.paneId)
    expect(t.typed).toEqual([`claude --model claude-opus-5-5 --session-id abc --append-system-prompt 'it'\\''s two words'`, '/jimplement TICK-7'])
    expect(t.labels['jticket.agent']).toBe('tick-7')
    expect((await herdr.herdrJson(['agent', 'list'])).result.agents).toMatchObject([{ name: 'tick-7', agent: 'claude', agent_status: 'working', pane_id: p.paneId, tab_id: p.tabId }])
    // What jTicket types is never signed as another agent's message.
    expect(hcCalls('terminal.send').every((s) => !('caller' in s))).toBe(true)
  })

  it('moves to the folder it was asked for when the pane started somewhere else', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    await herdr.acquirePackedPane(workspaceId, 'review R-1', '/repo', freshTab)
    // A split starts in its neighbour's folder, whatever cwd it was made for.
    const second = await herdr.acquirePackedPane(workspaceId, 'review R-1', '/worktrees/with space', null)
    await herdr.startClaudeIn(second.paneId, 'r-1-b', 'review it')
    expect(terminalOf(second.paneId).typed[0]).toBe(`cd '/worktrees/with space' && claude`)
  })

  it('gives a second session of the same name the next free one', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const a = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    const b = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', null)
    expect(await herdr.startClaudeIn(a.paneId, 'TICK-7', 'go')).toBe('tick-7')
    expect(await herdr.startClaudeIn(b.paneId, 'TICK-7', 'go')).toBe('tick-7-2')
  })

  it('hands a name on once its claude is gone, so the name means the live session', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const a = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    const b = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', null)
    await herdr.startClaudeIn(a.paneId, 'TICK-7', 'go')
    // claude exits: the shell is back, and the agent is no longer listed.
    patch((s) => { const t = s.terminals[terminalOf(a.paneId).address]; t.status = null; t.foreground.name = 'zsh' })
    expect((await herdr.herdrJson(['agent', 'list'])).result.agents).toEqual([])
    expect(await herdr.startClaudeIn(b.paneId, 'TICK-7', 'again')).toBe('tick-7')
    expect(terminalOf(a.paneId).labels['jticket.agent']).toBeUndefined()
    expect((await herdr.herdrJson(['agent', 'get', 'tick-7'])).result.agent.pane_id).toBe(b.paneId)
  })

  it('accepts the folder-trust dialog claude says nothing about, then carries on', async () => {
    const p = await pane()
    patch((s) => { s.launch = ['trust'] })
    expect(await herdr.startClaudeIn(p.paneId, 'TICK-7', 'go')).toBe('tick-7')
    expect(terminalOf(p.paneId).typed).toEqual(['claude', '<down enter>', 'go'])
  })

  it('will not start a second claude in a pane whose program is still running', async () => {
    const p = await pane()
    await herdr.startClaudeIn(p.paneId, 'TICK-7', 'go')
    const err = await herdr.herdrJson(['agent', 'start', 'tick-8', '--kind', 'claude', '--pane', p.paneId, '--timeout', '500']).catch((e) => e)
    expect(err.code).toBe('agent_pane_busy')
    expect(err.message).toContain('not an available shell')
    expect(terminalOf(p.paneId).typed).toEqual(['claude', 'go'])
  })

  it('times out, in the CLI’s words, when claude never shows', async () => {
    const p = await pane()
    patch((s) => { s.launch = ['never'] })
    expect(await code(herdr.herdrJson(['agent', 'start', 'tick-7', '--kind', 'claude', '--pane', p.paneId, '--timeout', '400']))).toBe('timeout')
  })

  it('says not ready when claude comes up asking', async () => {
    const p = await pane()
    patch((s) => { s.launch = ['blocked'] })
    expect(await code(herdr.herdrJson(['agent', 'start', 'tick-7', '--kind', 'claude', '--pane', p.paneId, '--timeout', '400']))).toBe('agent_not_ready')
  })
})

describe('prompting a running claude', () => {
  async function running() {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const p = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    const name = await herdr.startClaudeIn(p.paneId, 'TICK-7', 'go')
    patch((s) => { s.terminals[terminalOf(p.paneId).address].status.state = 'idle' })
    return { ...p, name }
  }

  it('sends a check-in and sees claude start on it', async () => {
    const a = await running()
    await herdr.submitPrompt(a.name, 'still there?')
    expect(terminalOf(a.paneId).typed.at(-1)).toBe('still there?')
    expect((await herdr.herdrJson(['agent', 'get', a.name])).result.agent.agent_status).toBe('working')
  })

  it('counts a turn that already went by as started', async () => {
    const a = await running()
    patch((s) => { s.prompt = ['fast'] })
    await herdr.herdrJson(['agent', 'prompt', a.name, 'quick one', '--wait', '--until', 'working', '--until', 'blocked', '--timeout', '400'])
    expect(terminalOf(a.paneId).typed.at(-1)).toBe('quick one')
  })

  it('reports a prompt that moved nothing as stalled', async () => {
    const a = await running()
    patch((s) => { s.prompt = ['lost'] })
    expect(await code(herdr.herdrJson(['agent', 'prompt', a.name, 'hello', '--wait', '--until', 'working', '--until', 'blocked', '--timeout', '400']))).toBe('agent_prompt_stalled')
  })

  it('never types into a claude that is asking the human a question', async () => {
    const a = await running()
    patch((s) => { s.terminals[terminalOf(a.paneId).address].status.state = 'blocked' })
    expect(await code(herdr.herdrJson(['agent', 'prompt', a.name, 'still there?', '--wait', '--timeout', '400']))).toBe('blocked')
    expect(terminalOf(a.paneId).typed).toEqual(['claude', 'go'])
  })

  it('reads the screen, presses keys and waits, by agent name', async () => {
    const a = await running()
    expect(await herdr.herdrJson(['agent', 'wait', a.name, '--until', 'idle', '--timeout', '400'])).toMatchObject({ result: { agent: { name: a.name, agent_status: 'idle' } } })
    expect(await code(herdr.herdrJson(['agent', 'wait', a.name, '--until', 'working', '--timeout', '300']))).toBe('timeout')
    await herdr.herdrJson(['agent', 'send-keys', a.name, 'esc'])
    expect(terminalOf(a.paneId).typed.at(-1)).toBe('<esc>')
    expect(await code(herdr.herdrJson(['agent', 'get', 'nobody']))).toBe('agent_not_found')
  })

  it('reads herdr-core’s error as stopped, not as a question', async () => {
    const a = await running()
    patch((s) => { s.terminals[terminalOf(a.paneId).address].status.state = 'error' })
    expect((await herdr.herdrJson(['agent', 'get', a.name])).result.agent.agent_status).toBe('idle')
  })
})

describe('the Herdr window closed', () => {
  it('makes dispatch unavailable, and still reads the agents that are running', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const p = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    await herdr.startClaudeIn(p.paneId, 'TICK-7', 'go')
    patch((s) => { s.windowClosed = true })
    expect(await herdr.herdrState(true)).toEqual({ available: false, workspaces: [] })
    const err = await herdr.ensureHerdrWorkspace('Another', '/repo').catch((e) => e)
    expect(err).toMatchObject({ statusCode: 503, code: 'server_not_running' })
    // The watchdog's read: a session whose window is closed is not a session that is gone.
    expect((await herdr.herdrJson(['agent', 'list'])).result.agents).toMatchObject([{ name: 'tick-7', agent_status: 'working', pane_id: p.paneId }])
  })
})

describe('going to a session', () => {
  it('shows an agent by name or by its pane, and a tab in its space', async () => {
    const { workspaceId, freshTab } = await herdr.ensureHerdrWorkspace('My project', '/repo')
    const p = await herdr.acquirePackedPane(workspaceId, 'PROJ-1', '/repo', freshTab)
    await herdr.startClaudeIn(p.paneId, 'TICK-7', 'go')
    const address = terminalOf(p.paneId).address
    await herdr.herdrJson(['agent', 'focus', 'tick-7'])
    await herdr.herdrJson(['agent', 'focus', p.paneId])
    expect(appCalls('agent.focus')).toEqual([{ terminal: address }, { terminal: address }])
    await herdr.herdrJson(['tab', 'focus', p.tabId])
    expect(appCalls('space.select')).toEqual([{ id: workspaceId }])
    expect(appCalls('tab.select')).toEqual([{ id: p.tabId }])
    await herdr.herdrJson(['workspace', 'focus', workspaceId])
    expect(appCalls('space.select')).toHaveLength(2)
  })
})
