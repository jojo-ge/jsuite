// The port claim, the command runner, the fake dev server and the release.
import type { ChildProcess } from 'node:child_process'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { devPidFile } from '../slot.js'
import { CLAIM_OFFSET, fakeDevServer, listening, release, useCommandFixtures } from './command-fixtures.js'

const { claimBlock, runCommand, scratchDir } = useCommandFixtures()

// `onTestFinished` runs after every `afterEach`, the fixtures' release too:
// what a case starts here is still up when the release comes.
function devServer(port: number, lifeMs?: number): ChildProcess {
  const child = spawn(process.execPath, ['-e', fakeDevServer(lifeMs), String(port)], { detached: true, stdio: 'ignore' })
  onTestFinished(() => { child.kill('SIGKILL') })
  return child
}

/** Runs a script that hangs: tsx starts it in a child, which writes `started`, and both end by themselves only after 30 s. */
function hangs(dir = scratchDir('command-fixtures-')): { started: string, ended: Promise<unknown> } {
  const started = path.join(dir, 'started')
  fs.writeFileSync(path.join(dir, 'hangs.ts'), `require('node:fs').writeFileSync('${started}', ''); setTimeout(() => {}, 30_000)`)
  return { started, ended: runCommand(path.join(dir, 'hangs.ts'), [], { cwd: dir, env: process.env }) }
}

/** What still holds the output of a command: tsx, or the script it runs in a child. `ended` settles once neither does. */
function left(ended: Promise<unknown>): Promise<unknown> {
  return Promise.race([ended.then(() => 'nothing'), new Promise(resolve => setImmediate(resolve, 'a process'))])
}

// Other specs claim blocks while these run, so no case may count on a block
// it has released.
describe('claimBlock', () => {
  it('holds a block against every other process', async () => {
    const base = await claimBlock()
    // Another process, which binds the claim's port as `claimBlock` does there.
    const elsewhere = spawnSync(process.execPath, ['-e', `require('net').createServer().on('error', e => { console.log(e.code); process.exit() }).listen(${base + CLAIM_OFFSET}, '127.0.0.1', () => { console.log('bound'); process.exit() })`], { encoding: 'utf8' })
    expect(elsewhere.stdout.trim()).toBe('EADDRINUSE')
    expect(await claimBlock()).not.toBe(base)
  })

  it('passes over a block with a port in use that nobody claimed', async () => {
    const base = await claimBlock()
    const server = net.createServer()
    onTestFinished(() => { server.close() })
    await new Promise<void>(resolve => server.listen(base + 10, '127.0.0.1', resolve))
    await release()
    expect(await claimBlock()).not.toBe(base)
  })
})

describe('runCommand', () => {
  it('leaves no process behind when released right after the start', async () => {
    const { ended } = hangs()
    expect(await left(ended)).toBe('a process')
    await release()
    expect(await left(ended)).toBe('nothing')
  })

  it('leaves no script behind that tsx had started', async () => {
    const { started, ended } = hangs()
    await vi.waitFor(() => expect(fs.existsSync(started)).toBe(true), 20_000)
    expect(await left(ended)).toBe('a process')
    await release()
    expect(await left(ended)).toBe('nothing')
  }, 25_000)

  // The release through the real `afterEach` of a case cut short. `afterAll`
  // reads what it left, so the case is whole when `-t` picks it alone.
  describe('in a case that passes its time limit', () => {
    let ended: Promise<unknown> | undefined
    it.fails('is cut short by a 1 ms limit', async () => {
      ({ ended } = hangs())
      await ended
    }, 1)
    afterAll(async () => {
      expect(ended && await left(ended)).toBe('nothing')
    })
  })
})

describe('the fake dev server', () => {
  it('ends by itself, after 120 s unless told', async () => {
    expect(fakeDevServer()).toContain('process.exit(), 120000)')
    const child = devServer(await claimBlock() + 10, 100)
    expect(await once(child, 'exit')).toEqual([0, null])
  })
})

describe('useCommandFixtures', () => {
  it('releases all it handed out after the case, in the one order that leaves nothing', async () => {
    const dir = scratchDir('command-fixtures-')
    const port = await claimBlock() + 20
    const server = devServer(port)
    const serverExit = once(server, 'exit')
    fs.mkdirSync(path.dirname(devPidFile(dir, 2)), { recursive: true })
    fs.writeFileSync(devPidFile(dir, 2), `${server.pid}\n`)

    const order: string[] = []
    const { started, ended } = hangs(dir)
    // It ends once tsx and the script tsx started are both gone; by itself only after 30 s.
    void ended.then(() => order.push('command ended'))
    await vi.waitFor(async () => expect([await listening(port), fs.existsSync(started)]).toEqual([true, true]), 20_000)

    const { kill } = process
    const { rmSync } = fs
    const { close } = net.Server.prototype
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      order.push(pid === -server.pid! ? 'dev server killed' : 'command killed')
      return kill.call(process, pid, signal)
    })
    vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      order.push(`${target === dir ? 'folder' : target} removed`)
      rmSync(target, options)
    })
    vi.spyOn(net.Server.prototype, 'close').mockImplementation(function (this: net.Server, done) {
      order.push('block released')
      return close.call(this, done)
    })

    onTestFinished(async () => {
      vi.restoreAllMocks()
      expect(order).toEqual(['command killed', 'command ended', 'dev server killed', 'folder removed', 'block released'])
      expect(await serverExit).toEqual([null, 'SIGKILL'])
      expect(fs.existsSync(dir)).toBe(false)
    })
  }, 25_000)
})
