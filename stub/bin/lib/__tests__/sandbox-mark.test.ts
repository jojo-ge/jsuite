import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { foreignDirLines, foreignDirs, isSandboxDir } from '../sandbox-mark.js'
import { listSandboxDirs } from '../slot-status.js'
import { sandboxEnvText } from '../wt.js'

const app = { name: 'brain', portBase: 21000 }
const scratch: string[] = []

/** A main checkout with nothing in it but the directories named, each under its `.worktrees/`. */
function checkoutWith(dirs: string[]): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-mark-')))
  scratch.push(root)
  for (const dir of dirs)
    fs.mkdirSync(path.join(root, '.worktrees', dir), { recursive: true })
  return root
}

/** Writes `dir` the `.env` `wt-create` writes a sandbox. */
function markedByWtCreate(dir: string): void {
  fs.writeFileSync(path.join(dir, '.env'), sandboxEnvText('SOME_KEY=kept\n', app, 0))
}

afterEach(() => {
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

describe('isSandboxDir', () => {
  it('is a directory whose .env wt-create wrote, and no other', () => {
    const root = checkoutWith(['made', 'by-hand', 'own-env', 'env-is-a-dir/.env'])
    const wt = (name: string) => path.join(root, '.worktrees', name)
    markedByWtCreate(wt('made'))
    fs.writeFileSync(path.join(wt('own-env'), '.env'), 'DATABASE_URL=postgresql://localhost/mine\n')
    expect(isSandboxDir(wt('made'))).toBe(true)
    for (const name of ['by-hand', 'own-env', 'env-is-a-dir', 'not-there'])
      expect(isSandboxDir(wt(name)), name).toBe(false)
  })
})

describe('the directories under .worktrees/', () => {
  it('lists as sandboxes only the ones wt-create made, and names every other as foreign, but a slot\'s and the tooling\'s own', () => {
    const root = checkoutWith(['made', 'by-hand', 'UPPER-12', 'slot-1', 'slot-9', '.slots/slot-1', '.host/made'])
    markedByWtCreate(path.join(root, '.worktrees', 'made'))
    markedByWtCreate(path.join(root, '.worktrees', '.host', 'made'))
    fs.writeFileSync(path.join(root, '.worktrees', 'a-file'), '')
    expect(listSandboxDirs(root)).toEqual(['made'])
    // slot-9 is no slot's checkout (the slots are 1 to 4), so nothing here owns it.
    expect(foreignDirs(root)).toEqual(['UPPER-12', 'by-hand', 'slot-9'])
    expect(foreignDirLines(root)).toEqual(['UPPER-12', 'by-hand', 'slot-9'].map(name => expect.stringMatching(new RegExp(`^\\.worktrees/${name} is not a sandbox: wt-create did not make it .* It is left alone\\.$`))))
  })

  it('reads a slot\'s own .worktrees/ the same way, where no name is a slot\'s', () => {
    const root = checkoutWith(['slot-2/.worktrees/made', 'slot-2/.worktrees/by-hand', 'slot-2/.worktrees/slot-1'])
    const slot = path.join(root, '.worktrees', 'slot-2')
    markedByWtCreate(path.join(slot, '.worktrees', 'made'))
    expect(listSandboxDirs(slot)).toEqual(['made'])
    expect(foreignDirs(slot)).toEqual(['by-hand', 'slot-1'])
    // The slot itself is the main checkout's, and nothing foreign there.
    expect(foreignDirs(root)).toEqual([])
  })

  it('has none where there is no .worktrees/', () => {
    const root = checkoutWith([])
    expect(listSandboxDirs(root)).toEqual([])
    expect(foreignDirs(root)).toEqual([])
  })
})
