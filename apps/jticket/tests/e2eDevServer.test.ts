import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { instanceEnv } from '../test/harness/instance'

// The dev server e2e-bundle-media.sh starts (e2e-dev-server.sh), with two gates
// at once on one machine (TICK-2106). The shell code runs for real; `pnpm` is a
// stand-in that keeps what matters of `nuxt dev`: it listens in a child process,
// and on a taken port it moves to another one instead of failing.

const LIB = join(__dirname, 'e2e-dev-server.sh')

// Answers every request with the data dir it serves. It listens only once every
// gate has launched its server for the same store: the moment two gates that
// each looked for a free port have both found the same one. A gate that never
// comes (it failed) is waited for 5s.
const SERVER = `
const { createServer } = require('node:http')
const { mkdirSync, readdirSync, writeFileSync } = require('node:fs')
const { basename, join } = require('node:path')
const store = process.env.JSUITE_DATA_DIR
const launched = join(process.env.LAUNCHED, basename(store))
mkdirSync(launched, { recursive: true })
writeFileSync(join(launched, String(process.pid)), '')
const server = createServer((req, res) => res.end(store))
server.on('error', () => server.listen(0, '127.0.0.1'))
const giveUp = Date.now() + 5000
const wait = setInterval(() => {
  if (readdirSync(launched).length < Number(process.env.GATES) && Date.now() < giveUp) return
  clearInterval(wait)
  server.listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1')
}, 20)
`

describe('the dev server of the bundle-media e2e', () => {
  let dir: string
  const running = new Set<ChildProcess>()
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'e2e-dev-server-')))
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'server.cjs'), SERVER)
  })
  afterEach(async () => {
    // Only a test that timed out leaves a gate behind; its exit trap stops its server.
    await Promise.all([...running].map((child) => new Promise((resolve) => child.on('close', resolve).kill())))
    rmSync(dir, { recursive: true, force: true })
  })

  function writePnpm(body: string) {
    writeFileSync(join(dir, 'bin', 'pnpm'), `#!/bin/sh\n${body}\n`)
    chmodSync(join(dir, 'bin', 'pnpm'), 0o755)
  }

  function gate(name: string, script: string, gates: number) {
    const tmp = join(dir, name)
    mkdirSync(tmp)
    const child = spawn('bash', ['-c', `set -euo pipefail\nsource "${LIB}"\ntrap stop_server EXIT\n${script}`], {
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, ROOT: dir, TMP: tmp, LAUNCHED: join(dir, 'launched'), GATES: String(gates) },
    })
    running.add(child)
    child.on('close', () => running.delete(child))
    let out = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (out += chunk))
    return new Promise<{ status: number | null, out: string }>((resolve) => child.on('close', (status) => resolve({ status, out })))
  }

  it('is the script\'s own at every start, with another gate starting its servers at the same moments', async () => {
    writePnpm(`node "${dir}/server.cjs" "$@"\nexit $?`)
    const script = ['a', 'b'].map((store) => `start_server "$TMP/${store}"\ncurl -sf "$BASE/api/projects"; echo\nstop_server`).join('\n')
    const [one, two] = await Promise.all([gate('one', script, 2), gate('two', script, 2)])
    expect(one).toEqual({ status: 0, out: `${dir}/one/a\n${dir}/one/b\n` })
    expect(two).toEqual({ status: 0, out: `${dir}/two/a\n${dir}/two/b\n` })
  })

  it('fails at once, with the server\'s log, when the server dies', async () => {
    writePnpm('echo "no such module"\nexit 1')
    const { status, out } = await gate('one', 'start_server "$TMP/a"', 1)
    expect(status).toBe(1)
    expect(out).toContain('FAIL: server did not come up\nno such module')
  })

  it('stays off the live herdr sessions and the notifications, whatever it is started from', async () => {
    writePnpm('echo "bridge=$JTICKET_HERDR_BRIDGE notify=$JTICKET_NOTIFY"\nexit 1')
    const { out } = await gate('one', 'export JTICKET_HERDR_BRIDGE=on JTICKET_NOTIFY=on\nstart_server "$TMP/a"', 1)
    expect(out).toContain('\nbridge=off notify=off')
  })
})

describe('a server of the two-instance harness', () => {
  it('is cut off the same way, on its own store, with what the test passes on top', () => {
    const env = instanceEnv({ port: 4567, dataDir: '/tmp/store', env: { JTICKET_NOTIFY: 'on', EXTRA: '1' } })
    expect(env).toMatchObject({ PORT: '4567', JSUITE_DATA_DIR: '/tmp/store', JTICKET_HERDR_BRIDGE: 'off', JTICKET_NOTIFY: 'on', EXTRA: '1', PATH: process.env.PATH })
    expect(instanceEnv({ port: 1, dataDir: '/x' })).toMatchObject({ JTICKET_NOTIFY: 'off' })
    expect('NODE_PATH' in instanceEnv({ port: 1, dataDir: '/x' })).toBe(false)
  })
})
