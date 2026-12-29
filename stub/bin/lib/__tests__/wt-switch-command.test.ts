// What runs inside a sandbox: `wt-switch`, `wt-sync` and the test runners
// (wt-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines } from './command-fixtures.js'
import { cleanUp, cmd, composeOf, created, repoWith } from './wt-command-fixtures.js'

afterEach(cleanUp)

describe('a pooled sandbox', () => {
  it('is made detached under a name, and switched from branch to branch', async () => {
    const repo = await repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    fs.appendFileSync(path.join(repo.dir, 'pnpm-lock.yaml'), '\n# moved\n')
    git(repo.dir, 'commit', '-q', '-am', 'the lockfile moves')
    git(repo.dir, 'switch', '-q', 'main')
    await created(repo, ['pool-1', '--detach'])
    const dir = path.join(repo.dir, '.worktrees', 'pool-1')
    const compose = composeOf(dir, 'brain-wt-pool-1')
    expect(git(dir, 'branch', '--show-current')).toBe('')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'main'))

    fs.rmSync(repo.docker)
    const toFeature = await cmd(repo, 'wt-switch', ['feature'], { cwd: dir })
    expect(toFeature.status, toFeature.stderr).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    // The lockfile moved: the container's install follows it, unattended.
    expect(lines(repo.docker).filter(l => l.startsWith('compose'))).toEqual([
      `${compose} exec -T app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`,
      `${compose} exec -T app pnpm nuxt prepare`,
    ])

    fs.rmSync(repo.docker)
    const toNew = await cmd(repo, 'wt-switch', ['tick-13', '--from', 'main'], { cwd: dir })
    expect(toNew.status, toNew.stderr).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('tick-13')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'main'))
    expect(lines(repo.docker).filter(l => l.startsWith('compose'))).toContain(`${compose} exec -T app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`)

    expect((await cmd(repo, 'wt-switch', ['--detach', 'main'], { cwd: dir })).status).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('')
  }, 40_000)

  it('refuses to switch with uncommitted work, or outside a sandbox', async () => {
    const repo = await repoWith()
    await created(repo, ['pool-2', '--detach'])
    const dir = path.join(repo.dir, '.worktrees', 'pool-2')
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    const dirty = await cmd(repo, 'wt-switch', ['feature'], { cwd: dir })
    expect(dirty.status).toBe(1)
    expect(dirty.stderr.trim()).toMatch(/^wt-switch: the sandbox has 1 uncommitted change/)
    expect(git(dir, 'branch', '--show-current')).toBe('')
    const outside = await cmd(repo, 'wt-switch', ['feature'])
    expect(outside.status).toBe(2)
    expect(outside.stderr.trim()).toMatch(/^wt-switch: run it inside the sandbox/)
  }, 30_000)
})

describe('wt-sync', () => {
  it('runs with no terminal attached: no TTY asked of compose, and pnpm\'s purge question answered', async () => {
    const repo = await repoWith()
    await created(repo, ['tick-14'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-14')
    fs.rmSync(repo.docker)
    const result = await cmd(repo, 'wt-sync', [], { cwd: dir })
    expect(result.status, result.stderr).toBe(0)
    const compose = composeOf(dir, 'brain-wt-tick-14')
    expect(lines(repo.docker)).toEqual([
      `${compose} exec -T app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`,
      `${compose} exec -T app pnpm nuxt prepare`,
    ])
  }, 30_000)

  it('refuses outside a sandbox, naming a slot\'s own sync', async () => {
    const repo = await repoWith()
    const main = await cmd(repo, 'wt-sync', [])
    expect(main.status).toBe(2)
    expect(main.stderr.trim()).toMatch(/^wt-sync: this checkout is the main stack/)
    const slot = path.join(repo.dir, '.worktrees', 'slot-2')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    const inSlot = await cmd(repo, 'wt-sync', [], { cwd: slot })
    expect(inSlot.stderr.trim()).toMatch(/slot sync 2/)
  }, 30_000)
})

describe('the test runners in a sandbox', () => {
  const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  // Each runner, run from inside the sandbox with a spec filter, probes and
  // runs in the sandbox's own app container (`<app>-wt-<slug>`, on its own
  // compose file and directory), never the main stack's or a slot's, and
  // passes the filter on as given.
  it('runs a filtered unit, frontend and backend spec in the sandbox\'s own app container, the filter passed on', async () => {
    const repo = await repoWith()
    await created(repo, ['tick-40'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-40')
    const compose = composeOf(dir, 'brain-wt-tick-40')
    for (const [script, suite, spec] of [
      ['test-unit', '--config vitest.unit.config.ts', 'test/unit/app-file.test.ts'],
      ['test-fe', '--project nuxt', 'test/nuxt/notes-page.test.ts'],
      ['test-be', '--project server', 'test/server/routes/notes.test.ts'],
    ] as const) {
      fs.rmSync(repo.docker, { force: true })
      const result = await cmd(repo, script, [spec], { cwd: dir })
      expect(result.status, `${script}: ${result.stderr}`).toBe(0)
      const calls = lines(repo.docker)
      expect(calls.filter(l => l.startsWith('compose ')).every(l => l.startsWith(`${compose} `)), `${script}:\n${calls.join('\n')}`).toBe(true)
      expect(calls, script).toContainEqual(expect.stringMatching(new RegExp(`^${escapeRegExp(compose)} exec -T app node -e .*lockfile`)))
      // Between `exec` and `app` only `-T` and `-e NAME=value` may stand (a runner's
      // env and suite tag): a `-w` workdir or another service fails the match.
      expect(calls.filter(l => l.includes(' vitest run ')), script).toEqual([
        expect.stringMatching(new RegExp(`^${escapeRegExp(compose)} exec( -T)?( -e \\S+)* app pnpm exec vitest run ${escapeRegExp(suite)} ${escapeRegExp(spec)}$`)),
      ])
    }
  }, 60_000)
})
