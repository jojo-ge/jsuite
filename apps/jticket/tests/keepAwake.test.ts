import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Mac stays awake while a run is on (TICK-1851), through the real
// auto-loop plugin: its tick, its shutdown hook, and `caffeinate` played by a
// fake spawn.

class FakeChild extends EventEmitter {
  unref = vi.fn()
  kill = vi.fn(() => {
    this.emit('exit', null, 'SIGTERM')
    return true
  })
}
const spawned: Array<{ cmd: string; args: string[]; child: FakeChild }> = []
const spawn = vi.fn((cmd: string, args: string[]) => {
  const child = new FakeChild()
  spawned.push({ cmd, args, child })
  return child
})
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), spawn: (cmd: string, args: string[]) => spawn(cmd, args) }))

const TICK_MS = 5_000
let store: { projects: any[]; graphs: any[] }
let close: () => void
const project = (enabled: boolean) => ({ id: 'p', auto: { enabled } })
const tick = () => vi.advanceTimersByTimeAsync(TICK_MS)
const running = () => spawned.filter((s) => !s.child.kill.mock.calls.length)

async function startPlugin() {
  vi.resetModules()
  const plugin = (await import('../server/plugins/autoLoop')).default as unknown as (app: unknown) => void
  plugin({ hooks: { hook: (_name: string, fn: () => void) => (close = fn) } })
}

beforeEach(() => {
  vi.useFakeTimers()
  spawned.length = 0
  spawn.mockClear()
  store = { projects: [project(false)], graphs: [] }
  vi.stubGlobal('defineNitroPlugin', (fn: unknown) => fn)
  vi.stubGlobal('enginesEnabled', () => true)
  vi.stubGlobal('loadStore', () => store)
  vi.stubGlobal('advanceAutoLoop', async () => null)
  vi.stubGlobal('graphsToAdvance', () => [])
  vi.stubGlobal('contractsToAdvance', () => [])
  vi.stubGlobal('closeFinishedJobPanes', async () => 0)
})
afterEach(() => {
  close?.()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('caffeinate, while a run is on', () => {
  it('one child when a run turns on, no second for a second run, gone when the last run ends', async () => {
    await startPlugin()
    await tick()
    expect(spawned).toHaveLength(0)

    store.projects = [project(true)]
    await tick()
    expect(spawned).toMatchObject([{ cmd: 'caffeinate', args: ['-i', '-s', '-w', String(process.pid)] }])
    store.projects = [project(true), project(true)]
    await tick()
    await tick()
    expect(spawned).toHaveLength(1)

    store.projects = [project(false), project(true)]
    await tick()
    expect(running()).toHaveLength(1)
    store.projects = [project(false), project(false)]
    await tick()
    expect(running()).toHaveLength(0)
    expect(spawned).toHaveLength(1)
  })

  it('a graph run holds it as well, and one killed from outside is started again', async () => {
    store.graphs = [{ id: 'g', run: { enabled: true } }]
    await startPlugin()
    await tick()
    expect(spawned).toHaveLength(1)
    spawned[0]!.child.emit('exit', null, 'SIGKILL')
    await tick()
    expect(spawned).toHaveLength(2)
    store.graphs = [{ id: 'g', run: { enabled: false } }, { id: 'h', run: null }]
    await tick()
    expect(spawned[1]!.child.kill).toHaveBeenCalledOnce()
  })

  it('is let go when the server shuts down', async () => {
    store.projects = [project(true)]
    await startPlugin()
    await tick()
    close()
    expect(spawned[0]!.child.kill).toHaveBeenCalledOnce()
  })

  it.each(['reported after spawn', 'thrown by spawn'])('no caffeinate on the host (%s) is said once, and the ticks go on', async (how) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const missing = Object.assign(new Error('spawn caffeinate ENOENT'), { code: 'ENOENT' })
    if (how === 'thrown by spawn') spawn.mockImplementationOnce(() => { throw missing })
    store.projects = [project(true)]
    await startPlugin()
    await tick()
    spawned[0]?.child.emit('error', missing)
    await tick()
    store.projects = [project(false)]
    await tick()
    store.projects = [project(true)]
    await tick()
    expect(spawn).toHaveBeenCalledOnce()
    expect(log.mock.calls.filter(([line]) => String(line).includes('caffeinate'))).toHaveLength(1)
    expect(error).not.toHaveBeenCalled()
  })

  it('a timer firing long after it was due means the machine slept', async () => {
    await startPlugin()
    const { lastWake } = await import('../server/utils/keepAwake')
    await tick()
    await tick()
    expect(lastWake()).toBe(0)
    vi.setSystemTime(Date.now() + 25 * 60_000)
    await tick()
    expect(lastWake()).toBe(Date.now())
  })

  it('a sandbox starts none, even with its engines on', async () => {
    vi.stubEnv('JTICKET_SANDBOX', '1')
    store.projects = [project(true)]
    await startPlugin()
    await tick()
    expect(spawned).toHaveLength(0)
  })
})
