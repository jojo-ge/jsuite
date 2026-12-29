import { execFile, execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireLock,
  APP_ALONE_SUITES,
  appCommitted,
  appDir,
  appHistory,
  appProjects,
  appProjectsLeft,
  candidateName,
  CHECKS,
  composeProjects,
  descendants,
  type Docker,
  endRun,
  environmentPort,
  FLEET_LOCKS_ARGV,
  FLEET_LOCKS_TIMEOUT_MS,
  FLEET_SANDBOX_BRANCH,
  FLEET_SANDBOX_DIR,
  FLEET_STATE_ARGV,
  FLEET_STATE_TIMEOUT_MS,
  filesUnlikeStub,
  fleetLocksOf,
  firstCommitProblems,
  fleetPlacesProblems,
  fleetStateOf,
  fleetSteps,
  holderAlive,
  imageProjects,
  type Level,
  type LockHolder,
  lockPath,
  makesNuxtUiShape,
  markKept,
  nameProblem,
  NUXT_UI_DIR,
  NUXT_UI_FILES,
  NUXT_UI_SUITES,
  nuxtUiWizardArgs,
  parseOnly,
  pidAlive,
  pickName,
  placeholderHits,
  processStart,
  readRecords,
  registeredAppNames,
  registeredUnder,
  releaseLock,
  SETUP_CALLS_ARGV,
  SETUP_CALLS_TIMEOUT_MS,
  setupCallsOf,
  setupProblems,
  SLOT_VAR,
  runArgv,
  remainsOf,
  removalLine,
  removeApp,
  SANDBOX_BRANCH,
  SANDBOX_DIR,
  sandboxProject,
  sandboxSteps,
  SLOT,
  SLOT_BRANCH,
  SLOT_DIR,
  slotProject,
  DEV_PID_FILE,
  SLOT_STATE_DIR,
  destroySlots,
  listedSlot,
  SLOT_DESTROY_TIMEOUT_MS,
  SLOT_LIST_TIMEOUT_MS,
  slotLayoutProblems,
  slotListArgv,
  slotServerPids,
  slotSteps,
  startWizard,
  stubFilesFor,
  stopWizard,
  SUITES,
  sweepArgs,
  sweepLeftovers,
  sweeps,
  TEST_ROOT,
  wholeStack,
  withoutTestDatabaseUrl,
  type Wizard,
  wizardArgs,
  writeRecord,
} from './stubTest'

// The parts of `jsuite stub test` (TICK-1653) that decide something, held here
// with a fake Docker and a throwaway root, so `pnpm test` proves them without
// a stack. The suite itself (jstub.stub.test.ts) runs under its own config.

const JTICKET = join(__dirname, '..', '..')
const CHECKOUT = join(JTICKET, '..', '..')
const run = promisify(execFile)

const tmp: string[] = []
afterEach(() => {
  for (const dir of tmp.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function tempDir(prefix = 'jstub-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tmp.push(dir)
  return dir
}

/**
 * A Docker that holds containers, images, volumes and networks, each labelled with its compose project, and logs every
 * call. A project in `images` has its image alone: a slot the app's own `slot destroy` took down.
 */
function fakeDocker(projects: string[], { down = false, images = [] as string[] } = {}) {
  const kinds = ['container', 'image', 'volume', 'network'] as const
  type Kind = (typeof kinds)[number]
  const objects = new Map<string, { kind: Kind, project: string }>()
  for (const project of projects) for (const kind of kinds) objects.set(`${kind}-${project}`, { kind, project })
  for (const project of images) objects.set(`image-${project}`, { kind: 'image', project })
  const calls: string[][] = []
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' })
  const of = (kind: Kind, args: string[]) => {
    const filter = args[args.indexOf('--filter') + 1]?.match(/^label=com\.docker\.compose\.project=(.*)$/)
    return [...objects].filter(([, o]) => o.kind === kind && (!filter || o.project === filter[1]))
  }
  const remove = (ids: string[]) => {
    for (const id of ids) objects.delete(id)
    return ok()
  }
  const docker: Docker = (args) => {
    calls.push(args)
    if (down) return { status: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }
    const list = (kind: Kind, rest: string[]) =>
      ok(of(kind, rest).map(([id, o]) => (rest.includes('-q') || rest.includes('-aq') ? id : o.project)).join('\n'))
    const [cmd, sub, ...rest] = args
    if (cmd === 'version') return ok('27.0')
    if (cmd === 'ps') return list('container', [sub!, ...rest])
    if (cmd === 'rm') return remove(args.filter((a) => !a.startsWith('-')).slice(1))
    if ((cmd === 'image' || cmd === 'volume' || cmd === 'network') && sub === 'ls') return list(cmd, rest)
    // `image inspect --format <the project label> <ids>`: each image's project, one a line.
    if (cmd === 'image' && sub === 'inspect') return ok(rest.flatMap((id) => (objects.has(id) ? [objects.get(id)!.project] : [])).join('\n'))
    if ((cmd === 'image' || cmd === 'volume' || cmd === 'network') && sub === 'rm') return remove(rest.filter((a) => !a.startsWith('-')))
    return { status: 1, stdout: '', stderr: `fake docker: ${args.join(' ')}` }
  }
  const left = () => [...new Set([...objects.values()].map((o) => o.project))].sort()
  return { docker, calls, left }
}

describe('where the apps are made', () => {
  it('is ~/code/jstub-test, whichever checkout the test runs from', () => {
    expect(TEST_ROOT).toBe(join(homedir(), 'code', 'jstub-test'))
  })
})

describe('the name', () => {
  it('passes the name rule (DOC-303) and never holds the placeholder', () => {
    for (let i = 0; i < 200; i++) {
      const name = candidateName()
      expect(name).toMatch(/^[a-z][a-z0-9]*$/)
      expect(nameProblem(name)).toBeNull()
    }
    expect(nameProblem('brain-app')).not.toBeNull()
    expect(nameProblem('Brain')).not.toBeNull()
    expect(nameProblem('tnt')).not.toBeNull()
    expect(nameProblem('mystubapp')).not.toBeNull()
  })

  it('is unique on the machine: no folder or record under the root, no Docker project, no codebase jTicket knows', () => {
    const root = tempDir()
    mkdirSync(join(root, 'jstfolder'))
    writeRecord(root, { name: 'jstrecord', madeAt: '' })
    const names = ['jstfolder', 'jstrecord', 'jstdocker', 'jstslot', 'jstknown', 'jstfree']
    const name = pickName(
      { root, projects: ['jstdocker', 'jstslot-slot-1', 'jstfre', 'other'], registered: ['jstknown'] },
      () => names.shift()!,
    )
    expect(name).toBe('jstfree')
  })
})

/** `--only`'s value as a level, for a value the spec knows is good. */
function levelOf(value: string | undefined): Level {
  const level = parseOnly(value)
  if ('problem' in level) throw new Error(level.problem)
  return level
}

describe('--only', () => {
  it('is the full level when it is not given: every suite of the app\'s sweep, by --all, and every check of the test\'s own', () => {
    for (const value of [undefined, '', ' , ']) {
      const level = parseOnly(value)
      expect(level).toEqual({ full: true, suites: [...SUITES], checks: ['slots', 'fleet', 'jticket'] })
      expect(sweepArgs(levelOf(value))).toEqual(['verification-sweep', '--all'])
    }
  })

  it('narrows the app\'s sweep to the suites it names, in the sweep\'s order', () => {
    expect(parseOnly('be')).toEqual({ full: false, suites: ['be'], checks: [] })
    expect(parseOnly(' e2e , check,unit,check ')).toEqual({ full: false, suites: ['unit', 'check', 'e2e'], checks: [] })
    expect(sweepArgs(levelOf('fe,be'))).toEqual(['verification-sweep', '--only', 'be,fe'])
  })

  it('refuses a suite the app\'s sweep does not have, naming the ones it does', () => {
    for (const value of ['check,sweep', 'start', 'placeholder']) {
      const res = parseOnly(value)
      expect(res).toHaveProperty('problem')
      expect((res as { problem: string }).problem).toMatch(/"(sweep|start|placeholder)".*unit, check, be, fe, e2e/)
    }
  })

  it('selects the slots check by its name, alone or beside suites of the sweep', () => {
    expect(CHECKS).toEqual(['slots', 'fleet', 'jticket'])
    const alone = levelOf('slots')
    expect(alone).toEqual({ full: false, suites: [], checks: ['slots'] })
    // Alone it runs no sweep, and starts the app container alone: slot 1 and the sandbox make stacks of their own.
    expect(sweeps(alone)).toBe(false)
    expect(wholeStack(alone)).toBe(false)
    const beside = levelOf('slots, be')
    expect(beside).toEqual({ full: false, suites: ['be'], checks: ['slots'] })
    expect(sweeps(beside)).toBe(true)
    expect(sweepArgs(beside)).toEqual(['verification-sweep', '--only', 'be'])
    expect(sweeps(levelOf(''))).toBe(true)
    expect((parseOnly('slot') as { problem: string }).problem).toMatch(/"slot".*unit, check, be, fe, e2e, and the test's own slots, fleet/)
  })

  it('selects the fleet check by its name, alone, beside slots or beside suites of the sweep', () => {
    const alone = levelOf('fleet')
    expect(alone).toEqual({ full: false, suites: [], checks: ['fleet'] })
    // Alone it runs no sweep and starts the app container alone: the slot it needs makes a stack of its own.
    expect(sweeps(alone)).toBe(false)
    expect(wholeStack(alone)).toBe(false)
    expect(levelOf('fleet,slots')).toEqual({ full: false, suites: [], checks: ['slots', 'fleet'] })
    expect(levelOf('unit, fleet')).toEqual({ full: false, suites: ['unit'], checks: ['fleet'] })
    expect(levelOf('').checks).toContain('fleet')
  })

  it('selects the jticket check by its name, alone or beside others', () => {
    const alone = levelOf('jticket')
    expect(alone).toEqual({ full: false, suites: [], checks: ['jticket'] })
    expect(sweeps(alone)).toBe(false)
    expect(wholeStack(alone)).toBe(false)
    expect(levelOf('jticket,fleet,unit')).toEqual({ full: false, suites: ['unit'], checks: ['fleet', 'jticket'] })
    expect(levelOf('').checks).toContain('jticket')
  })

  it('is named in jSuite\'s CLAUDE.md gate rule, every suite and check of it', () => {
    const doc = readFileSync(join(CHECKOUT, 'CLAUDE.md'), 'utf8')
    const from = doc.indexOf('**The stub test is not part of `pnpm test`')
    expect(from).toBeGreaterThan(-1)
    const rule = doc.slice(from, doc.indexOf('\n- **', from))
    const onlyTakes = rule.slice(rule.indexOf('`--only` takes'))
    for (const name of [...SUITES, ...CHECKS]) expect(onlyTakes.split('\n\n')[0], name).toContain(`\`${name}\``)
  })

  it('names the suites the app\'s own sweep has, in its order', () => {
    // The app's list, read off the stub's source: `{ name: 'unit', script: … }`.
    const sweep = readFileSync(join(CHECKOUT, 'stub', 'bin', 'lib', 'verification-sweep.ts'), 'utf8')
    const from = sweep.indexOf('export const SUITES')
    const list = sweep.slice(from, sweep.indexOf('\n]', from))
    const names = [...list.matchAll(/\{ name: '([a-z0-9]+)', script:/g)].map((m) => m[1])
    expect(names).toEqual([...SUITES])
  })
})

describe('the level', () => {
  const level = levelOf

  it('is light at check,unit: the app container alone, no database suite, no Playwright spec', () => {
    const light = level('check,unit')
    expect(wholeStack(light)).toBe(false)
    expect(sweepArgs(light)).toEqual(['verification-sweep', '--only', 'unit,check'])
    expect(light.suites).not.toContain('be')
    expect(light.suites).not.toContain('e2e')
  })

  it('starts the app container alone for check, unit and fe, and the whole stack once be or e2e is asked, or at the full level', () => {
    expect(APP_ALONE_SUITES).toEqual(['unit', 'check', 'fe'])
    for (const value of ['check', 'unit', 'fe', 'unit,check,fe']) expect(wholeStack(level(value)), value).toBe(false)
    for (const value of ['be', 'e2e', 'check,be', 'unit,e2e']) expect(wholeStack(level(value)), value).toBe(true)
    expect(wholeStack(levelOf(''))).toBe(true)
  })

  it('runs the wizard with every question answered and its jTicket step left out, its smoke test the level\'s sweep', () => {
    const asked = ['jstabc123', '--dir', '/d', '--no-nuxt-ui', '--base', 'first', '--without-jticket', '--no-jticket-setup']
    // The full level: the wizard's own smoke test, the whole gate, on the whole stack.
    expect(wizardArgs('jstabc123', '/d', levelOf(''))).toEqual(asked)
    // The light level: those suites, the app container alone.
    expect(wizardArgs('jstabc123', '/d', levelOf('check,unit'))).toEqual([...asked, '--smoke', 'unit,check', '--start-app-only'])
    expect(wizardArgs('jstabc123', '/d', levelOf('be,slots'))).toEqual([...asked, '--smoke', 'be'])
    // Only the test's own checks: no sweep, but the wizard's commit, which slots and fleet cut worktrees of.
    expect(wizardArgs('jstabc123', '/d', levelOf('slots,jticket'))).toEqual([...asked, '--smoke', 'none', '--start-app-only'])
    expect(() => wizardArgs('../x', '/d', levelOf(''))).toThrow(/refusing/)
  })
})

describe('the Nuxt UI shape', () => {
  it('is made at the full level only, after the default one, its smoke test check, fe and e2e on the whole stack', () => {
    expect(makesNuxtUiShape(levelOf(''))).toBe(true)
    for (const value of ['check,unit', 'check,fe,e2e', 'slots', 'unit,check,be,fe,e2e']) expect(makesNuxtUiShape(levelOf(value)), value).toBe(false)
    expect(NUXT_UI_SUITES).toEqual(['check', 'fe', 'e2e'])
    expect(nuxtUiWizardArgs('jstabc123', '/d')).toEqual(['jstabc123', '--dir', '/d', '--nuxt-ui', '--base', 'first', '--without-jticket', '--no-jticket-setup', '--smoke', 'check,fe,e2e'])
    // The default shape's flags but --nuxt-ui, and the shape's suites; no --start-app-only: e2e needs the test database.
    expect(nuxtUiWizardArgs('jstabc123', '/d')).not.toContain('--start-app-only')
    expect(() => nuxtUiWizardArgs('../x', '/d')).toThrow(/refusing/)
  })

  it('reads the option\'s files where the wizard keeps them, and the four the option has its own way', () => {
    expect(NUXT_UI_DIR).toBe('bin/stub-nuxt-ui')
    expect(existsSync(join(CHECKOUT, NUXT_UI_DIR, 'pnpm-lock.yaml'))).toBe(true)
    expect(NUXT_UI_FILES).toEqual(['layers/ui/app/assets/main.css', 'nuxt.config.ts', 'package.json', 'pnpm-lock.yaml'])
  })

  it('names the files of an app that are not the stub\'s, renamed: none for a plain copy, each one changed or missing, app.json never', () => {
    const checkout = tempDir()
    const stub = join(checkout, 'stub')
    mkdirSync(join(stub, 'lib'), { recursive: true })
    writeFileSync(join(stub, 'stubapp.json'), '{"name": "stubapp"}\n')
    writeFileSync(join(stub, 'lib', 'a.ts'), 'export const a = "Stubapp"\n')
    writeFileSync(join(stub, 'logo.bin'), Buffer.from([0, 1, 2]))
    writeFileSync(join(stub, 'app.json'), '{"name": "stubapp"}\n')
    execFileSync('git', ['init', '--quiet', checkout])
    const app = tempDir()
    mkdirSync(join(app, 'lib'))
    writeFileSync(join(app, 'jstx.json'), '{"name": "jstx"}\n')
    writeFileSync(join(app, 'lib', 'a.ts'), 'export const a = "Jstx"\n')
    writeFileSync(join(app, 'logo.bin'), Buffer.from([0, 1, 2]))
    // app.json holds the port base the wizard wrote, in either shape: never counted.
    writeFileSync(join(app, 'app.json'), '{"name": "jstx", "portBase": 21000}\n')
    expect(filesUnlikeStub(checkout, app, 'jstx')).toEqual([])
    writeFileSync(join(app, 'lib', 'a.ts'), 'export const a = "Jstx"\nexport const b = 1\n')
    rmSync(join(app, 'logo.bin'))
    expect(filesUnlikeStub(checkout, app, 'jstx')).toEqual(['lib/a.ts', 'logo.bin'])
  })
})

describe('the slots check', () => {
  it('makes slot 1 with the app\'s own `slot create`, on a branch of its own, and reads it on base + 10', () => {
    expect(SLOT).toBe(1)
    expect(slotSteps('jstabc').map((s) => [s.cmd, ...s.args].join(' '))).toEqual(['./jstabc slot create 1 jstub-test-slot'])
    expect(slotSteps('jstabc')[0]).not.toHaveProperty('cwd')
    expect(environmentPort(21000, 0)).toBe(21000)
    expect(environmentPort(21300, SLOT)).toBe(21310)
    expect(slotProject('jstabc', 1)).toBe('jstabc-slot-1')
    expect(() => slotSteps('../x')).toThrow(/refusing/)
  })

  it('makes a sandbox, runs one backend spec from inside it with no test database URL, and removes it with the one teardown', () => {
    const env = { PATH: '/bin', HOME: '/h', DATABASE_URL_TEST: 'postgres://x@localhost:1/x' }
    const steps = sandboxSteps('jstabc', env)
    expect(steps.map((s) => [s.cmd, ...s.args].join(' '))).toEqual([
      './jstabc wt-create jstub-test-sandbox',
      './jstabc test-be test/server/routes/notes.test.ts',
      './jstabc slot destroy-sandbox 0 jstub-test-sandbox --yes --force',
    ])
    expect(steps.map((s) => s.cwd)).toEqual([undefined, '.worktrees/jstub-test-sandbox', undefined])
    expect(steps[1]!.env).toEqual({ PATH: '/bin', HOME: '/h' })
    expect(steps[0]!.env).toBeUndefined()
    expect(steps[2]!.env).toBeUndefined()
    expect(withoutTestDatabaseUrl(env)).not.toHaveProperty('DATABASE_URL_TEST')
    expect(env.DATABASE_URL_TEST).toBeDefined()
    // The branch is its own slug, so its folder and project carry it unchanged.
    expect(SANDBOX_BRANCH).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(SANDBOX_DIR).toBe(join('.worktrees', SANDBOX_BRANCH))
    expect(sandboxProject('jstabc', SANDBOX_BRANCH)).toBe('jstabc-wt-jstub-test-sandbox')
    expect(() => sandboxSteps('../x')).toThrow(/refusing/)
  })

  describe('what it assumes of the slot, held to the app\'s own `slot list --json`', () => {
    /** An app's folder holding slot 1's dev-server pid file where the cleanup reads it, and the app's account of its environments. */
    function slotMade(pid: number | null = 4242) {
      const dir = tempDir()
      mkdirSync(join(dir, SLOT_DIR), { recursive: true })
      if (pid !== null) {
        mkdirSync(join(dir, SLOT_STATE_DIR, 'slot-1'), { recursive: true })
        writeFileSync(join(dir, SLOT_STATE_DIR, 'slot-1', DEV_PID_FILE), `${pid}\n`)
      }
      const environments = [
        { n: 0, dir, project: 'jstabc', ports: { app: 21300, db: 21301 }, dev: { running: true, ready: true, pid: null } },
        { n: 1, dir: join(dir, SLOT_DIR), project: 'jstabc-slot-1', ports: { app: 21310, db: 21311 }, dev: { running: true, ready: true, pid: 4242 } },
        { n: 2, dir: join(dir, '.worktrees', 'slot-2'), project: 'jstabc-slot-2', ports: { app: 21320 }, dev: { running: false, ready: false, pid: null } },
      ]
      return { dir, environments }
    }
    const listed = (environments: unknown, over: Partial<{ status: number | null, stderr: string, error: string }> = {}) =>
      ({ argv: slotListArgv('jstabc'), status: 0, stdout: typeof environments === 'string' ? environments : JSON.stringify(environments, null, 2), stderr: '', ...over })
    const problems = (app: ReturnType<typeof slotMade>, edit: (slot: Record<string, any>) => void = () => {}) => {
      edit(app.environments[1]!)
      return slotLayoutProblems(listed(app.environments), app.dir, 'jstabc', 21300)
    }

    it('asks the app as a person would, and gives it a minute', () => {
      expect(slotListArgv('jstabc')).toEqual(['./jstabc', 'slot', 'list', '--json'])
      expect(() => slotListArgv('../x')).toThrow(/refusing/)
      expect(SLOT_LIST_TIMEOUT_MS).toBe(60_000)
    })

    it('reads one environment\'s folder, project, app port and dev-server pid off the list', () => {
      const app = slotMade()
      expect(listedSlot(listed(app.environments), 1)).toEqual({ ok: true, value: { dir: join(app.dir, SLOT_DIR), project: 'jstabc-slot-1', appPort: 21310, devPid: 4242 } })
      expect(listedSlot(listed(app.environments), 2)).toEqual({ ok: true, value: { dir: join(app.dir, '.worktrees', 'slot-2'), project: 'jstabc-slot-2', appPort: 21320, devPid: null } })
      expect(listedSlot(listed(app.environments), 4)).toEqual({ ok: false, error: '`./jstabc slot list --json` lists no environment 4' })
      expect(listedSlot(listed('Environments\n  main'), 1)).toEqual({ ok: false, error: expect.stringMatching(/^`\.\/jstabc slot list --json` printed no JSON: /) })
      expect(listedSlot(listed({ n: 1 }), 1)).toEqual({ ok: false, error: expect.stringMatching(/^`\.\/jstabc slot list --json` printed no list of environments: /) })
      expect(listedSlot(listed('', { status: 1, stderr: 'slot list: app.json: no "name".' }), 1)).toEqual({ ok: false, error: '`./jstabc slot list --json` exited 1: slot list: app.json: no "name".' })
      expect(listedSlot(listed('', { status: null, error: 'spawn ./jstabc ENOENT' }), 1)).toEqual({ ok: false, error: expect.stringMatching(/could not run \(spawn \.\/jstabc ENOENT\)/) })
    })

    it('finds nothing wrong when the app puts slot 1, its project, its port and its dev server\'s pid where the test looks', () => {
      expect(problems(slotMade())).toEqual([])
    })

    it('names each place the app\'s account and the test\'s assumption part', () => {
      const moved = slotMade()
      expect(problems(moved, (s) => { s.dir = join(moved.dir, 'slots', '1') })).toEqual([
        `the app puts slot 1 at ${join(moved.dir, 'slots', '1')}, and the test looks for it at ${join(moved.dir, SLOT_DIR)}`,
      ])
      expect(problems(slotMade(), (s) => { s.project = 'jstabc-env-1' })).toEqual(['the app names slot 1\'s compose project jstabc-env-1, and the test removes jstabc-slot-1'])
      expect(problems(slotMade(), (s) => { s.ports.app = 21400 })).toEqual(['the app serves slot 1 on port 21400, and the test reads its page on 21310'])
      expect(problems(slotMade(), (s) => { delete s.ports })).toEqual(['the app serves slot 1 on port none, and the test reads its page on 21310'])
    })

    it('fails when the dev server the app reports is not the one the cleanup would stop', () => {
      // The app moved its pid files: it reports a server, and the cleanup finds none where it reads.
      const renamed = slotMade(null)
      expect(problems(renamed)).toEqual([`the app reports slot 1's dev server as pid 4242, and the cleanup reads no pid off ${join(renamed.dir, SLOT_STATE_DIR)}`])
      const other = slotMade(999)
      expect(problems(other)).toEqual([`the app reports slot 1's dev server as pid 4242, and the cleanup reads 999 off ${join(other.dir, SLOT_STATE_DIR)}`])
      expect(problems(slotMade(), (s) => { s.dev.pid = null })).toEqual(['the app reports no dev server running in slot 1'])
    })

    it('says why in one message when the app gives no account', () => {
      const app = slotMade()
      expect(slotLayoutProblems(listed('', { status: 2, stderr: 'slot list: takes no arguments but --json.' }), app.dir, 'jstabc', 21300)).toEqual(['`./jstabc slot list --json` exited 2: slot list: takes no arguments but --json.'])
      expect(slotLayoutProblems(listed(app.environments.slice(0, 1)), app.dir, 'jstabc', 21300)).toEqual(['`./jstabc slot list --json` lists no environment 1'])
    })
  })

  it('runs the spec file the stub holds', () => {
    expect(existsSync(join(CHECKOUT, 'stub', sandboxSteps('jstabc')[1]!.args[1]!))).toBe(true)
  })
})

describe('the fleet check', () => {
  /** A state as the stub's bin/fleet.ts prints it, cut down to what the contract asks: main, slot 1 and a sandbox inside the slot. */
  function stateOf(app: string, edit: (envs: Record<string, any>[]) => void = () => {}) {
    const env = (id: string, kind: string, dir: string, branch: string, children: unknown[] = []) =>
      ({ id, name: id, kind, exists: true, dir, branch, status: 'up', summary: '', url: '', facts: [], services: [], logs: [], actions: [], children })
    const environments = [
      env('main', 'main', app, 'main'),
      env('slot-1', 'slot', join(app, SLOT_DIR), SLOT_BRANCH, [env(`slot-1/${FLEET_SANDBOX_BRANCH}`, 'sandbox', join(app, FLEET_SANDBOX_DIR), FLEET_SANDBOX_BRANCH)]),
      { ...env('slot-2', 'slot', join(app, '.worktrees', 'slot-2'), ''), exists: false, status: 'free' },
    ]
    edit(environments)
    return JSON.stringify({ environments })
  }
  const ran = (stdout: string, over: Partial<{ status: number | null, stderr: string, error: string }> = {}, argv: readonly string[] = FLEET_STATE_ARGV) =>
    ({ argv, status: 0, stdout, stderr: '', ...over })
  const ranLocks = (stdout: string, over: Parameters<typeof ran>[1] = {}) => ran(stdout, over, FLEET_LOCKS_ARGV)
  const locks = (list: unknown[]) => JSON.stringify({ locks: list })
  const lock = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, about: '', order: 'any', holder: null, waiting: [], ...extra })

  it('cuts a sandbox from inside slot 1, with the app\'s own `wt-create`', () => {
    expect(SLOT_DIR).toBe(join('.worktrees', 'slot-1'))
    expect(FLEET_SANDBOX_DIR).toBe(join(SLOT_DIR, '.worktrees', FLEET_SANDBOX_BRANCH))
    expect(FLEET_SANDBOX_BRANCH).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(FLEET_SANDBOX_BRANCH).not.toBe(SANDBOX_BRANCH)
    const steps = fleetSteps('jstabc')
    expect(steps.map((s) => [s.cmd, ...s.args].join(' '))).toEqual(['./jstabc wt-create jstub-test-fleet'])
    expect(steps[0]!.cwd).toBe(SLOT_DIR)
    expect(() => fleetSteps('../x')).toThrow(/refusing/)
  })

  it('gives each command as long as jTicket\'s server does, and fails one that runs past it', async () => {
    // The server's own two values, imported and not restated; tests/fleetTimeouts.test.ts holds the server to them.
    expect(FLEET_STATE_TIMEOUT_MS).toBe((await import('../../app/utils/fleet')).FLEET_STATE_TIMEOUT_MS)
    expect(FLEET_LOCKS_TIMEOUT_MS).toBe((await import('../../app/utils/fleetLocks')).FLEET_LOCKS_TIMEOUT_MS)
    const slow = runArgv(['node', '-e', 'setTimeout(() => console.log("{\\"environments\\": []}"), 5000)'], tempDir(), 300)
    expect(slow).toMatchObject({ status: null, error: "ran past jTicket's 0.3s and was killed" })
    expect(fleetStateOf(slow)).toEqual({ ok: false, error: expect.stringMatching(/could not run \(ran past jTicket's 0\.3s and was killed\)/) })
    const quick = runArgv(['node', '-e', 'console.log("{\\"environments\\": []}"); console.error("a warning")'], tempDir(), 10_000)
    expect(quick).toMatchObject({ status: 0, stdout: '{"environments": []}\n', stderr: 'a warning\n' })
    expect(quick).not.toHaveProperty('error')
    expect(fleetStateOf(quick)).toEqual({ ok: true, value: [] })
  })

  it('takes a state jTicket\'s cleanFleetState accepts, and finds the main checkout, slot 1 and its sandbox in it', () => {
    const app = tempDir()
    const state = fleetStateOf(ran(`a banner first\n${stateOf(app)}\n`))
    expect(state.ok ? null : state.error).toBeNull()
    expect(fleetPlacesProblems(state.ok ? state.value : [], app)).toEqual([])
  })

  it('fails when cleanFleetState refuses the state, naming its reason', () => {
    const app = tempDir()
    const twice = fleetStateOf(ran(stateOf(app, (envs) => { envs[2]!.id = 'slot-1' })))
    expect(twice).toEqual({ ok: false, error: expect.stringMatching(/^jTicket's cleanFleetState refused `node_modules\/\.bin\/tsx bin\/fleet\.ts state`'s output: environment id "slot-1" is used twice/) })
    const nested = fleetStateOf(ran(stateOf(app, (envs) => { envs[1]!.children[0].children = [{ id: 'deeper' }] })))
    expect(nested).toEqual({ ok: false, error: expect.stringMatching(/cleanFleetState refused.*is a child with children/) })
    expect(fleetStateOf(ran('{"slots": []}'))).toEqual({ ok: false, error: expect.stringMatching(/cleanFleetState refused.*not \{"environments": \[\.\.\.\]\}/) })
  })

  it('fails when the command fails or prints no JSON, without asking cleanFleetState', () => {
    expect(fleetStateOf(ran('', { status: 2, stderr: 'fleet state: no app.json' }))).toEqual({ ok: false, error: expect.stringMatching(/exited 2: fleet state: no app\.json/) })
    expect(fleetStateOf(ran('', { status: null, error: 'spawn ENOENT' }))).toEqual({ ok: false, error: expect.stringMatching(/could not run \(spawn ENOENT\)/) })
    expect(fleetStateOf(ran('nothing here'))).toEqual({ ok: false, error: expect.stringMatching(/printed no JSON jTicket can read/) })
  })

  it('names what the state lacks: the main checkout, slot 1, or its sandbox as its child', () => {
    const app = tempDir()
    const read = (edit: (envs: Record<string, any>[]) => void) => {
      const state = fleetStateOf(ran(stateOf(app, edit)))
      if (!state.ok) throw new Error(state.error)
      return fleetPlacesProblems(state.value, app)
    }
    expect(read((envs) => { envs.splice(0, 1) })).toEqual([`no environment at the main checkout, ${app}`])
    expect(read((envs) => { envs[0]!.kind = 'slot' })).toEqual([expect.stringMatching(/main checkout is listed as .*"kind":"slot"/)])
    expect(read((envs) => { envs.splice(1, 1) })).toEqual([`no environment at slot 1, ${join(app, SLOT_DIR)}`])
    expect(read((envs) => { envs[1]!.exists = false; envs[1]!.status = 'free'; envs[1]!.children = [] })).toEqual([
      expect.stringMatching(/slot 1 is listed as .*"exists":false/),
      expect.stringMatching(/slot 1 lists no child at its sandbox.*its children: none/),
    ])
    expect(read((envs) => { envs[1]!.branch = 'main' })).toEqual([expect.stringMatching(/not an existing slot on jstub-test-slot/)])
    // The sandbox listed beside the slot rather than under it.
    expect(read((envs) => { envs.push(envs[1]!.children.pop()) })).toEqual([expect.stringMatching(/lists no child at its sandbox.*listed as an environment of its own/)])
    expect(read((envs) => { envs[1]!.children[0].kind = 'leftover' })).toEqual([expect.stringMatching(/sandbox is listed as .*"kind":"leftover"/)])
    expect(read((envs) => { envs[1]!.children[0].branch = '' })).toEqual([expect.stringMatching(/not a sandbox on jstub-test-fleet/)])
  })

  it('takes locks jTicket\'s cleanFleetLocks accepts, and fails when it refuses them', () => {
    const held = lock('slot-0', { holder: { pid: 41, command: 'test-be', dir: '/x', queuedAt: '2026-12-24T10:00:00Z', acquiredAt: '2026-12-24T10:00:01Z' } })
    const ok = fleetLocksOf(ranLocks(locks([lock('machine'), held])))
    expect(ok.ok && ok.value.map((l) => [l.id, l.holder?.pid ?? null])).toEqual([['machine', null], ['slot-0', 41]])
    const twice = fleetLocksOf(ranLocks(locks([lock('machine'), lock('machine')])))
    expect(twice).toEqual({ ok: false, error: 'jTicket\'s cleanFleetLocks refused `node bin/fleet-locks.mjs`\'s output: lock id "machine" is used twice' })
    const noPid = fleetLocksOf(ranLocks(locks([lock('machine', { holder: { command: 'x' } })])))
    expect(noPid).toEqual({ ok: false, error: expect.stringMatching(/cleanFleetLocks refused.*lock "machine" holder: a run needs its pid/) })
    expect(fleetLocksOf(ranLocks('', { status: 1, stderr: 'no app.json' }))).toEqual({ ok: false, error: expect.stringMatching(/`node bin\/fleet-locks\.mjs` exited 1: no app\.json/) })
  })

  it('reads jTicket\'s codebases with one GET, and names any at the app or inside it', async () => {
    const calls: { url: string, method?: string }[] = []
    const get = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method })
      return new Response(JSON.stringify({ repos: [{ path: '/code/jstub-test/jstab' }, { path: '/code/jstub-test/jstab/.worktrees/slot-1' }, { path: '/code/jstub-test/jstabc' }, { path: '/code/jstub-test' }, { path: 7 }] }))
    }) as typeof fetch
    expect(await registeredUnder('http://localhost:43000/', '/code/jstub-test/jstab', get)).toEqual(['/code/jstub-test/jstab', '/code/jstub-test/jstab/.worktrees/slot-1'])
    expect(calls).toEqual([{ url: 'http://localhost:43000/api/repos', method: 'GET' }])
    expect(await registeredUnder('http://localhost:43000', '/code/elsewhere', get)).toEqual([])
    expect(await registeredUnder('http://localhost:1', '/x', (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch)).toBeNull()
  })
})

describe('the jticket check', () => {
  /** A guide as the stub's is laid out: a section before, the "Project variables" section naming the slot variable, a section after, and its sources. */
  const GUIDE = [
    '# Worktree guide',
    '',
    '## The three forms',
    '',
    'A slot only when the project\'s variable gives it one (Project variables, below).',
    '',
    '## Project variables',
    '',
    `One variable, \`${SLOT_VAR}\`, names the checkout that is the project's home.`,
    '',
    '### `1` to `4`',
    '',
    'Slot n.',
    '',
    '## Sources',
    '',
    '- `bin/slot.ts`',
    '',
  ].join('\n')
  /** An app with the files the calls below list. */
  function app(files: string[] = ['docs/worktree-guide.md', 'bin/slot.ts', 'bin/fleet.ts', 'bin/fleet-locks.mjs', 'app.json']) {
    const dir = tempDir()
    for (const file of files) {
      mkdirSync(join(dir, file, '..'), { recursive: true })
      writeFileSync(join(dir, file), `${file}\n`)
    }
    return dir
  }
  /** The calls as the stub's setupCalls builds them, cut down to what the check reads. */
  function calls(edit: { guide?: (body: Record<string, any>) => void, fleet?: (body: Record<string, any>) => void } = {}) {
    const guide: Record<string, any> = { body: GUIDE, sources: ['docs/worktree-guide.md', 'bin/slot.ts'], verified: true, author: 'jstab jticket-setup' }
    const fleet: Record<string, any> = {
      state: ['node_modules/.bin/tsx', 'bin/fleet.ts', 'state'],
      run: ['node_modules/.bin/tsx', 'bin/fleet.ts', 'run', '{env}', '{action}', '{params}'],
      locks: ['node', 'bin/fleet-locks.mjs'],
      sources: ['app.json', 'bin/fleet-locks.mjs', 'bin/fleet.ts'],
      verified: true,
    }
    edit.guide?.(guide)
    edit.fleet?.(fleet)
    return [
      { step: 'codebase', method: 'POST', path: '/api/repos', body: { path: '/x' } },
      { step: 'worktree guide', method: 'PUT', path: '/api/repos/worktree?repo=x', body: guide },
      { step: 'Fleet record', method: 'PUT', path: '/api/fleet/record?repo=x', body: fleet },
    ]
  }
  const ran = (stdout: string, over: Partial<{ status: number | null, stderr: string, error: string }> = {}) =>
    ({ argv: SETUP_CALLS_ARGV, status: 0, stdout, stderr: '', ...over })

  it('finds nothing wrong with a guide whose "Project variables" section names the slot variable, and sources the app holds', () => {
    expect(setupProblems(calls(), app())).toEqual([])
  })

  it('fails when the guide or the Fleet record lists a source the app has no file at', () => {
    const dir = app(['docs/worktree-guide.md', 'bin/fleet.ts', 'app.json'])
    expect(setupProblems(calls(), dir)).toEqual([
      'the guide lists bin/slot.ts as a source, and the app has no such file (or cannot read it)',
      'the Fleet record lists bin/fleet-locks.mjs as a source, and the app has no such file (or cannot read it)',
    ])
    // A directory is no file either: jTicket hashes it as it does a missing one.
    expect(setupProblems(calls({ guide: (g) => { g.sources.push('bin') } }), app())).toEqual(['the guide lists bin as a source, and the app has no such file (or cannot read it)'])
  })

  it('fails when the "Project variables" heading is reworded, though guideSlotVar still finds the name in the whole guide', () => {
    const reworded = calls({ guide: (g) => { g.body = g.body.replace('## Project variables', '## The project\'s settings') } })
    expect(setupProblems(reworded, app())).toEqual([
      'the guide has no "Project variables" heading jTicket\'s guideVarsSection finds: jTicket reads the slot variable off the whole guide instead',
    ])
    // Any heading level or wording that still names it is the section.
    expect(setupProblems(calls({ guide: (g) => { g.body = g.body.replace('## Project variables', '### The project variables') } }), app())).toEqual([])
  })

  it('fails unless guideSlotVar answers slot_environment, from the section', () => {
    const renamed = calls({ guide: (g) => { g.body = g.body.replace(`\`${SLOT_VAR}\``, '`slot_env`') } })
    expect(setupProblems(renamed, app())).toEqual([
      'jTicket\'s guideSlotVar reads `slot_env` off the guide, not `slot_environment`',
      'the guide\'s "Project variables" section names `slot_env`, not `slot_environment`',
    ])
    const gone = calls({ guide: (g) => { g.body = g.body.replace(`\`${SLOT_VAR}\``, 'slot_environment') } })
    expect(setupProblems(gone, app())).toEqual([
      'jTicket\'s guideSlotVar reads no slot variable off the guide, not `slot_environment`',
      'the guide\'s "Project variables" section names no slot variable, not `slot_environment`',
    ])
    // Named only outside the section: the whole guide answers, the section does not.
    const outside = calls({ guide: (g) => { g.body = g.body.replace(`\`${SLOT_VAR}\``, 'it').replace('## The three forms', `## The three forms\n\nSee \`${SLOT_VAR}\`.`) } })
    expect(setupProblems(outside, app())).toEqual(['the guide\'s "Project variables" section names no slot variable, not `slot_environment`'])
  })

  it('fails when jTicket\'s buildGuide or buildFleetRecord refuses what the app sends, or it sends neither', () => {
    expect(setupProblems(calls({ guide: (g) => { g.body = '' } }), app())).toEqual([expect.stringMatching(/^jTicket's buildGuide refuses the guide: body is required/)])
    expect(setupProblems(calls({ fleet: (f) => { f.sources = ['../outside'] } }), app())).toEqual([expect.stringMatching(/^jTicket's buildFleetRecord refuses the Fleet record: source is not a file inside the repo/)])
    expect(setupProblems(calls({ fleet: (f) => { delete f.state } }), app())).toEqual([expect.stringMatching(/^jTicket's buildFleetRecord refuses the Fleet record/)])
    expect(setupProblems(calls().slice(0, 1), app())).toEqual(['jticket-setup sends no worktree guide', 'jticket-setup sends no Fleet record'])
  })

  it('fails when the Fleet record\'s state or locks command is not the one the fleet check runs', () => {
    // The fixture's record is the one the check runs, so the commands are held to the record, not to a comment.
    expect(calls()[2]!.body.state).toEqual([...FLEET_STATE_ARGV])
    expect(calls()[2]!.body.locks).toEqual([...FLEET_LOCKS_ARGV])
    expect(setupProblems(calls({ fleet: (f) => { f.state = ['./app', 'fleet', 'state'] } }), app())).toEqual([
      'the Fleet record\'s state command is `./app fleet state`, and the fleet check runs `node_modules/.bin/tsx bin/fleet.ts state`',
    ])
    expect(setupProblems(calls({ fleet: (f) => { f.locks = ['node', 'bin/locks.mjs'] } }), app())).toEqual([
      'the Fleet record\'s locks command is `node bin/locks.mjs`, and the fleet check runs `node bin/fleet-locks.mjs`',
    ])
    // One argument more or fewer is another command too.
    expect(setupProblems(calls({ fleet: (f) => { f.state = [...f.state, '--json'] } }), app())).toEqual([
      expect.stringMatching(/^the Fleet record's state command is `node_modules\/\.bin\/tsx bin\/fleet\.ts state --json`/),
    ])
    // No locks command is a record jTicket accepts ("none watched"), and not the one the fleet check runs.
    expect(setupProblems(calls({ fleet: (f) => { f.locks = [] } }), app())).toEqual([
      'the Fleet record\'s locks command is ``, and the fleet check runs `node bin/fleet-locks.mjs`',
    ])
  })

  it('reads the calls off the app\'s `jticket-setup --print`, and fails when it fails or prints something else', () => {
    expect(setupCallsOf(ran(JSON.stringify(calls())))).toEqual({ ok: true, value: calls() })
    expect(setupCallsOf(ran(`${JSON.stringify(calls())}\n`))).toEqual({ ok: true, value: calls() })
    expect(setupCallsOf(ran('', { status: 1, stderr: 'jticket-setup: no worktree guide at docs/worktree-guide.md' }))).toEqual({ ok: false, error: '`node_modules/.bin/tsx bin/jticket-setup.ts --print` exited 1: jticket-setup: no worktree guide at docs/worktree-guide.md' })
    expect(setupCallsOf(ran('', { status: null, error: 'spawn ENOENT' }))).toEqual({ ok: false, error: expect.stringMatching(/could not run \(spawn ENOENT\)/) })
    expect(setupCallsOf(ran('a banner'))).toEqual({ ok: false, error: expect.stringMatching(/printed no JSON/) })
    expect(setupCallsOf(ran('{"calls": []}'))).toEqual({ ok: false, error: expect.stringMatching(/printed no list of calls/) })
  })

  it('runs the app\'s own command, with tsx from the app\'s root as the Fleet record\'s commands are, and asks it only to print', () => {
    // A command and its output, as the fleet check rests on: no module of the app is imported, and no source text of it is read.
    expect(SETUP_CALLS_ARGV).toEqual(['node_modules/.bin/tsx', 'bin/jticket-setup.ts', '--print'])
    expect(SETUP_CALLS_ARGV.slice(0, 2)).toEqual([FLEET_STATE_ARGV[0], 'bin/jticket-setup.ts'])
  })

  it('runs as jTicket\'s reader of the app would: the command, run from the app\'s root with --print, and its stdout read', () => {
    const dir = app()
    mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true })
    // pnpm's shim runs `$basedir/../tsx/dist/cli.mjs`: the package goes beside it.
    symlinkSync(join(JTICKET, 'node_modules', '.bin', 'tsx'), join(dir, 'node_modules', '.bin', 'tsx'))
    symlinkSync(realpathSync(join(JTICKET, 'node_modules', 'tsx')), join(dir, 'node_modules', 'tsx'))
    // An app's command, wherever it keeps what builds the calls: with --print it prints them, a line of JSON, and without it this one fails.
    writeFileSync(join(dir, 'bin', 'jticket-setup.ts'), [
      `const calls: unknown[] = [{ step: 'worktree guide', method: 'PUT', path: '/x', body: { root: process.cwd(), args: process.argv.slice(2) } }]`,
      `if (process.argv[2] !== '--print') process.exit(3)`,
      `process.stdout.write(JSON.stringify(calls) + '\\n')`,
      '',
    ].join('\n'))
    const read = setupCallsOf(runArgv(SETUP_CALLS_ARGV, dir, SETUP_CALLS_TIMEOUT_MS))
    expect(read.ok ? read.value : read.error).toEqual([{ step: 'worktree guide', method: 'PUT', path: '/x', body: { root: realpathSync(dir), args: ['--print'] } }])
    // The same command without the flag is not what the check runs: it would send.
    expect(setupCallsOf(runArgv(SETUP_CALLS_ARGV.slice(0, 2), dir, SETUP_CALLS_TIMEOUT_MS))).toEqual({ ok: false, error: expect.stringMatching(/exited 3/) })
  }, 60_000)
})

describe('the commit', () => {
  const git = (cwd: string, args: string[]) => run('git', args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x' } })
  async function repo(...messages: string[]) {
    const dir = tempDir('jstub-commit-')
    await git(dir, ['init', '-q', '-b', 'main'])
    for (const message of messages) await git(dir, ['commit', '-q', '--allow-empty', '-m', message])
    return dir
  }
  const MADE = 'Make jstabc123 from jStub\n\nMade by `jsuite stub new` from jSuite commit 1234abcd.\nSmoke test before this commit: the app\'s whole gate, `./jstabc123 verification-sweep --all`.'

  it('reads the wizard\'s commit off the app: one, naming the jSuite commit, and no remote', async () => {
    const dir = await repo(MADE)
    const history = appHistory(dir)
    expect(history.commits).toHaveLength(1)
    expect(history.message).toBe(MADE)
    expect(firstCommitProblems(history, '1234abcd')).toEqual([])
    expect(appCommitted(0, history)).toBe(true)
    expect(appCommitted(1, history)).toBe(false)
  })

  it('reads the files the commit holds, and the copy of stub/ it should hold, renamed for the app', async () => {
    const checkout = await repo()
    mkdirSync(join(checkout, 'stub', 'bin'), { recursive: true })
    for (const [file, body] of [['stub/stubapp', 'x'], ['stub/bin/Stubapp-STUBAPP.ts', 'y'], ['stub/.gitignore', 'out\n'], ['stub/out', 'ignored']] as const) writeFileSync(join(checkout, file), body)
    await git(checkout, ['add', 'stub/stubapp'])
    expect(stubFilesFor(checkout, 'jstabc123')).toEqual(['.gitignore', 'bin/Jstabc123-JSTABC123.ts', 'jstabc123'])

    const app = await repo()
    writeFileSync(join(app, 'jstabc123'), 'x')
    await git(app, ['add', '-A'])
    await git(app, ['commit', '-q', '-m', MADE])
    writeFileSync(join(app, 'written-later'), 'z')
    expect(appHistory(app).files).toEqual(['jstabc123'])
  })

  it('names what is wrong: no commit, another jSuite commit, a second commit, a remote', async () => {
    const none = appHistory(await repo())
    expect(appCommitted(0, none)).toBe(false)
    expect(firstCommitProblems(none, '1234abcd')).toEqual(['the app has 0 commits, not the wizard\'s one', 'the first commit\'s message does not name jSuite commit 1234abcd: ""'])
    expect(firstCommitProblems(appHistory(await repo(MADE)), 'ffff')).toEqual([expect.stringMatching(/does not name jSuite commit ffff/)])
    expect(firstCommitProblems(appHistory(await repo('jstub-test: the app as made', MADE)), '1234abcd')).toEqual(['the app has 2 commits, not the wizard\'s one'])
    const pushed = await repo(MADE)
    await git(pushed, ['remote', 'add', 'origin', 'https://example.invalid/x.git'])
    expect(firstCommitProblems(appHistory(pushed), '1234abcd')).toEqual(['the app has remotes: origin'])
  })
})

describe('the lock', () => {
  const alive = (...pids: number[]) => (h: LockHolder) => pids.includes(h.pid)

  it('lets one run hold it at a time', () => {
    const root = tempDir()
    expect(acquireLock(root, 111, alive())).toEqual({ ok: true, tookOver: null })
    const second = acquireLock(root, 222, alive(111))
    expect(second.ok).toBe(false)
    expect(second.ok === false && second.holder.pid).toBe(111)
  })

  it('takes over a lock whose run is gone', () => {
    const root = tempDir()
    acquireLock(root, 111, alive())
    const res = acquireLock(root, 222, alive())
    expect(res.ok && res.tookOver?.pid).toBe(111)
    expect(acquireLock(root, 333, alive(222)).ok).toBe(false)
  })

  it('reads a pid now held by a process that started later as gone', () => {
    expect(holderAlive({ pid: process.pid, startedAt: '', processStart: processStart(process.pid) })).toBe(true)
    expect(holderAlive({ pid: process.pid, startedAt: '', processStart: 'Mon Jan  1 00:00:00 2001' })).toBe(false)
    expect(holderAlive({ pid: 0, startedAt: '' })).toBe(false)
  })

  it('leaves a lock another run took between its read and its move', () => {
    const root = tempDir()
    acquireLock(root, 111, alive())
    // While run 222 judges 111's lock stale, run 333 takes the lock over first.
    const res = acquireLock(root, 222, (h) => {
      if (h.pid === 111) {
        rmSync(lockPath(root))
        expect(acquireLock(root, 333, alive()).ok).toBe(true)
      }
      return false
    })
    expect(res.ok).toBe(false)
    expect(res.ok === false && res.holder.pid).toBe(333)
    expect(JSON.parse(readFileSync(lockPath(root), 'utf8')).pid).toBe(333)
  })

  it('is let go only by the run that holds it', () => {
    const root = tempDir()
    acquireLock(root, 111, alive())
    releaseLock(root, 222)
    expect(acquireLock(root, 333, alive(111)).ok).toBe(false)
    releaseLock(root, 111)
    expect(acquireLock(root, 333, alive(111)).ok).toBe(true)
  })
})

describe('removing an app', () => {
  it('removes its folder, its record and every Docker project named after it, volumes and all', () => {
    const root = tempDir()
    mkdirSync(join(root, 'jstabc', 'server'), { recursive: true })
    writeRecord(root, { name: 'jstabc', madeAt: '' })
    const fake = fakeDocker(['jstabc', 'jstabc-slot-1', 'jstabc-wt-x'])
    const res = removeApp(root, 'jstabc', fake.docker)
    expect(res.projects.map((p) => p.project)).toEqual(['jstabc', 'jstabc-slot-1', 'jstabc-wt-x'])
    expect(res.projects.every((p) => p.volumes === 1 && p.containers === 1 && p.images === 1 && p.networks === 1)).toBe(true)
    expect(fake.left()).toEqual([])
    expect(existsSync(join(root, 'jstabc'))).toBe(false)
    expect(readRecords(root)).toEqual([])
    expect(remainsOf(root, 'jstabc', fake.docker)).toEqual({ folder: false, projects: [] })
  })

  it('touches no other project, nor any folder but its own', () => {
    const root = tempDir()
    for (const dir of ['jstabc', 'jstabcd', 'other']) mkdirSync(join(root, dir))
    writeRecord(root, { name: 'jstabc', madeAt: '' })
    const fake = fakeDocker(['jstabc', 'jstabcd', 'jstabcd-slot-1', 'tnt', 'tnt-wt-jstabc', 'jsuite'])
    removeApp(root, 'jstabc', fake.docker)
    expect(fake.left()).toEqual(['jstabcd', 'jstabcd-slot-1', 'jsuite', 'tnt', 'tnt-wt-jstabc'])
    expect(existsSync(join(root, 'jstabcd'))).toBe(true)
    expect(existsSync(join(root, 'other'))).toBe(true)
    // Every removal named one of jstabc's own objects.
    const removals = fake.calls.filter((c) => c.includes('rm'))
    expect(removals.flatMap((c) => c.filter((a) => /^(container|image|volume|network)-/.test(a)))).toEqual([
      'container-jstabc', 'image-jstabc', 'volume-jstabc', 'network-jstabc',
    ])
  })

  /** An app's folder with a runner that logs what it was asked and exits `status`, an install's tsx, and these entries under `.worktrees/`. */
  function appWithRunner(root: string, { status = 0, tsx = true, worktrees = ['slot-1'] }: { status?: number, tsx?: boolean, worktrees?: string[] } = {}) {
    const dir = join(root, 'jstabc')
    const asked = join(root, 'asked.log')
    mkdirSync(dir, { recursive: true })
    // By then the app has stopped the slot's dev server and removed its pid file, as `slot destroy` does.
    writeFileSync(join(dir, 'jstabc'), `#!/bin/sh\necho "$PWD: $*" >> '${asked}'\nrm -rf .worktrees/.slots\nexit ${status}\n`)
    chmodSync(join(dir, 'jstabc'), 0o755)
    if (tsx) {
      mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true })
      writeFileSync(join(dir, 'node_modules', '.bin', 'tsx'), '')
    }
    for (const entry of worktrees) mkdirSync(join(dir, '.worktrees', entry), { recursive: true })
    writeRecord(root, { name: 'jstabc', madeAt: '' })
    const lines = () => (existsSync(asked) ? readFileSync(asked, 'utf8').trim().split('\n') : [])
    return { dir, real: realpathSync(dir), lines }
  }

  it('asks the app to destroy each slot it holds first, with its own `slot destroy <n> --yes --force`, from its root', () => {
    const root = tempDir()
    const app = appWithRunner(root, { worktrees: ['slot-3', 'slot-1', 'slot-x', 'tick-7', '.slots'] })
    writeFileSync(join(app.dir, '.worktrees', 'slot-2'), 'a file, no slot')
    // A pid file the app's own teardown removes: the fallback has nothing left to stop.
    mkdirSync(join(app.dir, SLOT_STATE_DIR, 'slot-1'), { recursive: true })
    writeFileSync(join(app.dir, SLOT_STATE_DIR, 'slot-1', DEV_PID_FILE), `${process.pid}\n`)
    const fake = fakeDocker(['jstabc'])
    const res = removeApp(root, 'jstabc', fake.docker)
    expect(app.lines()).toEqual([`${app.real}: slot destroy 1 --yes --force`, `${app.real}: slot destroy 3 --yes --force`])
    expect(res.slots).toEqual([{ slot: 1, status: 0 }, { slot: 3, status: 0 }])
    expect(res.servers).toEqual({ stopped: [], survived: [] })
    expect(res.projects.map((p) => p.project)).toEqual(['jstabc'])
    expect(existsSync(app.dir)).toBe(false)
    expect(readRecords(root)).toEqual([])
    expect(SLOT_DESTROY_TIMEOUT_MS).toBe(5 * 60_000)
  })

  it('removes the image a slot leaves behind when the app destroyed the slot itself, and no other app\'s', () => {
    const root = tempDir()
    const app = appWithRunner(root)
    // The app's `slot destroy` took the slot's containers, volumes and network, and kept the image it built.
    const fake = fakeDocker(['jstabc', 'tnt'], { images: ['jstabc-slot-1', 'jstabcd-slot-1', 'tnt-slot-1'] })
    expect([...composeProjects(fake.docker)].sort()).toEqual(['jstabc', 'tnt'])
    expect([...imageProjects(fake.docker)].sort()).toEqual(['jstabc', 'jstabc-slot-1', 'jstabcd-slot-1', 'tnt', 'tnt-slot-1'])
    expect(appProjectsLeft('jstabc', fake.docker)).toEqual(['jstabc', 'jstabc-slot-1'])
    expect(remainsOf(root, 'jstabc', fake.docker).projects).toEqual(['jstabc', 'jstabc-slot-1'])

    const res = removeApp(root, 'jstabc', fake.docker)
    expect(res.slots).toEqual([{ slot: 1, status: 0 }])
    expect(res.projects).toEqual([
      { project: 'jstabc', containers: 1, images: 1, volumes: 1, networks: 1 },
      { project: 'jstabc-slot-1', containers: 0, images: 1, volumes: 0, networks: 0 },
    ])
    expect(fake.left()).toEqual(['jstabcd-slot-1', 'tnt', 'tnt-slot-1'])
    expect(remainsOf(root, 'jstabc', fake.docker)).toEqual({ folder: false, projects: [] })
    expect(existsSync(app.dir)).toBe(false)
    expect(removalLine(res)).toBe('removed jstabc: its folder and jstabc (1 volume, 1 image), jstabc-slot-1 (0 volumes, 1 image), after its own `slot destroy` of slot 1 (exit 0)')
    // No image on the machine with a compose label: nothing is inspected.
    const none = fakeDocker([])
    expect(imageProjects(none.docker)).toEqual(new Set())
    expect(none.calls.some((c) => c.includes('inspect'))).toBe(false)
  })

  it('says in one line what a removal took: each project, each slot the app destroyed with its exit, the dev servers left to stop', () => {
    const removed = (over: Partial<ReturnType<typeof removeApp>>) => removalLine({ name: 'jstabc', slots: [], servers: { stopped: [], survived: [] }, projects: [], dockerDown: false, ...over })
    expect(removed({})).toBe('removed jstabc: its folder')
    expect(removed({ projects: [{ project: 'jstabc', containers: 4, images: 1, volumes: 4, networks: 1 }] })).toBe('removed jstabc: its folder and jstabc (4 volumes, 1 image)')
    expect(removed({ slots: [{ slot: 1, status: 1 }, { slot: 2, status: null }], servers: { stopped: [41, 42], survived: [] } }))
      .toBe('removed jstabc: its folder, after its own `slot destroy` of slot 1 (exit 1), slot 2 (exit none), after stopping 2 slot dev server(s) left')
  })

  it('removes the app all the same when its own `slot destroy` fails or runs out of time: what it left goes by label', () => {
    const root = tempDir()
    const failing = appWithRunner(root, { status: 1 })
    const fake = fakeDocker(['jstabc', 'jstabc-slot-1'])
    const res = removeApp(root, 'jstabc', fake.docker)
    expect(res.slots).toEqual([{ slot: 1, status: 1 }])
    expect(res.projects.map((p) => p.project)).toEqual(['jstabc', 'jstabc-slot-1'])
    expect(fake.left()).toEqual([])
    expect(existsSync(failing.dir)).toBe(false)

    const slow = appWithRunner(root)
    writeFileSync(join(slow.dir, 'jstabc'), '#!/bin/sh\nexec sleep 30\n')
    const started = Date.now()
    expect(destroySlots(slow.dir, 'jstabc', { timeoutMs: 200 })).toEqual([{ slot: 1, status: null }])
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('asks the app nothing when it has no runner or no install yet, when it holds no slot, or when Docker does not answer', () => {
    const root = tempDir()
    // Cut short before its install: the runner is there, and nothing to run it with.
    const early = appWithRunner(root, { tsx: false })
    expect(destroySlots(early.dir, 'jstabc')).toEqual([])
    rmSync(early.dir, { recursive: true })
    const noSlot = appWithRunner(root, { worktrees: ['tick-7', '.slots'] })
    expect(destroySlots(noSlot.dir, 'jstabc')).toEqual([])
    rmSync(join(noSlot.dir, '.worktrees'), { recursive: true })
    expect(destroySlots(noSlot.dir, 'jstabc')).toEqual([])
    rmSync(noSlot.dir, { recursive: true })
    // No runner at all: only the folder.
    mkdirSync(join(root, 'jstabc', '.worktrees', 'slot-1'), { recursive: true })
    expect(destroySlots(join(root, 'jstabc'), 'jstabc')).toEqual([])
    rmSync(join(root, 'jstabc'), { recursive: true })

    const down = appWithRunner(root)
    const res = removeApp(root, 'jstabc', fakeDocker([], { down: true }).docker)
    expect(res).toMatchObject({ slots: [], dockerDown: true })
    expect(down.lines()).toEqual([])
    expect(() => destroySlots(root, '../x')).toThrow(/refusing/)
  })

  it('stops what is left of its slots\' dev servers, for an app with no runner to ask: each the process group its pid file names, and nothing a pid file names that is not the slot\'s', async () => {
    const root = tempDir()
    const dir = join(root, 'jstabc')
    /** Starts `script` as `slot dev-start` leaves a server: detached, leading a group, started by a command that has exited since. */
    const detached = async (script: string) => {
      const started = await run(process.execPath, ['-e', `const c = require('node:child_process').spawn('sh', ['-c', ${JSON.stringify(script)}], { detached: true, stdio: 'ignore' }); c.unref(); console.log(c.pid)`])
      return Number(started.stdout.trim())
    }
    // pnpm dev, with a child of its own.
    const server = await detached('sleep 300 & wait')
    // pnpm gone, nuxt left behind in the group it led.
    const orphaned = await detached('sleep 300 & exit 0')
    // A pid handed to a later process, which leads a group of its own.
    const reused = await detached('sleep 300 & wait')
    // A pid naming a process that leads no group of its own.
    const stranger = spawn('sleep', ['300'], { stdio: 'ignore' })
    const groups = [server, orphaned, reused]
    try {
      const files = [server, orphaned, reused, stranger.pid!].map((pid, i) => {
        const file = join(dir, SLOT_STATE_DIR, `slot-${i + 1}`, DEV_PID_FILE)
        mkdirSync(join(file, '..'), { recursive: true })
        writeFileSync(file, `${pid}\n`)
        return file
      })
      // Its file was written an hour before the process now holding the pid started.
      const anHourAgo = new Date(Date.now() - 3_600_000)
      utimesSync(files[2]!, anHourAgo, anHourAgo)
      writeFileSync(join(dir, SLOT_STATE_DIR, 'notes.txt'), '')
      expect(slotServerPids(dir).map((s) => s.pid).sort()).toEqual([server, orphaned, reused, stranger.pid].sort())
      // Give each shell the moment it takes to start its sleep, and the orphan's to exit.
      await new Promise((r) => setTimeout(r, 300))
      expect(() => process.kill(orphaned, 0)).toThrow()
      writeRecord(root, { name: 'jstabc', madeAt: '' })
      const fake = fakeDocker(['jstabc-slot-1'])
      const res = removeApp(root, 'jstabc', fake.docker, { graceMs: 2_000 })
      // No runner in this app's folder: nothing was asked of it, and the pid sweep did the stopping.
      expect(res.slots).toEqual([])
      expect(res.servers).toEqual({ stopped: [server, orphaned], survived: [] })
      for (const pgid of [server, orphaned]) expect(() => process.kill(-pgid, 0), String(pgid)).toThrow()
      expect(() => process.kill(-reused, 0)).not.toThrow()
      expect(pidAlive(stranger.pid!)).toBe(true)
      expect(res.projects.map((p) => p.project)).toEqual(['jstabc-slot-1'])
      expect(existsSync(dir)).toBe(false)
    } finally {
      for (const kill of [...groups.map((g) => () => process.kill(-g, 'SIGKILL')), () => stranger.kill('SIGKILL')]) {
        try {
          kill()
        } catch {}
      }
    }
  })

  it('refuses a name that could reach outside the root', () => {
    const root = tempDir()
    const fake = fakeDocker([])
    for (const name of ['..', '../x', 'a/b', 'brain-app', '', 'Upper', '.jstub-test'])
      expect(() => removeApp(root, name, fake.docker), name).toThrow(/refusing/)
    expect(() => appDir(root, '/etc')).toThrow(/refusing/)
    expect(fake.calls).toEqual([])
  })

  it('keeps the record while Docker does not answer, so the next run finishes the job', () => {
    const root = tempDir()
    mkdirSync(join(root, 'jstabc'))
    writeRecord(root, { name: 'jstabc', madeAt: '' })
    const res = removeApp(root, 'jstabc', fakeDocker([], { down: true }).docker)
    expect(res.dockerDown).toBe(true)
    expect(readRecords(root).map((r) => r.name)).toEqual(['jstabc'])
  })
})

describe('a crashed run’s leftover', () => {
  it('is removed at the start of the next run; kept apps and folders the test did not make are left alone', () => {
    const root = tempDir()
    for (const dir of ['jstcrash', 'jstkept', 'mine']) mkdirSync(join(root, dir))
    writeRecord(root, { name: 'jstcrash', madeAt: '' })
    writeRecord(root, { name: 'jstkept', madeAt: '' })
    markKept(root, 'jstkept', new Date('2026-12-22T00:00:00Z'))
    // A crash after the folder went but before the projects did is still found by its record.
    writeRecord(root, { name: 'jstgone', madeAt: '' })
    const fake = fakeDocker(['jstcrash', 'jstkept', 'jstgone-slot-1'])

    const sweep = sweepLeftovers(root, fake.docker)

    expect(sweep.removed.map((r) => r.name)).toEqual(['jstcrash', 'jstgone'])
    expect(sweep.kept).toEqual([{ name: 'jstkept', madeAt: '', keptAt: '2026-12-22T00:00:00.000Z' }])
    expect(sweep.unknown).toEqual(['mine'])
    expect(fake.left()).toEqual(['jstkept'])
    expect(existsSync(join(root, 'jstcrash'))).toBe(false)
    expect(existsSync(join(root, 'jstkept'))).toBe(true)
    expect(existsSync(join(root, 'mine'))).toBe(true)
    expect(readRecords(root).map((r) => r.name)).toEqual(['jstkept'])
  })

  it('a kept app keeps its record while anything of it is left, and loses it once it was removed by hand', () => {
    const root = tempDir()
    writeRecord(root, { name: 'jstkept', madeAt: '' })
    markKept(root, 'jstkept')
    // Its folder went by hand, its project did not: still kept, still listed, still untouched.
    const fake = fakeDocker(['jstkept'])
    expect(sweepLeftovers(root, fake.docker).kept.map((r) => r.name)).toEqual(['jstkept'])
    expect(fake.left()).toEqual(['jstkept'])
    // Both gone: the record goes too.
    expect(sweepLeftovers(root, fakeDocker([]).docker)).toMatchObject({ removed: [], kept: [] })
    expect(readRecords(root)).toEqual([])
  })
})

describe('the wizard, cut short', () => {
  const FAKE_WIZARD = join(__dirname, 'fixtures', 'fake-wizard.mjs')

  /** Starts the stand-in wizard and waits until its "install" child is running; returns both. */
  async function wizardInInstall(dir: string, { ignoreTerm = false } = {}) {
    const pidFile = join(dir, 'install.pid')
    const wizard = startWizard(process.execPath, [FAKE_WIZARD, pidFile, join(dir, 'up.ran'), ignoreTerm ? '1' : '0'], {
      cwd: dir,
      log: join(dir, 'wizard.log'),
    })
    const deadline = Date.now() + 10_000
    while (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8')) {
      if (Date.now() > deadline) throw new Error('the stand-in wizard never started its install')
      await new Promise((r) => setTimeout(r, 25))
    }
    return { wizard, install: Number(readFileSync(pidFile, 'utf8')) }
  }
  const stopped: Wizard[] = []
  afterEach(async () => {
    for (const w of stopped.splice(0)) await stopWizard(w, { graceMs: 200 })
  })

  it('reads every process under the wizard from ps’s table, and no other', () => {
    const table = ['  1     0', ' 10     1', ' 11    10', ' 12    11', ' 13    10', ' 20     1', ' 21    20', 'garbage'].join('\n')
    expect(descendants(10, table)).toEqual([11, 13, 12])
    expect(descendants(20, table)).toEqual([21])
    expect(descendants(99, table)).toEqual([])
  })

  it('is stopped with everything it started, before it moves on to its next step', async () => {
    const dir = tempDir()
    const { wizard, install } = await wizardInInstall(dir)
    stopped.push(wizard)
    const res = await stopWizard(wizard, { graceMs: 5_000 })
    expect(res.stopped).toBe(true)
    expect(res.tree).toEqual(expect.arrayContaining([wizard.pid, install]))
    expect(res.killed).toEqual([])
    expect(res.survived).toEqual([])
    expect(pidAlive(wizard.pid)).toBe(false)
    expect(pidAlive(install)).toBe(false)
    // Its output closed once the install was gone, and the "up" never ran.
    expect((await wizard.done).output).toContain('→ install')
    expect(existsSync(join(dir, 'up.ran'))).toBe(false)
  })

  it('sends SIGKILL to what outlives SIGTERM', async () => {
    const dir = tempDir()
    const { wizard, install } = await wizardInInstall(dir, { ignoreTerm: true })
    stopped.push(wizard)
    const res = await stopWizard(wizard, { graceMs: 500 })
    expect(res.killed).toEqual([install])
    expect(pidAlive(install)).toBe(false)
    expect(existsSync(join(dir, 'up.ran'))).toBe(false)
  })

  it('is only waited for once it has exited', async () => {
    const dir = tempDir()
    const wizard = startWizard(process.execPath, ['-e', 'process.stdout.write("Made it\\n")'], { cwd: dir, log: join(dir, 'log') })
    expect(await wizard.done).toEqual({ exit: 0, output: 'Made it\n' })
    expect(await stopWizard(wizard)).toEqual({ stopped: false, tree: [], killed: [], survived: [] })
  })

  it('ends the run: stops the wizard, then removes the app, its projects and volumes, then lets the lock go', async () => {
    const root = tempDir()
    expect(acquireLock(root).ok).toBe(true)
    writeRecord(root, { name: 'jstabc', madeAt: '' })
    mkdirSync(join(root, 'jstabc'))
    const { wizard, install } = await wizardInInstall(root)
    stopped.push(wizard)
    const fake = fakeDocker(['jstabc', 'jstabc-slot-1'])
    // What was true when the removal first reached Docker.
    let atRemoval: { wizard: boolean, install: boolean, locked: boolean } | null = null
    const docker: Docker = (args) => {
      atRemoval ??= { wizard: pidAlive(wizard.pid), install: pidAlive(install), locked: existsSync(lockPath(root)) }
      return fake.docker(args)
    }
    const end = await endRun(root, { name: 'jstabc', wizard }, { docker, graceMs: 5_000, settleMs: 0 })
    expect(end).toMatchObject({ name: 'jstabc', cutShort: true, kept: false })
    expect(atRemoval).toEqual({ wizard: false, install: false, locked: true })
    expect(fake.left()).toEqual([])
    expect(existsSync(join(root, 'jstabc'))).toBe(false)
    expect(readRecords(root)).toEqual([])
    expect(existsSync(lockPath(root))).toBe(false)
    expect(existsSync(join(root, 'up.ran'))).toBe(false)
  })

  it('removes an app cut short even under --keep, and keeps one its wizard finished', async () => {
    const root = tempDir()
    acquireLock(root)
    writeRecord(root, { name: 'jstcut', madeAt: '' })
    const { wizard } = await wizardInInstall(root)
    stopped.push(wizard)
    expect(await endRun(root, { name: 'jstcut', wizard }, { keep: true, docker: fakeDocker([]).docker, graceMs: 5_000, settleMs: 0 }))
      .toMatchObject({ cutShort: true, kept: false })
    expect(readRecords(root)).toEqual([])

    acquireLock(root)
    writeRecord(root, { name: 'jstdone', madeAt: '' })
    const finished = startWizard(process.execPath, ['-e', ''], { cwd: root, log: join(root, 'log') })
    await finished.done
    expect(await endRun(root, { name: 'jstdone', wizard: finished }, { keep: true, docker: fakeDocker([]).docker }))
      .toMatchObject({ cutShort: false, kept: true })
    expect(readRecords(root)[0]).toMatchObject({ name: 'jstdone', keptAt: expect.any(String) })
    expect(existsSync(lockPath(root))).toBe(false)
  })

  it('looks again after a cut-short run’s removal, and removes what Docker made late', async () => {
    const root = tempDir()
    acquireLock(root)
    writeRecord(root, { name: 'jstlate', madeAt: '' })
    const { wizard } = await wizardInInstall(root)
    stopped.push(wizard)
    // A create the killed compose had already asked for lands after the first removal.
    const fake = fakeDocker(['jstlate', 'jstlate-slot-1'])
    let removed = false
    const docker: Docker = (args) => {
      if (args[0] === 'rm') removed = true
      const res = fake.docker(args)
      return removed ? res : { ...res, stdout: res.stdout.split('\n').filter((l) => !l.includes('jstlate-slot-1')).join('\n') }
    }
    const end = await endRun(root, { name: 'jstlate', wizard }, { docker, graceMs: 5_000, settleMs: 0 })
    expect(end.removed?.projects.map((p) => p.project)).toEqual(['jstlate', 'jstlate-slot-1'])
    expect(fake.left()).toEqual([])
    expect(existsSync(lockPath(root))).toBe(false)
  })

  it('marks nothing kept when the wizard never started', async () => {
    const root = tempDir()
    acquireLock(root)
    writeRecord(root, { name: 'jstnone', madeAt: '' })
    expect(await endRun(root, { name: 'jstnone', wizard: null }, { keep: true, docker: fakeDocker([]).docker }))
      .toMatchObject({ kept: false, removed: { name: 'jstnone' } })
    expect(readRecords(root)).toEqual([])
  })

  it('keeps the lock with `release: false`, for the app the run makes next', async () => {
    const root = tempDir()
    acquireLock(root)
    writeRecord(root, { name: 'jstnext', madeAt: '' })
    expect(await endRun(root, { name: 'jstnext', wizard: null }, { docker: fakeDocker([]).docker, release: false })).toMatchObject({ removed: { name: 'jstnext' } })
    expect(readRecords(root)).toEqual([])
    expect(existsSync(lockPath(root))).toBe(true)
    await endRun(root, { name: null, wizard: null }, { docker: fakeDocker([]).docker })
    expect(existsSync(lockPath(root))).toBe(false)
  })

  it('lets the lock go when no app was named yet', async () => {
    const root = tempDir()
    acquireLock(root)
    const fake = fakeDocker([])
    expect(await endRun(root, { name: null, wizard: null }, { docker: fake.docker })).toMatchObject({ name: null, removed: null })
    expect(fake.calls).toEqual([])
    expect(existsSync(lockPath(root))).toBe(false)
  })

  it('when beforeAll’s hook timeout fires, afterAll stops the wizard and removes the app before the lock goes', async () => {
    const root = tempDir()
    const res = await run('pnpm', ['exec', 'vitest', 'run', '-c', join(__dirname, 'fixtures', 'hook-timeout', 'vitest.config.ts')], {
      cwd: JTICKET,
      env: { ...process.env, JSTUB_FIXTURE_ROOT: root },
    }).then(
      (r) => ({ code: 0, out: r.stdout + r.stderr }),
      (e: { code: number, stdout: string, stderr: string }) => ({ code: e.code, out: e.stdout + e.stderr }),
    )
    expect(res.code, res.out).not.toBe(0)
    expect(res.out).toMatch(/Hook timed out/)
    const report = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'))
    expect(report).toMatchObject({ cutShort: true, atRemoval: { wizard: false, install: false, locked: true }, left: [] })
    for (const pid of report.tree) expect(pidAlive(pid), `pid ${pid}`).toBe(false)
    expect(existsSync(join(root, 'jstfixture'))).toBe(false)
    expect(readRecords(root)).toEqual([])
    expect(existsSync(lockPath(root))).toBe(false)
    expect(existsSync(join(root, 'up.ran'))).toBe(false)
  }, 60_000)
})

describe('the placeholder', () => {
  it('is found in any form, in file contents and in file and folder names', () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'bin', 'stubapp-things'), { recursive: true })
    writeFileSync(join(dir, 'README.md'), '# Brain\n\nrun ./brain\n')
    writeFileSync(join(dir, 'a.ts'), 'ok\nconst x = "stubapp"\n')
    writeFileSync(join(dir, 'b.env'), 'STUBAPP_NO_HOST_LOCK=1\n')
    writeFileSync(join(dir, 'c.md'), '# Stubapp\n')
    writeFileSync(join(dir, 'd.md'), 'StubApp is still a miss\n')
    writeFileSync(join(dir, 'bin', 'stubapp-things', 'x'), '')
    writeFileSync(join(dir, 'Stubapp.txt'), '')
    expect(placeholderHits(dir)).toEqual([
      'Stubapp.txt (its name)',
      'a.ts:2: const x = "stubapp"',
      'b.env:1: STUBAPP_NO_HOST_LOCK=1',
      'bin/stubapp-things (its name)',
      'c.md:1: # Stubapp',
      'd.md:1: StubApp is still a miss',
    ])
  })

  it('is found in a symlink’s target, and in a nested folder that only shares a build output’s name', () => {
    const dir = tempDir()
    symlinkSync('stubapp.json', join(dir, 'link'))
    mkdirSync(join(dir, 'server', '.data'), { recursive: true })
    writeFileSync(join(dir, 'server', '.data', 'x.md'), 'Stubapp\n')
    expect(placeholderHits(dir)).toEqual(['link -> stubapp.json (its link)', 'server/.data/x.md:1: Stubapp'])
  })

  it('finds nothing in a clean app, and does not read its dependencies or its repo', () => {
    const dir = tempDir()
    for (const skip of ['node_modules/stubapp', '.git', '.nuxt']) mkdirSync(join(dir, skip), { recursive: true })
    writeFileSync(join(dir, '.git', 'config'), 'stubapp')
    writeFileSync(join(dir, '.nuxt', 'x.d.ts'), 'stubapp')
    writeFileSync(join(dir, '.env'), 'POSTGRES_DB=brain\n')
    expect(placeholderHits(dir)).toEqual([])
    writeFileSync(join(dir, '.env'), 'POSTGRES_DB=stubapp\n')
    expect(placeholderHits(dir)).toEqual(['.env:1: POSTGRES_DB=stubapp'])
  })
})

describe('jTicket', () => {
  it('is only read: one GET of its codebases, whose app names it takes from their app.json', async () => {
    const repo = tempDir()
    writeFileSync(join(repo, 'app.json'), '{"name":"brain","portBase":21000}')
    const calls: { url: string, method?: string }[] = []
    const get = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method })
      return new Response(JSON.stringify({ repos: [{ path: repo }, { path: '/nowhere' }] }))
    }) as typeof fetch
    expect(await registeredAppNames('http://localhost:43000/', get)).toEqual(new Set(['brain']))
    expect(calls).toEqual([{ url: 'http://localhost:43000/api/repos', method: 'GET' }])
  })

  it('down reads as null', async () => {
    const get = (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch
    expect(await registeredAppNames('http://localhost:1', get)).toBeNull()
  })
})

describe('the suite', () => {
  const suite = readFileSync(join(__dirname, 'jstub.stub.test.ts'), 'utf8')
  const helpers = readFileSync(join(__dirname, 'stubTest.ts'), 'utf8')

  it('imports nothing from the wizard', () => {
    for (const source of [suite, helpers]) {
      const imports = [...source.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
      expect(imports.length).toBeGreaterThan(0)
      for (const from of imports) expect(from, from).not.toMatch(/bin\/|stub\.mjs/)
    }
  })

  it('drives `jsuite stub new` through its flags', () => {
    expect(suite).toMatch(/join\(CHECKOUT, 'jsuite'\), \['stub', 'new', \.\.\.args\]/)
    expect(suite).toContain('run.wizard = runWizard(wizardArgs(name, dir, level), log)')
    expect(suite).toMatch(/^const start = !!level && wholeStack\(level\)$/m)
  })

  it('starts nothing and commits nothing itself: it reads the wizard\'s commit before any check', () => {
    expect(suite).toMatch(/made = \{ name, dir, log, \.\.\.\(await run\.wizard\.done\) \}\n\s*if \(made\.exit === 0\) history = appHistory\(dir\)\n\}\)/)
    for (const source of [suite, helpers]) expect(source).not.toMatch(/'commit'|'--no-deps'/)
    expect(suite).toContain('firstCommitProblems(history!, JSUITE_SHA)')
  })

  it('runs the slots check after the sweep, from the steps the helpers plan', () => {
    const at = (text: string) => suite.indexOf(text)
    expect(at("describe.runIf(!!level?.checks.includes('slots'))")).toBeGreaterThan(at('describe.runIf(!!level && sweeps(level))'))
    expect(suite).toMatch(/stepOf\(slotSteps\(made!\.name\)\[0\]!\)/)
    expect(suite).toMatch(/http:\/\/localhost:\$\{environmentPort\(portBase\(\), SLOT\)\}\//)
    // What the helpers assume of the slot is held to the app's own account of it, not to the stub's source.
    expect(suite).toContain('slotLayoutProblems(runArgv(slotListArgv(made!.name), made!.dir, SLOT_LIST_TIMEOUT_MS), made!.dir, made!.name, portBase())')
    for (const i of [0, 1, 2]) expect(suite).toContain(`sandbox()[${i}]!`)
  })

  it('runs the fleet check after the slots check, through the helpers, with jTicket\'s own check functions', () => {
    const at = (text: string) => suite.indexOf(text)
    expect(at("describe.runIf(!!level?.checks.includes('fleet'))")).toBeGreaterThan(at("describe.runIf(!!level?.checks.includes('slots'))"))
    expect(suite).toContain('fleetStateOf(runArgv(FLEET_STATE_ARGV, made!.dir, FLEET_STATE_TIMEOUT_MS))')
    expect(suite).toContain('fleetLocksOf(runArgv(FLEET_LOCKS_ARGV, made!.dir, FLEET_LOCKS_TIMEOUT_MS))')
    expect(suite).toContain('fleetPlacesProblems(state.value, made!.dir)')
    expect(suite).toContain('registeredUnder(JTICKET_URL, app!.dir)')
    expect(suite).toMatch(/fleet — [^\n]*\n(?:.*\n)*?.*'registers nothing in the live jTicket[^']*', expectNothingRegistered\)/)
    // The functions are jTicket's, imported, never restated.
    expect(helpers).toMatch(/^import \{ cleanFleetState, parseFleetOutput, type FleetEnvironment \} from '\.\.\/\.\.\/app\/utils\/fleet'$/m)
    expect(helpers).toMatch(/^import \{ cleanFleetLocks, type FleetLock \} from '\.\.\/\.\.\/app\/utils\/fleetLocks'$/m)
    expect(helpers).not.toMatch(/function clean(FleetState|FleetLocks)/)
    // jTicket is only ever read: no write method, no fleet record PUT.
    for (const source of [suite, helpers]) {
      expect(source).not.toMatch(/method: '(POST|PUT|PATCH|DELETE)'/)
      expect(source).not.toContain('/api/fleet')
    }
  })

  it('runs the jticket check after the fleet check, through the helpers, with jTicket\'s own readers', () => {
    const at = (text: string) => suite.indexOf(text)
    expect(at("describe.runIf(!!level?.checks.includes('jticket'))")).toBeGreaterThan(at("describe.runIf(!!level?.checks.includes('fleet'))"))
    expect(suite).toContain('setupCallsOf(runArgv(SETUP_CALLS_ARGV, made!.dir, SETUP_CALLS_TIMEOUT_MS))')
    expect(suite).toContain('setupProblems(calls.value, made!.dir)')
    expect(suite.slice(at("describe.runIf(!!level?.checks.includes('jticket'))"))).toContain(', expectNothingRegistered)')
    expect(helpers).toMatch(/^import \{ guideSlotVar, guideVarsSection \} from '\.\.\/\.\.\/app\/utils\/fleetSlots'$/m)
    expect(helpers).toMatch(/^import \{ buildFleetRecord \} from '\.\.\/\.\.\/server\/utils\/fleet'$/m)
    expect(helpers).toMatch(/^import \{ buildGuide \} from '\.\.\/\.\.\/server\/utils\/worktrees'$/m)
    expect(helpers).not.toMatch(/function (guideSlotVar|guideVarsSection|buildGuide|buildFleetRecord|hashSource)\b/)
  })

  it('makes the Nuxt UI shape last, at the full level, after removing the default app with the lock kept', () => {
    const at = (text: string) => suite.indexOf(text)
    const block = "describe.runIf(!!level && makesNuxtUiShape(level))"
    expect(at(block)).toBeGreaterThan(at("describe.runIf(!!level?.checks.includes('jticket'))"))
    const ui = suite.slice(at(block))
    expect(ui).toMatch(/beforeAll\(async \(\) => \{\n\s*const end = await endRun\(TEST_ROOT, run, \{ keep: KEEP, release: false \}\)/)
    expect(ui).toMatch(/run\.name = name\n\s*writeRecord\(/)
    expect(ui).toContain('run.wizard = runWizard(nuxtUiWizardArgs(name, dir), log)')
    expect(ui).toContain("['→ install: pnpm install --frozen-lockfile']")
    expect(ui).toContain('filesUnlikeStub(CHECKOUT, ui!.dir, ui!.name)).toEqual([...NUXT_UI_FILES])')
  })

  it('reads the app\'s own sweep at the level asked off the wizard\'s smoke test, and fails on the wizard\'s exit code', () => {
    expect(suite).toContain('const line = `→ smoke test: ./${made!.name} ${sweepArgs(level!).join(\' \')}`')
    expect(suite).toMatch(/expect\(made!\.exit, `the wizard exited/)
  })

  it('keeps the app’s name and the wizard where afterAll reaches them, and ends the run with endRun', () => {
    // As hookTimeout.fixture.ts does: set before the wizard is awaited, so a timed-out beforeAll leaves both.
    expect(suite).toMatch(/^const run: StubRun = \{ name: null, wizard: null \}$/m)
    expect(suite).toMatch(/run\.name = name\n\s*writeRecord\(/)
    expect(suite).toMatch(/run\.wizard = runWizard\([^\n]*\)\n\s*made = \{ name, dir, log, \.\.\.\(await run\.wizard\.done\) \}/)
    expect(suite).toMatch(/afterAll\(async \(\) => \{\n\s*if \(!locked\) return\n[^\n]*\n\s*const end = await endRun\(TEST_ROOT, run, \{ keep: KEEP \}\)/)
    expect(suite).not.toMatch(/releaseLock|removeApp\(/)
  })

  it('runs under a config of its own, which `pnpm test` leaves out', async () => {
    const list = async (config: string) =>
      (await run('pnpm', ['exec', 'vitest', 'list', '--filesOnly', '-c', config, 'tests/stub/'], { cwd: JTICKET })).stdout
    const byDefault = await list('vitest.config.ts')
    expect(byDefault).toMatch(/stubTest\.test\.ts/)
    expect(byDefault).not.toMatch(/jstub\.stub\.test\.ts/)
    const own = await list('vitest.stub.config.ts')
    expect(own).toMatch(/jstub\.stub\.test\.ts/)
    expect(own).not.toMatch(/stubTest\.test\.ts/)
    const pkg = JSON.parse(readFileSync(join(JTICKET, 'package.json'), 'utf8'))
    expect(pkg.scripts.test).toBe('vitest run')
    expect(pkg.scripts['test:stub']).toBe('vitest run -c vitest.stub.config.ts')
  }, 60_000)
})

describe('`jsuite stub test`', () => {
  /** Runs `jsuite stub test` with a fake pnpm first on PATH that reports what it was handed. */
  async function stubTest(args: string[]) {
    const bin = tempDir('jstub-fake-pnpm-')
    writeFileSync(
      join(bin, 'pnpm'),
      '#!/bin/sh\necho "args: $*"\necho "keep: [$JSTUB_TEST_KEEP] only: [$JSTUB_TEST_ONLY]"\nexit 3\n',
    )
    chmodSync(join(bin, 'pnpm'), 0o755)
    return run(join(CHECKOUT, 'jsuite'), ['stub', 'test', ...args], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
      .then((r) => ({ code: 0, out: r.stdout + r.stderr }))
      .catch((e: { code: number, stdout: string, stderr: string }) => ({ code: e.code, out: e.stdout + e.stderr }))
  }

  it('runs the suite’s script in apps/jticket, and its exit code is the command’s', async () => {
    const res = await stubTest([])
    expect(res.code).toBe(3)
    expect(res.out).toContain(`args: --dir ${join(CHECKOUT, 'apps', 'jticket')} run test:stub`)
    expect(res.out).toContain('keep: [] only: []')
  })

  it('hands --keep and --only to the suite', async () => {
    expect((await stubTest(['--keep', '--only', 'check,unit'])).out).toContain('keep: [1] only: [check,unit]')
    expect((await stubTest(['--only=be'])).out).toContain('keep: [] only: [be]')
  })

  it('refuses anything else', async () => {
    for (const args of [['--bogus'], ['extra'], ['--only']]) {
      const res = await stubTest(args)
      expect(res.code, args.join(' ')).toBe(1)
      expect(res.out).not.toContain('args:')
    }
  })
})
