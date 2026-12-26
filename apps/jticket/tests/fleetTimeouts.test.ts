// How long the server gives a fleet record's commands. The two limits are part
// of the contract (app/utils/fleet.ts, app/utils/fleetLocks.ts), where the
// stub test takes them from too (tests/stub/stubTest.ts), so a made app's
// commands are given exactly as long there as on the Fleet page. This holds
// the server to those two values by what it hands the command's process,
// whatever the limit is and however the server spells it.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { FLEET_STATE_TIMEOUT_MS } from '../app/utils/fleet'
import { FLEET_LOCKS_TIMEOUT_MS } from '../app/utils/fleetLocks'
import { readContractState } from '../server/utils/fleet'
import { runLocksCommand } from '../server/utils/fleetLocks'

/** Every command the server started, with the time it was given. */
const started = vi.hoisted(() => [] as { argv: string[]; timeout: unknown }[])

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>()
  const execFile = (cmd: string, args: string[], options: { timeout?: number }, done: (...result: unknown[]) => void) => {
    started.push({ argv: [cmd, ...args], timeout: options.timeout })
    return (actual.execFile as (...call: unknown[]) => unknown)(cmd, args, options, done)
  }
  return { ...actual, execFile }
})

describe("the time a fleet record's commands are given", () => {
  const repo = () => mkdtempSync(join(tmpdir(), 'fleet-timeouts-'))

  it("gives `state` the contract's FLEET_STATE_TIMEOUT_MS", async () => {
    const dir = repo()
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ environments: [{ id: 'main' }] }))
    const read = await readContractState(dir, { state: ['cat', 'state.json'], run: [], locks: [], notes: '', sources: [], verified: false, author: '', updatedAt: '' })
    expect(read).toMatchObject({ ok: true, environments: [{ id: 'main' }] })
    expect(started.at(-1)).toEqual({ argv: ['cat', 'state.json'], timeout: FLEET_STATE_TIMEOUT_MS })
  })

  it("gives `locks` the contract's FLEET_LOCKS_TIMEOUT_MS", async () => {
    const dir = repo()
    writeFileSync(join(dir, 'locks.json'), JSON.stringify({ locks: [{ id: 'machine' }] }))
    expect(await runLocksCommand(dir, ['cat', 'locks.json'])).toMatchObject({ ok: true, locks: [{ id: 'machine' }] })
    expect(started.at(-1)).toEqual({ argv: ['cat', 'locks.json'], timeout: FLEET_LOCKS_TIMEOUT_MS })
  })
})
