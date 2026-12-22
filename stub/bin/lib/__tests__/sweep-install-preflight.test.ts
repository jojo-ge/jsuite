import type { StackContext } from '../docker.js'
import type { DockerRun } from '../stack.js'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installVerdictMessage } from '../install-freshness.js'
import { runPreflightedSweep } from '../sweep-preflight.js'
import { SUITES } from '../verification-sweep.js'

/**
 * A merge that moves `pnpm-lock.yaml` leaves the container on the old install,
 * and a sweep on it would run every suite on the old dependencies: false reds
 * against a correct bump. The sweep probes the install once and stops with
 * the named sync before it queues for the lock or runs a suite.
 *
 * The sweep hands its lock and its suite loop to `runPreflightedSweep`, and
 * the spec drives that order over a stubbed docker, not the sweep's source.
 */

const main: StackContext = {
  app: { name: 'brain', portBase: 21000 },
  environment: 0,
  sandbox: null,
  projectName: 'brain',
  projectDir: '/code/brain',
  compose: ['compose', '-p', 'brain', '-f', '/code/brain/docker-compose.yml', '--project-directory', '/code/brain'],
  env: {},
  testDatabaseUrl: 'postgresql://brain_test:brain_test@localhost:21002/brain_test',
}

const MATCH = '{"lockfile":"a","installed":"a"}'
const STALE = '{"lockfile":"new","installed":"old"}'
const plain = (s: string) => s.replace(/\x1B\[[0-9;]*m/g, '').trim()

let events: string[]
let printed: string[]
let exits: number[]

beforeEach(() => {
  events = []
  printed = []
  exits = []
  vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
    printed.push(plain(String(msg)))
  })
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exits.push(code ?? 0)
    throw new Error('process.exit')
  }) as typeof process.exit)
})
afterEach(() => vi.restoreAllMocks())

/** A docker stub that records each call: `ps` answers with the running services, `exec` with the probe. */
function docker(services: string, probe: string, psStatus = 0): DockerRun {
  return (args) => {
    if (args.includes('ps')) {
      events.push('ps')
      return { status: psStatus, stdout: services, stderr: '' }
    }
    events.push('probe')
    return { status: 0, stdout: probe, stderr: '' }
  }
}

function sweep(ctx: StackContext, run: DockerRun, suites = SUITES) {
  return runPreflightedSweep(ctx, suites, {
    run,
    acquireLock: async () => { events.push('lock') },
    runSuites: async () => { events.push('suites'); return 'results' },
  })
}

describe('verification-sweep probes the container install before any suite', () => {
  it('exits 2 on a stale install, before the lock and before any suite, with the line that says how to fix it', async () => {
    await expect(sweep(main, docker('db-test\napp\n', STALE))).rejects.toThrow('process.exit')
    expect(exits).toEqual([2])
    expect(events).toEqual(['ps', 'probe'])
    const message = installVerdictMessage('mismatch', main)!
    expect(printed[0]).toContain(message)
    expect(message).toContain('Run `docker compose -p brain exec app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`, then `docker compose -p brain restart app`')
    expect(printed.at(-1)).toBe('No suite ran.')
  })

  it('exits 2 when the probe cannot read the install', async () => {
    await expect(sweep(main, docker('app\n', 'not json'))).rejects.toThrow('process.exit')
    expect(exits).toEqual([2])
    expect(events).toEqual(['ps', 'probe'])
    expect(printed.at(-1)).toBe('No suite ran.')
  })

  it('checks the container, probes the install, takes the lock, then runs the suites', async () => {
    await expect(sweep(main, docker('app\n', MATCH))).resolves.toBe('results')
    expect(exits).toEqual([])
    expect(events).toEqual(['ps', 'probe', 'lock', 'suites'])
  })

  it('asks docker about the stack it was given', async () => {
    const calls: string[][] = []
    const run: DockerRun = (args, cwd) => {
      calls.push([cwd, ...args])
      return { status: 0, stdout: args.includes('ps') ? 'app\n' : MATCH, stderr: '' }
    }
    await sweep(main, run)
    expect(calls.map(c => c[0])).toEqual([main.projectDir, main.projectDir])
    expect(calls[0]).toEqual(expect.arrayContaining(['-p', 'brain', 'ps', '--status', 'running', '--services']))
    expect(calls[1]).toEqual(expect.arrayContaining(['-p', 'brain', 'exec', '-T', 'app']))
  })
})

describe('the app-container check', () => {
  it('exits 2 without a probe or the lock when app is not running, naming the command that starts it', async () => {
    await expect(sweep(main, docker('db-test\n', MATCH))).rejects.toThrow('process.exit')
    expect(exits).toEqual([2])
    expect(events).toEqual(['ps'])
    expect(printed[0]).toContain('The main stack\'s app container is not running')
    expect(printed.at(-1)).toBe('Start it with `./brain up`.')
  })

  it('exits 2 when docker ps itself fails', async () => {
    await expect(sweep(main, docker('app\n', MATCH, 1))).rejects.toThrow('process.exit')
    expect(exits).toEqual([2])
    expect(events).toEqual(['ps'])
  })

  it('checks nothing for an e2e-only sweep, which runs on the host', async () => {
    const e2e = SUITES.filter(s => s.name === 'e2e')
    expect(e2e).toHaveLength(1)
    await expect(sweep(main, docker('', STALE), e2e)).resolves.toBe('results')
    expect(events).toEqual(['lock', 'suites'])
  })
})
