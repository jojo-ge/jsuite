// `slot create` (slot-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseEnv } from '../env-text.js'
import { git, lines } from './command-fixtures.js'
import { INSTALL, cleanUp, created, page, repoWith, slot } from './slot-command-fixtures.js'

afterEach(cleanUp)

describe('slot create', () => {
  it('makes slot n a worktree with its own compose project on base + 10n, migrates, seeds and serves it', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', 'feature'])
    const { base } = repo

    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    expect(git(repo.dir, 'worktree', 'list')).toContain(dir)

    const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
    expect(env.APP_URL).toBe('https://wt1.brain.local')
    expect(env.DATABASE_URL).toBe(`postgresql://brain:main-secret@localhost:${base + 11}/brain`)
    expect(env.DATABASE_URL_TEST).toBe(`postgresql://brain_test:brain_test@localhost:${base + 12}/brain_test`)
    expect([env.POSTGRES_DB, env.POSTGRES_TEST_DB]).toEqual(['brain', 'brain_test'])
    expect(env.SOME_KEY).toBe('kept')

    const compose = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir}`
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual([
      'info --format {{.OperatingSystem}}',
      `${compose} up -d --wait`,
      `${compose} exec app pnpm nuxt prepare`,
      `${compose} exec app pnpm exec tsx server/database/migrate-cli.ts`,
      `${compose} exec app pnpm exec tsx server/database/seed.ts`,
    ])
    expect(lines(repo.docker)[2]).toBe(`  PORT_APP=${base + 10} PORT_DB=${base + 11} PORT_DB_TEST=${base + 12}`)
    expect(lines(repo.pnpm)).toEqual([`${INSTALL} (in ${dir})`, `dev --port ${base + 10} (in ${dir})`])

    // The dev server runs on the host, on the slot's app port, on the slot's own database.
    expect(await page(base + 10)).toBe(`postgresql://brain:main-secret@localhost:${base + 11}/brain https://wt1.brain.local`)
  }, 30_000)

  it('takes the first free slot when given no number, detached at HEAD with no branch', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['--no-seed'])
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'HEAD'))
    expect(git(dir, 'branch', '--show-current')).toBe('')
    expect(lines(repo.docker).some(l => l.includes('seed.ts'))).toBe(false)
  }, 30_000)

  it('says how to start over when the slot is there already, and refuses --from for a branch that exists', async () => {
    const repo = await repoWith()
    await created(repo, ['1', '--no-seed'])
    const again = await slot(repo, ['create', '1'])
    expect(again.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot create: slot 1 already exists, .*slot destroy 1/)])
    const from = await slot(repo, ['create', '2', 'feature', '--from', 'main'])
    expect(from.status).toBe(2)
    expect(from.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot create: branch feature exists already/)])
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'slot-2'))).toBe(false)
  }, 30_000)

  it('refuses a slot that exists, or a number that is no slot, in one line', async () => {
    const repo = await repoWith()
    await created(repo)
    for (const args of [['1'], ['5'], ['0'], ['1', 'a', 'b']]) {
      const result = await slot(repo, ['create', ...args])
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(/^slot create: /)])
    }
  }, 30_000)
})
