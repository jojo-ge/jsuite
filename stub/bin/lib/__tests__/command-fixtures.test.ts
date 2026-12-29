// The port claim, the fake dev server and its clean-up. `runCommand` and
// `killCommands` are held by the `run` cases of main-stack-command.test.ts.
import type { ChildProcess } from 'node:child_process'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { devPidFile } from '../slot.js'
import { CLAIM_OFFSET, claimBlock, fakeDevServer, killDevServers, listening, releaseBlocks } from './command-fixtures.js'

const children: ChildProcess[] = []
const servers: net.Server[] = []
const scratch: string[] = []

function devServer(port: number, lifeMs?: number): ChildProcess {
  const child = spawn(process.execPath, ['-e', fakeDevServer(lifeMs), String(port)], { detached: true, stdio: 'ignore' })
  children.push(child)
  return child
}

afterEach(async () => {
  for (const child of children.splice(0))
    child.kill('SIGKILL')
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
  await releaseBlocks()
})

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
    servers.push(server)
    await new Promise<void>(resolve => server.listen(base + 10, '127.0.0.1', resolve))
    await releaseBlocks()
    expect(await claimBlock()).not.toBe(base)
  })
})

describe('the fake dev server', () => {
  it('ends by itself, after 120 s unless told', async () => {
    expect(fakeDevServer()).toContain('process.exit(), 120000)')
    const child = devServer(await claimBlock() + 10, 100)
    expect(await once(child, 'exit')).toEqual([0, null])
  })

  it('is killed by the pid file of its scratch repo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'command-fixtures-'))
    scratch.push(dir)
    const port = await claimBlock() + 20
    const child = devServer(port)
    await vi.waitFor(async () => expect(await listening(port)).toBe(true), 4000)
    fs.mkdirSync(path.dirname(devPidFile(dir, 2)), { recursive: true })
    fs.writeFileSync(devPidFile(dir, 2), `${child.pid}\n`)
    const exit = once(child, 'exit')
    killDevServers(dir)
    expect(await exit).toEqual([null, 'SIGKILL'])
  })
})
