// Waiting has one home: `setTimeout` from `node:timers/promises`, imported as
// `sleep`, as host-lock.ts, slot.ts and main-stack.ts do. slot.ts and
// main-stack.ts once each wrote their own
// `new Promise(resolve => setTimeout(resolve, ms))`, and two copies drift (one
// gains an unref or a test seam) under wait loops — `devStart`, `upMainStack`
// — that should behave alike. So no command or module under `bin/` builds a
// promise that a timer resolves.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const libDir = fileURLToPath(new URL('..', import.meta.url))
const binDir = path.dirname(libDir)

/**
 * A promise whose executor hands its `resolve` to `setTimeout`, directly or
 * through an arrow that calls it, within a few lines: a hand-rolled sleep,
 * however it is dressed.
 */
const HAND_ROLLED_SLEEP = /new Promise\s*(?:<[^>]*>)?\(\s*(?:async\s*)?\(?\s*(\w+)[^)=]*\)?\s*=>[\s\S]{0,300}?setTimeout\(\s*(?:\1\b|\(\)\s*=>\s*\{?\s*\1\(\))/

/** Each hand-rolled sleep in the sources given, as `file:line`. */
function handRolledSleeps(sources: Record<string, string>): string[] {
  return Object.entries(sources).flatMap(([file, source]) => {
    const m = HAND_ROLLED_SLEEP.exec(source)
    return m ? [`${file}:${source.slice(0, m.index).split('\n').length}`] : []
  })
}

/** Every `.ts` file directly in `dir`, by its path from `bin/`, with its text. */
function tsFilesIn(dir: string): Record<string, string> {
  return Object.fromEntries(
    fs.readdirSync(dir)
      .filter(f => f.endsWith('.ts'))
      .map(f => [path.relative(binDir, path.join(dir, f)), fs.readFileSync(path.join(dir, f), 'utf8')]),
  )
}

describe('handRolledSleeps', () => {
  it('finds the copy slot.ts and main-stack.ts each had', () => {
    expect(handRolledSleeps({
      'slot.ts': 'import fs from \'node:fs\'\n\nfunction sleep(ms: number): Promise<void> {\n  return new Promise(resolve => setTimeout(resolve, ms))\n}\n',
    })).toEqual(['slot.ts:4'])
  })

  it('finds a copy that has drifted: an arrow const, a typed promise, an unref, a wrapped resolve', () => {
    expect(handRolledSleeps({
      'a.ts': 'const wait = (ms: number) => new Promise<void>((res) => {\n  const timer = setTimeout(res, ms)\n  timer.unref()\n})\n',
      'b.ts': 'export async function pause(ms: number) {\n  await new Promise(done => setTimeout(() => done(), ms))\n}\n',
    })).toEqual(['a.ts:1', 'b.ts:2'])
  })

  it('leaves alone the import of the one home, and a promise whose timer only rejects', () => {
    expect(handRolledSleeps({
      'host-lock.ts': 'import { setTimeout as sleep } from \'node:timers/promises\'\nawait sleep(500)\n',
      'probe.ts': 'return new Promise((resolve, reject) => {\n  socket.once(\'connect\', () => resolve(true))\n  setTimeout(() => reject(new Error(\'timed out\')), 2000)\n})\n',
    })).toEqual([])
  })
})

describe('bin/', () => {
  it('builds no sleep of its own in any command or module', () => {
    const sources = { ...tsFilesIn(binDir), ...tsFilesIn(libDir) }
    expect(Object.keys(sources)).toEqual(expect.arrayContaining(['slot.ts', 'lib/main-stack.ts']))
    expect(handRolledSleeps(sources)).toEqual([])
  })
})
