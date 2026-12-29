// `wt-create` (wt-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseEnv } from '../env-text.js'
import { git, lines } from './command-fixtures.js'
import { cleanUp, cmd, composeOf, created, repoWith } from './wt-command-fixtures.js'

afterEach(cleanUp)

describe('wt-create', () => {
  it('makes a worktree with a sleeping app container and its own test database under <app>-wt-<slug>', async () => {
    const repo = await repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'on feature')
    git(repo.dir, 'switch', '-q', 'main')
    await created(repo, ['feat/Note-7_an-Export', '--from', 'feature'])
    const dir = path.join(repo.dir, '.worktrees', 'feat-note-7-an-export')

    expect(git(dir, 'branch', '--show-current')).toBe('feat/Note-7_an-Export')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
    const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
    expect(env.DATABASE_URL_TEST).toBe('postgresql://brain_test:t-secret@db-test:5432/brain_test')
    expect(env.SOME_KEY).toBe('kept')

    const compose = composeOf(dir, 'brain-wt-feat-note-7-an-export')
    expect(lines(repo.docker)).toEqual([
      'info --format {{.OperatingSystem}}',
      'ps -aq --filter label=com.docker.compose.project=brain-wt-feat-note-7-an-export',
      `${compose} up -d --wait`,
      `${compose} exec -T app pnpm nuxt prepare`,
    ])
    // No host install: the sandbox's node_modules is its container's.
    expect(lines(repo.pnpm)).toEqual([])
  }, 30_000)

  it('starts a new branch from the local default branch when there is no --from and no origin', async () => {
    const repo = await repoWith()
    git(repo.dir, 'switch', '-q', '-c', 'elsewhere')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'not on main')
    await created(repo, ['tick-8'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-8')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'main'))
    expect(lines(repo.docker).some(l => l.startsWith('fetch'))).toBe(false)
  }, 30_000)

  it('starts from origin\'s default branch, fetched, when there is an origin', async () => {
    const repo = await repoWith()
    const origin = path.join(repo.dir, '.fakes', 'origin.git')
    git(repo.dir, 'init', '-q', '--bare', origin)
    git(repo.dir, 'remote', 'add', 'origin', origin)
    git(repo.dir, 'push', '-q', 'origin', 'main')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'local only')
    await created(repo, ['tick-9'])
    expect(git(path.join(repo.dir, '.worktrees', 'tick-9'), 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'origin/main'))
    expect(git(repo.dir, 'rev-parse', 'origin/main')).not.toBe(git(repo.dir, 'rev-parse', 'main'))
  }, 30_000)

  it('makes a sandbox inside a slot, from the slot\'s HEAD, among the slot\'s own', async () => {
    const repo = await repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'the slot\'s branch')
    git(repo.dir, 'switch', '-q', 'main')
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    fs.writeFileSync(path.join(slot, '.env'), 'POSTGRES_TEST_PASSWORD=slot-secret\n')
    await created(repo, ['tick-10'], slot)
    const dir = path.join(slot, '.worktrees', 'tick-10')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
    expect(parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8')).DATABASE_URL_TEST).toBe('postgresql://brain_test:slot-secret@db-test:5432/brain_test')
    expect(lines(repo.docker)).toContain(`${composeOf(dir, 'brain-wt-tick-10')} up -d --wait`)
    // Switched to a new branch with no --from, it starts from the slot's HEAD
    // again, not from where the sandbox stood.
    expect((await cmd(repo, 'wt-switch', ['--detach', 'main'], { cwd: dir })).status).toBe(0)
    expect((await cmd(repo, 'wt-switch', ['tick-10b'], { cwd: dir })).status).toBe(0)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
  }, 30_000)

  it('refuses inside a sandbox, one that exists here or in another home, and a name that reads as a slot', async () => {
    const repo = await repoWith()
    await created(repo, ['tick-11'])
    const inside = path.join(repo.dir, '.worktrees', 'tick-11')
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    git(repo.dir, 'worktree', 'add', '-q', path.join(repo.dir, '.worktrees', 'by-hand'), '-b', 'by-hand')
    for (const [args, cwd, why] of [
      [['tick-12'], inside, /from the checkout that cut this sandbox/],
      [['tick-11'], repo.dir, /sandbox tick-11 already exists.*destroy-sandbox 0 tick-11/],
      [['tick-11'], slot, /sandbox tick-11 already exists in the main checkout, and the two would share brain-wt-tick-11.*destroy-sandbox 0 tick-11/],
      [['slot-2'], repo.dir, /reads as a slot's directory/],
      // A directory there that wt-create did not make is no sandbox to start over.
      [['by-hand'], repo.dir, /\.worktrees\/by-hand is already there, and wt-create did not make it/],
    ] as const) {
      const result = await cmd(repo, 'wt-create', [...args], { cwd })
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(new RegExp(`^wt-create: .*${why.source}`))])
    }
  }, 40_000)

  it('checks out a branch that exists as it is, --from or not: the guide always passes one', async () => {
    const repo = await repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'work already on the branch')
    git(repo.dir, 'switch', '-q', 'main')
    expect(await created(repo, ['feature', '--from', 'main'])).toMatch(/Branch feature exists, so it is checked out as it is; --from main is not used/)
    const dir = path.join(repo.dir, '.worktrees', 'feature')
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
  }, 30_000)
})
