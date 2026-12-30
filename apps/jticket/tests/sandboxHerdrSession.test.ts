import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// `./jsuite sandbox` started from a dispatched pane, whose shell has
// HERDR_SESSION=jticket (TICK-2164). The real launcher runs in a throwaway
// checkout, with a `pnpm` that prints the environment the app would get; the
// bridge then runs on that environment, over a throwaway herdr config dir.

const root = realpathSync(mkdtempSync(join(tmpdir(), 'jt-sandbox-herdr-')))
const checkout = join(root, 'checkout')
const herdrDir = join(root, 'herdr')
const pluginMap = join(herdrDir, 'plugins', 'config', 'jticket', 'sessions.json')
const socketOf = (session: string) => join(herdrDir, 'sessions', session, 'herdr.sock')
const LIVE = { url: 'http://localhost:43000', session: 'jticket' }

/** The environment the launcher hands the app, started with `HERDR_SESSION=<inherited>`. */
function sandboxEnv(inherited: string): Record<string, string> {
  const out = execFileSync('bash', [join(checkout, 'jsuite'), 'sandbox', '--port', '43987'], {
    cwd: checkout,
    encoding: 'utf8',
    env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: root, HERDR_SESSION: inherited },
  })
  return JSON.parse(out.trim().split('\n').pop()!)
}

beforeAll(() => {
  mkdirSync(join(checkout, 'node_modules'), { recursive: true })
  mkdirSync(join(checkout, 'apps', 'jticket'), { recursive: true })
  mkdirSync(join(checkout, '.data', 'jticket'), { recursive: true })
  copyFileSync(resolve(__dirname, '../../../jsuite'), join(checkout, 'jsuite'))
  execFileSync('git', ['init', '-q'], { cwd: checkout })
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin', 'pnpm'), `#!${process.execPath}\nconsole.log(JSON.stringify(process.env))\n`)
  chmodSync(join(root, 'bin', 'pnpm'), 0o755)
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('a sandbox started from a dispatched pane', () => {
  it.each(['jticket', 'default', ''])('runs on jsuite-sandbox with HERDR_SESSION=%j in its shell', (inherited) => {
    expect(sandboxEnv(inherited)).toMatchObject({ HERDR_SESSION: 'jsuite-sandbox', JTICKET_SANDBOX: '1' })
  })

  it("leaves the live session's entry in the plugin's sessions.json alone, running and stopped", async () => {
    const env = sandboxEnv('jticket')
    for (const k of ['HERDR_SESSION', 'JTICKET_SANDBOX', 'JTICKET_ENGINES', 'JTICKET_URL', 'JTICKET_SANDBOX_REPOS', 'JSUITE_DATA_DIR']) vi.stubEnv(k, env[k])
    vi.stubEnv('HERDR_CONFIG_DIR', herdrDir)
    vi.stubEnv('HERDR_BIN', join(root, 'no-herdr')) // its config dir falls back to HERDR_CONFIG_DIR's
    mkdirSync(join(pluginMap, '..'), { recursive: true })
    writeFileSync(pluginMap, JSON.stringify({ [socketOf('jticket')]: LIVE }))
    const read = () => JSON.parse(readFileSync(pluginMap, 'utf8'))

    vi.resetModules()
    const bridge = await import('../server/utils/herdrBridge')
    expect(bridge.watchedSessions()).toEqual(['jsuite-sandbox'])
    const stop = bridge.startHerdrBridge(() => () => {})
    await bridge.writePluginSessions()
    // What a kill leaves behind too: a killed sandbox takes nothing back.
    expect(read()).toEqual({
      [socketOf('jticket')]: LIVE,
      [socketOf('jsuite-sandbox')]: { url: 'http://localhost:43987', session: 'jsuite-sandbox' },
    })
    stop()
    expect(read()).toEqual({ [socketOf('jticket')]: LIVE })
  })
})
