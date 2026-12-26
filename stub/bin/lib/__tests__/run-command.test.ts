// How a stack command ends: `runCommand` in stack-commands.ts, the one copy of
// the refusal line and the exit-code policy that `slot`, `up`, `nuke` and every
// `wt-*` command end through. Written once, a change to it (multi-line messages, a
// new code) reaches every command; the scan below keeps a command from
// growing a catch of its own again.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Refusal, runCommand } from '../stack-commands.js'

const binDir = fileURLToPath(new URL('../..', import.meta.url))

/** Runs `main` through `runCommand` with exit and stderr caught: the code it exits with, and what it printed. */
async function ended(name: string, main: () => number | void | Promise<number | void>): Promise<{ code: number | undefined, stderr: string[] }> {
  let code: number | undefined
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c
  }) as typeof process.exit)
  const stderr: string[] = []
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    stderr.push(args.join(' '))
  })
  await runCommand(name, main)
  return { code, stderr }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('runCommand', () => {
  it('exits 0 when the command returns nothing, and prints nothing', async () => {
    expect(await ended('wt-list', () => {})).toEqual({ code: 0, stderr: [] })
  })

  it('exits with the code the command returns', async () => {
    expect(await ended('wt-nuke', async () => 3)).toEqual({ code: 3, stderr: [] })
  })

  it('prints a refusal as one line, `<command>: <why>`, and exits with its code', async () => {
    const result = await ended('slot destroy', () => {
      throw new Refusal('slot 2 has 1 uncommitted change.\nmore detail', 2)
    })
    expect(result).toEqual({ code: 2, stderr: ['slot destroy: slot 2 has 1 uncommitted change.'] })
  })

  it('exits 1 on a refusal made with no code', async () => {
    const result = await ended('wt-merged', async () => {
      throw new Refusal('1 of 2 could not be removed.')
    })
    expect(result).toEqual({ code: 1, stderr: ['wt-merged: 1 of 2 could not be removed.'] })
  })

  it('prints any other failure\'s first line and exits 1, whatever code it carries', async () => {
    const result = await ended('wt-create', () => {
      throw Object.assign(new Error('app.json: no "name".\n  at readAppFile'), { code: 7 })
    })
    expect(result).toEqual({ code: 1, stderr: ['wt-create: app.json: no "name".'] })
  })
})

describe('the stack commands', () => {
  const commands = fs.readdirSync(binDir)
    .filter(f => f.endsWith('.ts'))
    .map(f => ({ file: f, source: fs.readFileSync(path.join(binDir, f), 'utf8') }))
    .filter(({ source }) => source.includes('/lib/stack-commands.js'))

  it('are found', () => {
    expect(commands.map(c => c.file)).toEqual(expect.arrayContaining(['nuke.ts', 'slot.ts', 'up.ts', 'wt-create.ts', 'wt-list.ts', 'wt-merged.ts', 'wt-nuke.ts', 'wt-switch.ts', 'wt-sync.ts']))
  })

  it('each end through runCommand, with no catch-and-exit of their own', () => {
    for (const { file, source } of commands) {
      expect(source, file).toMatch(/\brunCommand\(/)
      expect(source, file).not.toMatch(/instanceof Refusal\s*\?/)
      expect(source, file).not.toMatch(/\.message\.split\(/)
      expect(source, file).not.toMatch(/process\.exit\(/)
    }
  })
})
