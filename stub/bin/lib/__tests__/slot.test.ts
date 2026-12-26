import type { StatusProbes } from '../slot-status.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkoutEnvironment, devLogFile, devPidFile, devServerEnv, parseSlotDirName, slotDir, slotProblem, slotStateDir, slotUpstreams, slotUpstreamVar } from '../slot.js'
import { GIT_STATUS_ARGS, GIT_SUBJECT_ARGS, orphanHome, parseGitStatus, PS_ARGS, readEnvironments, servicesByProject, VOLUME_ARGS } from '../slot-status.js'
import { SANDBOX_ENV_MARK } from '../wt.js'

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

describe('readEnvironments', () => {
  let root = ''
  afterEach(() => {
    if (root)
      fs.rmSync(root, { recursive: true, force: true })
  })

  it('starts both docker calls and every checkout\'s and sandbox\'s git calls before any answers, and asks a detached one its branches after', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slot-status-')))
    fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ name: 'notes', portBase: 23400 }))
    fs.mkdirSync(slotDir(root, 1), { recursive: true })
    fs.mkdirSync(path.join(slotDir(root, 3), '.worktrees', 'tick-4'), { recursive: true })
    fs.writeFileSync(path.join(slotDir(root, 3), '.worktrees', 'tick-4', '.env'), `${SANDBOX_ENV_MARK}\n`)
    // Every probe waits at the gate, so only what was started before any answer is listed when it opens.
    let open!: () => void
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const started: string[] = []
    async function held<T>(what: string, answer: T): Promise<T> {
      started.push(what)
      await gate
      return answer
    }
    const where = (dir: string) => path.relative(root, dir) || '.'
    const probes: StatusProbes = {
      docker: args => held(`docker ${args === PS_ARGS ? 'ps' : args === VOLUME_ARGS ? 'volume' : args.join(' ')}`, { status: 0, stdout: args === PS_ARGS ? 'notes-slot-1\tdb\trunning\tUp' : '', stderr: '' }),
      git: (dir, args) => {
        const what = `git ${where(dir)} ${args === GIT_STATUS_ARGS ? 'status' : args === GIT_SUBJECT_ARGS ? 'log' : args.join(' ')}`
        if (args === GIT_STATUS_ARGS) {
          const head = { '.': 'main', '.worktrees/slot-1': 'feat/one' }[where(dir)] ?? '(detached)'
          return held(what, `# branch.oid abc1234def5678\n# branch.head ${head}\n`)
        }
        if (args === GIT_SUBJECT_ARGS)
          return held(what, 'A commit')
        if (args[0] === 'rev-parse')
          return held(what, fs.realpathSync(dir))
        if (args[0] === 'branch' && args[1] === '--show-current')
          return held(what, 'tick/4')
        if (args[0] === 'branch' && args[1] === '--points-at')
          return held(what, 'feat/three')
        return held(what, '')
      },
      portOpen: async () => false,
      pidAlive: () => false,
    }
    const read = readEnvironments(root, probes)
    await new Promise(resolve => setImmediate(resolve))
    expect(started.sort()).toEqual([
      'docker ps',
      'docker volume',
      'git . log',
      'git . status',
      'git . worktree list --porcelain',
      'git .worktrees/slot-1 log',
      'git .worktrees/slot-1 status',
      'git .worktrees/slot-3 log',
      'git .worktrees/slot-3 status',
      'git .worktrees/slot-3/.worktrees/tick-4 branch --show-current',
      'git .worktrees/slot-3/.worktrees/tick-4 rev-parse --show-toplevel',
    ])
    open()
    const environments = await read
    expect(started).toContain('git .worktrees/slot-3 branch --points-at HEAD --format=%(refname:short)')
    expect(environments.map(e => [e.name, e.exists, e.git?.branch ?? null, e.services.length])).toEqual([
      ['main', true, 'main', 0],
      ['slot 1', true, 'feat/one', 1],
      ['slot 2', false, null, 0],
      ['slot 3', true, 'detached at feat/three', 0],
      ['slot 4', false, null, 0],
    ])
    expect(environments[3]!.sandboxes.map(s => [s.slug, s.branch])).toEqual([['tick-4', 'tick/4']])
  })

  it('rejects the read, leaving nothing unhandled, when a checkout\'s probe fails before Docker answers', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slot-status-')))
    fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ name: 'notes', portBase: 23400 }))
    fs.mkdirSync(slotDir(root, 2), { recursive: true })
    let answer!: () => void
    const docker = new Promise<void>((resolve) => {
      answer = resolve
    })
    const probes: StatusProbes = {
      docker: async () => {
        await docker
        return { status: 0, stdout: '', stderr: '' }
      },
      git: async (dir, args) => {
        if (dir === slotDir(root, 2) && args === GIT_STATUS_ARGS)
          throw new Error('slot 2 went away')
        return ''
      },
      portOpen: async () => false,
      pidAlive: () => false,
    }
    const read = expect(readEnvironments(root, probes)).rejects.toThrow('slot 2 went away')
    // Let the failure land while Docker has still not answered.
    await new Promise(resolve => setImmediate(resolve))
    answer()
    await read
  })
})
