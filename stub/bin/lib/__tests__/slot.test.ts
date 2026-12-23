import { describe, expect, it } from 'vitest'
import { checkoutEnvironment, devLogFile, devPidFile, devServerEnv, parseSlotDirName, slotDir, slotProblem, slotStateDir, slotUpstreams, slotUpstreamVar } from '../slot.js'
import { orphanHome, parseGitStatus, servicesByProject } from '../slot-status.js'

describe('slot names and paths', () => {
  it('reads a slot from its directory name, and nothing else as one', () => {
    expect(parseSlotDirName('slot-2')).toBe(2)
    for (const name of ['slot-0', 'slot-5', 'slot-1-fix', 'tick-12-slot-1', '.slots', 'slot-'])
      expect(parseSlotDirName(name), name).toBeNull()
  })

  it('keeps each slot\'s checkout and its state side by side under .worktrees/', () => {
    expect(slotDir('/code/brain/', 3)).toBe('/code/brain/.worktrees/slot-3')
    expect(slotStateDir('/code/brain', 3)).toBe('/code/brain/.worktrees/.slots/slot-3')
    expect(devPidFile('/code/brain', 3)).toBe('/code/brain/.worktrees/.slots/slot-3/dev.pid')
    expect(devLogFile('/code/brain', 3)).toBe('/code/brain/.worktrees/.slots/slot-3/dev.log')
  })

  it('refuses a number that is no slot, in one line', () => {
    expect(slotProblem(1)).toBeNull()
    expect(slotProblem(4)).toBeNull()
    expect(slotProblem(0)).toMatch(/no slot 0: the slots are 1, 2, 3, 4, and 0 is the main stack/)
    expect(slotProblem(5)).toMatch(/no slot 5/)
  })
})

describe('checkoutEnvironment', () => {
  it('is slot n, of the checkout two levels up, inside .worktrees/slot-<n>', () => {
    expect(checkoutEnvironment('/code/brain/.worktrees/slot-2')).toEqual({ environment: 2, mainRoot: '/code/brain', sandbox: null })
    expect(checkoutEnvironment('/code/brain/.worktrees/slot-2/')).toEqual({ environment: 2, mainRoot: '/code/brain', sandbox: null })
  })

  it('is a sandbox of its home, and its home\'s environment, inside .worktrees/<slug>', () => {
    expect(checkoutEnvironment('/code/brain/.worktrees/tick-1')).toEqual({ environment: 0, mainRoot: '/code/brain', sandbox: { slug: 'tick-1', home: '/code/brain' } })
    expect(checkoutEnvironment('/code/brain/.worktrees/slot-3/.worktrees/tick-1')).toEqual({ environment: 3, mainRoot: '/code/brain', sandbox: { slug: 'tick-1', home: '/code/brain/.worktrees/slot-3' } })
    expect(checkoutEnvironment('/code/brain/.worktrees/slot-1-fix').sandbox).toEqual({ slug: 'slot-1-fix', home: '/code/brain' })
  })

  it('is the main stack, of the checkout itself, anywhere else', () => {
    for (const root of ['/code/brain', '/code/brain/.worktrees/slot-9', '/code/brain/.worktrees/.slots', '/code/brain/worktrees/slot-1'])
      expect(checkoutEnvironment(root), root).toEqual({ environment: 0, mainRoot: root, sandbox: null })
  })
})

describe('slotUpstreams', () => {
  it('names each slot\'s host dev server at its app port', () => {
    expect(slotUpstreams(25600)).toEqual({
      [slotUpstreamVar(1)]: 'host.docker.internal:25610',
      [slotUpstreamVar(2)]: 'host.docker.internal:25620',
      [slotUpstreamVar(3)]: 'host.docker.internal:25630',
      [slotUpstreamVar(4)]: 'host.docker.internal:25640',
    })
  })
})

describe('devServerEnv', () => {
  it('lays the slot\'s .env over the shell, and gives the runtime config its database and address', () => {
    const env = devServerEnv({ DATABASE_URL: 'postgresql://b@localhost:21011/brain', APP_URL: 'https://wt1.brain.local' }, { PATH: '/bin', DATABASE_URL: 'main', NUXT_DATABASE_URL: 'main' })
    expect(env).toMatchObject({
      PATH: '/bin',
      DATABASE_URL: 'postgresql://b@localhost:21011/brain',
      NUXT_DATABASE_URL: 'postgresql://b@localhost:21011/brain',
      NUXT_APP_URL: 'https://wt1.brain.local',
    })
  })

  it('sets the runtime config to nothing, never the shell\'s, when the slot\'s .env names none', () => {
    expect(devServerEnv({}, { NUXT_DATABASE_URL: 'main' }).NUXT_DATABASE_URL).toBe('')
  })
})

describe('servicesByProject', () => {
  it('groups docker ps lines by project, each project\'s services sorted, and skips lines with no project', () => {
    const projects = servicesByProject('brain-slot-1\tdb\trunning\tUp\nbrain-slot-1\tapp\texited\tExited (0)\n\tlone\trunning\tUp\nbrain\tcaddy\trunning\tUp\n')
    expect([...projects.keys()]).toEqual(['brain-slot-1', 'brain'])
    expect(projects.get('brain-slot-1')).toEqual([
      { service: 'app', state: 'exited', status: 'Exited (0)' },
      { service: 'db', state: 'running', status: 'Up' },
    ])
  })
})

describe('parseGitStatus', () => {
  const oid = '2ef53c3a9d1b0c4e5f60718293a4b5c6d7e8f901'

  it('reads the commit, the branch and one uncommitted file a line, untracked ones too', () => {
    const out = `# branch.oid ${oid}\n# branch.head feat/notes-2\n# branch.upstream origin/feat/notes-2\n1 .M N... 100644 100644 100644 a b app.ts\n2 R. N... 100644 100644 100644 a b R100 new.ts\told.ts\n? notes.md\n`
    expect(parseGitStatus(out)).toEqual({ oid, branch: 'feat/notes-2', dirty: 3 })
  })

  it('reads a detached checkout as no branch, and a clean one as nothing uncommitted', () => {
    expect(parseGitStatus(`# branch.oid ${oid}\n# branch.head (detached)\n`)).toEqual({ oid, branch: '', dirty: 0 })
  })

  it('reads no commit before the first one, and nothing from a failed status', () => {
    expect(parseGitStatus('# branch.oid (initial)\n# branch.head main\n? a.ts\n')).toBeNull()
    expect(parseGitStatus('')).toBeNull()
  })
})

describe('orphanHome', () => {
  // Slots 1 and 3 exist; slot 1 is reached through a link, so git prints its real path.
  const slots = [{ n: 1, paths: ['/link/app/.worktrees/slot-1', '/real/app/.worktrees/slot-1'] }, { n: 3, paths: ['/app/.worktrees/slot-3'] }]

  it('gives a directory-less sandbox to the slot whose worktree record names it, by either form of its path', () => {
    expect(orphanHome('foo', slots, new Set(['/app/.worktrees/slot-3/.worktrees/foo']))).toBe(3)
    expect(orphanHome('foo', slots, new Set(['/real/app/.worktrees/slot-1/.worktrees/foo']))).toBe(1)
  })

  it('gives it to the main checkout with no record, a record in the main checkout, or one under a slot that is gone', () => {
    expect(orphanHome('foo', slots, new Set())).toBe(0)
    expect(orphanHome('foo', slots, new Set(['/app/.worktrees/foo']))).toBe(0)
    expect(orphanHome('foo', slots, new Set(['/app/.worktrees/slot-2/.worktrees/foo']))).toBe(0)
    expect(orphanHome('foo', slots, new Set(['/app/.worktrees/slot-3/.worktrees/bar']))).toBe(0)
  })

  it('gives it to one home only, the first slot, when two records name it', () => {
    expect(orphanHome('foo', slots, new Set(['/real/app/.worktrees/slot-1/.worktrees/foo', '/app/.worktrees/slot-3/.worktrees/foo']))).toBe(1)
  })
})
