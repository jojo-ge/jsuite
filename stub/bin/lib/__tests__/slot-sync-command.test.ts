// `slot sync`, `migrate`, `seed` and `switch` (slot-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines } from './command-fixtures.js'
import { INSTALL, cleanUp, created, devPid, pids, repoWith, slot } from './slot-command-fixtures.js'

afterEach(cleanUp)

describe('sync, migrate, seed and switch', () => {
  it('syncs both installs, the dev server stopped and started round it', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    const compose = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir}`
    fs.rmSync(repo.docker)
    fs.rmSync(repo.pnpm)
    expect((await slot(repo, ['sync', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(lines(repo.pnpm)).toEqual([`${INSTALL} (in ${dir})`, `dev --port ${repo.base + 10} (in ${dir})`])
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual(['info --format {{.OperatingSystem}}', `${compose} up -d --build --force-recreate --renew-anon-volumes --wait app`])
  }, 40_000)

  it('migrates, and seeds by dropping, migrating and seeding', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    const exec = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir} exec app pnpm exec tsx server/database/`
    fs.rmSync(repo.docker)
    expect((await slot(repo, ['migrate', '1'])).status).toBe(0)
    expect((await slot(repo, ['seed', '1'])).status).toBe(0)
    expect(lines(repo.docker).filter(l => l.startsWith(exec)).map(l => l.slice(exec.length))).toEqual(['migrate-cli.ts', 'drop-all.ts', 'migrate-cli.ts', 'seed.ts'])
  }, 40_000)

  it('switches the slot\'s branch and migrates, syncing only when the lockfile moved', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    fs.rmSync(repo.pnpm)
    expect((await slot(repo, ['switch', '1', 'feature'])).status).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    expect(lines(repo.pnpm)).toEqual([])
    expect(lines(repo.docker).at(-2)).toMatch(/exec app pnpm exec tsx server\/database\/migrate-cli\.ts$/)

    git(repo.dir, 'switch', '-q', '-c', 'moved')
    fs.appendFileSync(path.join(repo.dir, 'pnpm-lock.yaml'), '\n# moved\n')
    git(repo.dir, 'commit', '-q', '-am', 'lockfile moves')
    git(repo.dir, 'switch', '-q', 'main')
    expect((await slot(repo, ['switch', '1', 'moved'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(git(dir, 'branch', '--show-current')).toBe('moved')
    expect(lines(repo.pnpm)[0]).toBe(`${INSTALL} (in ${dir})`)
  }, 40_000)
})
