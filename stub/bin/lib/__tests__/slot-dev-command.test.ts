// `slot dev-*`, `up`, `down`, `path` and `list`: a slot as it runs
// (slot-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines, listening } from './command-fixtures.js'
import { bin, cleanUp, created, devPid, pids, repoWith, slot } from './slot-command-fixtures.js'

afterEach(cleanUp)

describe('the dev server and the stack', () => {
  it('stops, starts and restarts the dev server on the host', async () => {
    const repo = await repoWith()
    await created(repo, ['1', '--no-seed'])
    const port = repo.base + 10
    const first = devPid(repo, 1)!

    expect((await slot(repo, ['dev-stop', '1'])).status).toBe(0)
    expect(await listening(port)).toBe(false)
    expect(devPid(repo, 1)).toBeNull()

    expect((await slot(repo, ['dev-start', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(await listening(port)).toBe(true)

    const before = devPid(repo, 1)
    expect((await slot(repo, ['dev-restart', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(devPid(repo, 1)).not.toBe(before)
    expect(devPid(repo, 1)).not.toBe(first)
    expect(await listening(port)).toBe(true)
  }, 40_000)

  it('stops the dev server and then the stack with down, and starts both with up', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    const compose = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir}`
    fs.rmSync(repo.docker)

    expect((await slot(repo, ['down', '1'])).status).toBe(0)
    expect(await listening(repo.base + 10)).toBe(false)
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual([`${compose} stop`])

    fs.rmSync(repo.docker)
    expect((await slot(repo, ['up', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(await listening(repo.base + 10)).toBe(true)
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual(['info --format {{.OperatingSystem}}', `${compose} up -d --wait`])
  }, 40_000)

  it('runs from inside the slot on the main checkout\'s slots', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    expect((await slot(repo, ['path', '1'], { cwd: dir })).stdout.trim()).toBe(dir)
    expect((await slot(repo, ['path', '0'], { cwd: dir })).stdout.trim()).toBe(repo.dir)
  }, 30_000)

  it('keeps nuke, run inside a slot, from the main stack, in one line', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    fs.rmSync(repo.docker)
    const result = await bin(repo, 'nuke', ['--yes'], dir)
    expect(result.status).toBe(2)
    expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^nuke: this checkout is slot 1, .*slot destroy 1/)])
    expect(lines(repo.docker)).toEqual([])
  }, 30_000)
})

describe('slot list', () => {
  it('prints every environment through the one reader, as JSON with --json', async () => {
    const repo = await repoWith({ psLines: ['brain-slot-1\tdb\trunning\tUp 2 minutes', 'brain-slot-1\tapp\trunning\tUp 2 minutes', 'other-slot-1\tdb\trunning\tUp'] })
    const dir = await created(repo, ['1', 'feature', '--no-seed'])
    const result = await slot(repo, ['list', '--json'])
    expect(result.status, result.stderr).toBe(0)
    const environments = JSON.parse(result.stdout)
    expect(environments.map((e: { n: number, exists: boolean }) => [e.n, e.exists])).toEqual([[0, true], [1, true], [2, false], [3, false], [4, false]])
    const one = environments[1]
    expect(one).toMatchObject({ name: 'slot 1', dir, project: 'brain-slot-1', url: 'https://wt1.brain.local', ports: { app: repo.base + 10, db: repo.base + 11, dbTest: repo.base + 12 } })
    expect(one.git.branch).toBe('feature')
    expect(one.services.map((s: { service: string }) => s.service)).toEqual(['app', 'db'])
    expect(one.dev).toMatchObject({ running: true, ready: true, pid: devPid(repo, 1) })
    expect(environments[2]).toMatchObject({ dir: path.join(repo.dir, '.worktrees', 'slot-2'), git: null, services: [] })

    const table = await slot(repo, ['list'])
    expect(table.stdout).toMatch(/slot 1 +feature +2 container\(s\) up +dev ready +https:\/\/wt1\.brain\.local/)
    expect(table.stdout).toMatch(/slot 2 +free/)
  }, 30_000)
})
