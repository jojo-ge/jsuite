import { describe, expect, it } from 'vitest'
import { parseEnv } from '../env-text.js'
import { baseBranchName, isSandboxEnvText, isSandboxProject, mergedCandidates, ownSandboxProjects, parseWorktreeList, SANDBOX_ENV_MARK, sandboxEnvText, sandboxSlugOf, slugify } from '../wt.js'

const app = { name: 'brain', portBase: 21000 }

describe('slugify', () => {
  it('turns a branch into a directory name and a project suffix', () => {
    expect(slugify('feat/Note-12-Export_the wt notes')).toBe('feat-note-12-export-the-wt-notes')
    expect(slugify('feature//x')).toBe('feature-x')
    expect(slugify(`a-${'b'.repeat(38)}-c`)).toBe(`a-${'b'.repeat(38)}`)
  })

  it('refuses a name that leaves nothing, or reads as a slot\'s directory', () => {
    expect(() => slugify('///')).toThrow(/gives no sandbox name/)
    expect(() => slugify('slot-2')).toThrow(/reads as a slot's directory/)
    expect(() => slugify('Slot/9')).toThrow(/reads as a slot's directory/)
  })
})

describe('the sandbox prefix', () => {
  it('matches only the app\'s own sandbox projects, <app>-wt-<slug>', () => {
    expect(isSandboxProject('brain', 'brain-wt-tick-1')).toBe(true)
    expect(sandboxSlugOf('brain', 'brain-wt-tick-1')).toBe('tick-1')
    for (const other of ['brain', 'brain-slot-1', 'brain-wt-', 'brainx-wt-tick-1', 'xbrain-wt-tick-1', 'other-wt-tick-1', 'brain_wt-tick-1'])
      expect(isSandboxProject('brain', other), other).toBe(false)
  })

  it('never takes another app\'s projects, whatever their names share', () => {
    // Two apps whose names start like `brain`'s, and a third app, beside it.
    const docker = ['brain-wt-a', 'brainx-wt-a', 'brainx-wt-b', 'brain2-wt-a', 'other-wt-a', 'brain-slot-1', 'brain', 'brain-wt-b']
    expect(ownSandboxProjects('brain', docker, [])).toEqual(['brain-wt-a', 'brain-wt-b'])
    expect(ownSandboxProjects('brainx', docker, [])).toEqual(['brainx-wt-a', 'brainx-wt-b'])
    expect(ownSandboxProjects('brain2', docker, [])).toEqual(['brain2-wt-a'])
  })

  it('leaves out the sandboxes another checkout of the app cut', () => {
    expect(ownSandboxProjects('brain', ['brain-wt-a', 'brain-wt-b', 'brain-wt-c'], ['b'])).toEqual(['brain-wt-a', 'brain-wt-c'])
  })
})

describe('sandboxEnvText', () => {
  const home = '# kept\nSOME_SECRET=abc\nAPP_URL=https://brain.local\nDATABASE_URL=postgresql://brain:pw@localhost:21001/brain\nDATABASE_URL_TEST=postgresql://brain_test:tpw@localhost:21002/brain_test\nPOSTGRES_TEST_PASSWORD=tpw\nPORT_APP=21000\n'

  it('keeps the home\'s secrets, and points both database URLs at the sandbox\'s own test database', () => {
    const env = parseEnv(sandboxEnvText(home, app, 0))
    expect(env.SOME_SECRET).toBe('abc')
    expect(env.DATABASE_URL_TEST).toBe('postgresql://brain_test:tpw@db-test:5432/brain_test')
    expect(env.DATABASE_URL).toBe(env.DATABASE_URL_TEST)
    expect([env.POSTGRES_TEST_USER, env.POSTGRES_TEST_DB]).toEqual(['brain_test', 'brain_test'])
  })

  it('names no address and no host port: nothing in a sandbox reaches its home\'s', () => {
    const text = sandboxEnvText(home, app, 2)
    const env = parseEnv(text)
    expect(env.APP_URL).toBe('')
    expect(Object.entries(env).filter(([k, v]) => k.startsWith('PORT_') && v !== '')).toEqual([])
    expect(text).not.toMatch(/localhost|:210\d\d/)
  })

  it('starts with the mark that wt-create made the directory, which a home\'s .env never carries', () => {
    expect(sandboxEnvText(home, app, 0).split('\n')[0]).toBe(`${SANDBOX_ENV_MARK} from its home's. A sandbox publishes`)
    expect(isSandboxEnvText(sandboxEnvText(home, app, 0))).toBe(true)
    expect(isSandboxEnvText(sandboxEnvText('', app, 3))).toBe(true)
    for (const other of [home, '', `\n${SANDBOX_ENV_MARK}\n`, `SOME_SECRET=abc\n${SANDBOX_ENV_MARK}\n`])
      expect(isSandboxEnvText(other), other).toBe(false)
  })
})

describe('wt-merged\'s reading of git', () => {
  it('reads each worktree of the porcelain list: its branch, or none when detached or bare', () => {
    const porcelain = [
      'worktree /r\nbare',
      'worktree /r/main\nHEAD aaa\nbranch refs/heads/main',
      'worktree /r/.worktrees/pool-1\nHEAD bbb\ndetached',
      'worktree /r/.worktrees/gone\nHEAD ccc\nbranch refs/heads/feat/x\nprunable gitdir file points to non-existent location',
    ].join('\n\n')
    expect(parseWorktreeList(`${porcelain}\n`)).toEqual([
      { dir: '/r', head: '', branch: null },
      { dir: '/r/main', head: 'aaa', branch: 'main' },
      { dir: '/r/.worktrees/pool-1', head: 'bbb', branch: null },
      { dir: '/r/.worktrees/gone', head: 'ccc', branch: 'feat/x' },
    ])
  })

  it('takes the base\'s own branch from a remote or a full ref', () => {
    for (const base of ['integ', 'origin/integ', 'refs/heads/integ', 'refs/remotes/origin/integ', 'refs/remotes/upstream/integ'])
      expect(baseBranchName(base), base).toBe('integ')
    expect(baseBranchName('proj/feature-x')).toBe('proj/feature-x')
  })

  it('takes, under .worktrees, only a ticket\'s sandbox: never one on a branch whose name reads as a slot\'s', () => {
    const entries = [
      { dir: '/r/.worktrees/tick-1', head: 'a', branch: 'tick-1' },
      { dir: '/r/.worktrees/slot-2', head: 'b', branch: 'slot-2' },
      { dir: '/r/.worktrees/odd', head: 'c', branch: 'Slot/9' },
    ]
    expect(mergedCandidates(entries, '/r', 'main').map(e => e.dir)).toEqual(['/r/.worktrees/tick-1'])
  })
})
