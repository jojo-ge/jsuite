import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, matchesGlob, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COMPANION_SPECS, companionsOf } from '../../../bin/lib/companion-specs.mjs'
import { APP, OWNERSHIP, SPEC_RUNNERS, STUB_TEST_PATHS } from '../../../bin/lib/verify-lists.mjs'
import { tipVerifyInstruction } from '../server/utils/autoLoop'
import unitConfig from '../vitest.config'
import e2eConfig from '../vitest.e2e.config'
import stubConfig from '../vitest.stub.config'

// `./jsuite verify`, the one gate (TICK-1856). The companion table is checked
// as data; the command itself runs for real, from the launcher down, in a
// throwaway repo whose `pnpm` is a script that notes how it was called.

const ROOT = join(__dirname, '..', '..', '..')
const STUB_NEW = 'tests/stubNew.test.ts'
const SUITE_DOCS = 'tests/suiteDocs.test.ts'
const SUITE_WIRING = 'tests/suiteWiring.test.ts'

/** A path of the lists: a file, a folder, or the start of a file's name (`bin/lib/stub.`). */
const onDisk = (path: string) => (path.endsWith('.') ? readdirSync(join(ROOT, dirname(path))).some((f) => join(dirname(path), f).startsWith(path)) : existsSync(join(ROOT, path)))

describe('the lists that decide what the gate runs', () => {
  const tracked = (...paths: string[]) => spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', ...paths], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n').filter((f) => f && existsSync(join(ROOT, f)))

  it('the stub test is called for by paths that exist, and by all it imports from the app', () => {
    expect(STUB_TEST_PATHS.filter((p) => !onDisk(p))).toEqual([])
    const imported = ['stubTest.ts', 'jstub.stub.test.ts'].flatMap((file) =>
      [...readFileSync(join(ROOT, APP, 'tests/stub', file), 'utf8').matchAll(/\bfrom '(\.[^']+)'/g)].map((m) => `${join(APP, 'tests/stub', m[1]!)}.ts`))
    expect(imported).toContain(`${APP}/server/utils/worktrees.ts`)
    expect(imported.filter((f) => !STUB_TEST_PATHS.some((p) => f.startsWith(p)))).toEqual([])
  })

  it('each spec on disk is taken by the runner whose vitest config includes it', () => {
    const includes = ({ test }: typeof unitConfig, file: string) =>
      test!.include!.some((glob) => matchesGlob(file, glob)) && !(test!.exclude ?? []).some((glob) => matchesGlob(file, glob))
    const configs = Object.entries({ specs: unitConfig, 'e2e-specs': e2eConfig, 'the stub test': stubConfig })
    const wrong = tracked(`${APP}/*.test.ts`).map((f) => relative(APP, f)).flatMap((file) => {
      const wanted = file === OWNERSHIP ? ['ownership'] : configs.filter(([, config]) => includes(config, file)).map(([name]) => name)
      // The first that takes it runs it.
      const taken = SPEC_RUNNERS.filter((r) => r.dir === APP && r.takes(file)).map((r) => r.name).slice(0, 1)
      // The stub test's spec runs in `./jsuite stub test` alone.
      return JSON.stringify(taken) === JSON.stringify(wanted.filter((name) => name !== 'the stub test')) && wanted.length === 1 ? [] : [{ file, wanted, taken }]
    })
    expect(wrong).toEqual([])
  })
})

describe('the companion table', () => {
  const specsFor = (...paths: string[]) => companionsOf(paths).map((c) => c.spec)

  it('calls for the specs that read what changed', () => {
    expect(specsFor('stub/CLAUDE.md')).toEqual([STUB_NEW])
    for (const file of ['CLAUDE.md', '.claude/skills/jsuite/SKILL.md', 'apps/jticket/.claude/skills/jplan/SKILL.md', 'www/index.html', 'docs/adr/0001-x.md', 'apps/jticket/server/api/prs/index.get.ts']) {
      expect(specsFor(file), file).toEqual([SUITE_DOCS, SUITE_WIRING])
    }
    expect(specsFor('bin/stub-nuxt-ui/pnpm-lock.yaml')).toEqual([STUB_NEW])
    for (const file of ['bin/stub.mjs', 'bin/lib/stub.mjs']) expect(specsFor(file), file).toEqual([STUB_NEW, SUITE_WIRING])
    for (const file of ['jsuite', 'Caddyfile', 'docker-compose.yml', 'package.json', 'apps/jticket/j-setup']) expect(specsFor(file), file).toEqual([SUITE_WIRING])
    expect(specsFor('README.md')).toEqual([SUITE_DOCS])
  })

  it('calls for nothing on any other path, a look-alike included', () => {
    expect(specsFor()).toEqual([])
    expect(specsFor('apps/jticket/app/pages/index.vue', 'jsuite-notes.md', 'package.json.bak', 'apps/jticket/package.json', 'packages/relay/README.md', 'apps/jticket/tests/stub/stubTest.ts', 'apps/jticket/docs/x.md')).toEqual([])
  })

  it('names each spec once, with the first changed file that called for it and the reason', () => {
    const found = companionsOf(['LICENSE', 'www/a.html', 'CLAUDE.md', 'stub/b', 'stub/a'])
    expect(found.map((c) => [c.spec, c.file])).toEqual([[STUB_NEW, 'stub/b'], [SUITE_DOCS, 'CLAUDE.md'], [SUITE_WIRING, 'CLAUDE.md']])
    for (const c of found) expect(COMPANION_SPECS.filter((row) => row.spec === c.spec).map((row) => row.why)).toContain(c.why)
  })

  it('holds only paths and specs that exist, each row with a reason', () => {
    for (const { changedPrefix, spec, why } of COMPANION_SPECS) {
      expect(onDisk(changedPrefix), changedPrefix).toBe(true)
      expect(existsSync(join(ROOT, 'apps/jticket', spec)), spec).toBe(true)
      expect(why).not.toBe('')
    }
  })
})

describe('jsuite verify', () => {
  const tmp: string[] = []
  afterEach(() => {
    for (const dir of tmp.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function write(root: string, file: string, text = 'x\n') {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }

  function git(cwd: string, ...args: string[]) {
    const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' })
    expect(res.status, res.stderr).toBe(0)
  }

  /** A small jSuite: a main checkout on master, and a worktree on a branch of it with its deps "installed". */
  function suite() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jsuite-verify-test-')))
    tmp.push(dir)
    const main = join(dir, 'main')
    mkdirSync(main)
    for (const file of ['jsuite', 'bin/verify.mjs', 'bin/lib/companion-specs.mjs', 'bin/lib/verify-lists.mjs']) cpSync(join(ROOT, file), join(main, file))
    write(main, '.gitignore', 'node_modules/\n.nuxt/\n')
    write(main, 'pnpm-lock.yaml', 'lock 1\n')
    write(main, 'stub/README.md')
    write(main, 'apps/jticket/app/pages/index.vue')
    write(main, 'apps/jticket/tests/thing.test.ts')
    write(main, `apps/jticket/${STUB_NEW}`)
    write(main, 'packages/relay/test/relay.test.mjs')
    write(main, 'apps/jticket/server/utils/ownership.test.ts', "import { test } from 'node:test'\ntest('owns', () => {})\n")
    git(main, 'init', '-q', '-b', 'master')
    git(main, 'add', '-A')
    git(main, 'commit', '-qm', 'base')
    const tree = join(dir, 'tree')
    git(main, 'worktree', 'add', '-q', '-b', 'tick', tree)
    for (const at of ['', 'apps/jticket', 'packages/relay']) mkdirSync(join(tree, at, 'node_modules'), { recursive: true })
    write(tree, 'node_modules/.pnpm/lock.yaml', 'lock 1\n')
    const calls = join(dir, 'calls.log')
    write(dir, 'path/pnpm', `#!/bin/sh
echo "\${PWD#${tree}/} $* data=$JSUITE_DATA_DIR" >> '${calls}'
for red in $RED; do [ "$1" = "$red" ] && exit 1; done
exit 0
`)
    chmodSync(join(dir, 'path/pnpm'), 0o755)
    const run = (args: string[], { cwd = tree, red = '', launcher = join(tree, 'jsuite') } = {}) => {
      rmSync(calls, { force: true })
      const res = spawnSync('bash', [launcher, 'verify', ...args], { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'path')}:${process.env.PATH}`, RED: red } })
      const called = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []
      return { status: res.status, out: res.stdout, err: res.stderr, called, commands: called.map((line) => line.replace(/ data=.*$/, '')) }
    }
    return { dir, main, tree, run }
  }

  it('--dry-run on a change under stub/ lists stubNew.test.ts with the reason, and the stub test', () => {
    const { tree, run } = suite()
    write(tree, 'stub/README.md', 'changed\n')
    for (const args of [['--dry-run'], ['--light', '--dry-run']]) {
      const { status, out, called } = run(args)
      expect(status).toBe(0)
      expect(out).toContain(`${STUB_NEW} — stub/README.md changed: it reads every file a made app is copied from`)
      expect(out).not.toContain(SUITE_DOCS)
      expect(called).toEqual([])
    }
    expect(run(['--dry-run']).out).toMatch(/^ {2}stub-test: \.\/jsuite stub test/m)
    const light = run(['--light', '--dry-run']).out
    expect(light).not.toMatch(/^ {2}stub-test:/m)
    expect(light).toContain('Note: stub/README.md changed, and the light form leaves the stub test out')
  })

  it("--dry-run on a change to the jsuite skill lists suiteDocs.test.ts, committed or new", () => {
    const { tree, run } = suite()
    write(tree, '.claude/skills/jsuite/SKILL.md')
    const uncommitted = run(['--dry-run'])
    git(tree, 'add', '-A')
    git(tree, 'commit', '-qm', 'skill')
    for (const { out } of [uncommitted, run(['--dry-run'])]) {
      expect(out).toContain(`${SUITE_DOCS} — .claude/skills/jsuite/SKILL.md changed: `)
      expect(out).toContain(SUITE_WIRING)
      expect(out).not.toContain(STUB_NEW)
      expect(out).not.toMatch(/^ {2}stub-test:/m)
    }
  })

  it('--dry-run on a change under app/pages/ lists no companion', () => {
    const { tree, run } = suite()
    write(tree, 'apps/jticket/app/pages/index.vue', 'changed\n')
    for (const args of [['--dry-run'], ['--light', '--dry-run']]) {
      const { status, out } = run(args)
      expect(status).toBe(0)
      expect(out).toContain('1 changed file since master')
      for (const spec of [STUB_NEW, SUITE_DOCS, SUITE_WIRING]) expect(out).not.toContain(spec)
    }
  })

  it('counts both ends of a file moved out of stub/, and --base narrows the changes', () => {
    const { tree, run } = suite()
    git(tree, 'mv', 'stub/README.md', 'notes.md')
    git(tree, 'commit', '-qm', 'move')
    write(tree, 'stub/other.md')
    git(tree, 'add', '-A')
    expect(run(['--dry-run']).out).toContain(STUB_NEW)
    git(tree, 'commit', '-qm', 'more')
    const narrowed = run(['--dry-run', '--base', 'HEAD'])
    expect(narrowed.out).toContain('0 changed files since HEAD')
    expect(narrowed.out).not.toContain(STUB_NEW)
    expect(narrowed.out).toContain('Note: nothing changed since HEAD, so the stub test is left out')
  })

  it('runs every check of the full form, on a throwaway data root, and exits 0 when all are green', () => {
    const { dir, run } = suite()
    const { status, out, err, called, commands } = run([])
    expect(status, out + err).toBe(0)
    // A fresh .nuxt first: a unit spec reads it too (TICK-2103).
    expect(commands).toEqual([
      'apps/jticket exec nuxt prepare',
      'apps/jticket test',
      'apps/jticket typecheck',
      'packages/relay test',
      'apps/jticket test:e2e',
      'apps/jticket test:e2e:bundle-media',
    ])
    expect(out).toContain('GREEN: 6 of 6 steps')
    const roots = new Set(called.map((line) => line.match(/data=(\S*)/)![1]!))
    expect(roots.size).toBe(1)
    for (const root of roots) {
      expect(root).toMatch(/jsuite-verify-/)
      expect(root.startsWith(dir)).toBe(false)
      expect(existsSync(root)).toBe(false)
    }
  })

  it('exits non-zero when any step fails, names each failed one, and still runs the rest', () => {
    const { tree, run } = suite()
    const one = run([], { red: 'typecheck' })
    expect(one.status).toBe(1)
    expect(one.out).toMatch(/^RED: typecheck$/m)
    expect(one.commands).toContain('apps/jticket test:e2e:bundle-media')

    const pnpmRed = run([], { red: 'test typecheck test:e2e test:e2e:bundle-media' })
    expect(pnpmRed.status).toBe(1)
    expect(pnpmRed.out).toMatch(/^RED: unit, typecheck, relay, e2e, e2e-bundle-media$/m)

    // No unit run on a .nuxt that could not be made; the other steps still run.
    const unprepared = run([], { red: 'exec' })
    expect(unprepared.out).toMatch(/^RED: unit$/m)
    expect(unprepared.commands).toEqual(['apps/jticket exec nuxt prepare', 'apps/jticket typecheck', 'packages/relay test', 'apps/jticket test:e2e', 'apps/jticket test:e2e:bundle-media'])

    write(tree, 'apps/jticket/server/utils/ownership.test.ts', "import { test } from 'node:test'\ntest('owns', () => { throw new Error('no') })\n")
    const nodeRed = run([])
    expect(nodeRed.status).toBe(1)
    expect(nodeRed.out).toMatch(/^RED: ownership$/m)
    expect(nodeRed.out).toMatch(/^ {2}green {2}unit /m)
  })

  it('--light runs the named specs with their own runners, the companions and the typecheck', () => {
    const { tree, run } = suite()
    write(tree, 'www/index.html')
    write(tree, `apps/jticket/${SUITE_DOCS}`)
    write(tree, `apps/jticket/${SUITE_WIRING}`)
    const { status, commands, out, err } = run(['--light', 'tests/thing.test.ts', `apps/jticket/${SUITE_DOCS}`, 'packages/relay/test/relay.test.mjs'])
    expect(status, out + err).toBe(0)
    expect(commands).toEqual([
      'apps/jticket exec nuxt prepare',
      `apps/jticket exec vitest run tests/thing.test.ts ${SUITE_DOCS} ${SUITE_WIRING}`,
      'packages/relay exec vitest run test/relay.test.mjs',
      'apps/jticket typecheck',
    ])
    const red = run(['--light', 'tests/thing.test.ts'], { red: 'typecheck' })
    expect(red.status).toBe(1)
    expect(red.out).toMatch(/^RED: typecheck$/m)
  })

  it("--only takes the names a red run prints, typed the way the sweep's hand-off says", () => {
    const { dir, run } = suite()
    const red = run([], { red: 'test:e2e:bundle-media' })
    const failed = red.out.match(/^RED: (.*)$/m)![1]!.split(', ')
    expect(failed).toEqual(['e2e-bundle-media'])
    // The merge of the fixes goes out at the `failed` level: its hand-off's own example, filled in.
    const example = tipVerifyInstruction('PROJ-1', { level: 'failed', failed }).match(/--only (\S*<failed>[^\s)]*)/)![1]!
    const { status, out, err, called, commands } = run(['--only', example.replace('<failed>', failed.join(','))])
    expect(status, out + err).toBe(0)
    expect(commands).toEqual(['apps/jticket exec nuxt prepare', 'apps/jticket typecheck', 'apps/jticket test:e2e:bundle-media'])
    expect(called.at(-1)).toMatch(/data=\S*jsuite-verify-\S*$/)
    expect(called.at(-1)).not.toContain(dir)
    expect(out).toMatch(/^GREEN: 2 of 2 steps$/m)
    expect(out).toContain('Note: a narrowed run, never the full gate')
  })

  it('--only runs any step of the full form, always with the typecheck, and exits 1 on a red one', () => {
    const { run } = suite()
    const every = run(['--only', 'stub-test,e2e-bundle-media,e2e,ownership,relay,unit', '--dry-run']).out
    expect([...every.matchAll(/^ {2}(\S+): .*\(in /gm)].map((m) => m[1])).toEqual(['unit', 'typecheck', 'relay', 'ownership', 'e2e', 'e2e-bundle-media', 'stub-test'])
    // CLAUDE.md's row lists those names, so a renamed or added step has to reach it.
    const row = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8').match(/^\| `\.\/jsuite verify --only .*$/m)![0]
    const listed = row.match(/typecheck: (.*?)\. These/)![1]!
    expect([...listed.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((name) => name !== 'check')).toEqual([...every.matchAll(/^ {2}(\S+): .*\(in /gm)].map((m) => m[1]))
    expect(every).toContain('Note: a narrowed run, never the full gate')
    const red = run(['--only', 'relay', '--only', 'relay'], { red: 'typecheck' })
    expect(red.status).toBe(1)
    expect(red.commands).toEqual(['apps/jticket exec nuxt prepare', 'apps/jticket typecheck', 'packages/relay test'])
    expect(red.out).toMatch(/^RED: typecheck$/m)
    expect(red.out).toContain('Note: a narrowed run, never the full gate')
    expect(run([]).out).not.toContain('narrowed run')
  })

  it('refuses, with nothing run, what it cannot check', () => {
    const { tree, run } = suite()
    write(tree, 'stub/tests/a.test.ts')
    for (const [args, why] of [
      [['--light', 'tests/gone.test.ts'], 'no spec file at tests/gone.test.ts'],
      [['--light', 'stub/tests/a.test.ts'], 'is no spec this gate runs'],
      [['tests/thing.test.ts'], 'naming specs needs --light'],
      [['--lite'], 'unknown flag --lite'],
      [['--base', 'nope'], 'no common commit with nope'],
      [['--only'], '--only needs the steps to run'],
      [['--only', ','], '--only needs the steps to run'],
      [['--only', '--dry-run'], '--only needs the steps to run'],
      [['--only', 'unit,backend'], 'no step named backend. The steps are unit, typecheck, relay, ownership, e2e, e2e-bundle-media, stub-test'],
      [['--only', 'specs,check'], 'specs is a step of the light form'],
      [['--only', 'unit', '--light'], '--only and --light are two forms'],
      [['--only', 'unit,', 'relay'], '--only takes steps, not spec files, with commas and no spaces between them: relay stands apart'],
    ] as const) {
      const { status, err, called } = run([...args])
      expect(status, args.join(' ')).toBe(2)
      expect(err).toContain(why)
      expect(called).toEqual([])
    }
  })

  it('--dry-run gives every step a reason', () => {
    const { tree, run } = suite()
    write(tree, 'stub/README.md', 'changed\n')
    const lines = run(['--dry-run']).out.split('\n')
    const steps = lines.flatMap((line, i) => (/^ {2}\S.*: .*\(in /.test(line) ? [i] : []))
    expect(steps).toHaveLength(7)
    for (const i of steps) expect(lines[i + 1], lines[i]).toMatch(/^ {4}\S/)
  })

  it('is never green on dependencies of another lockfile, or on a companion spec that is gone', () => {
    const { tree, run } = suite()
    write(tree, 'www/index.html')
    write(tree, `apps/jticket/${SUITE_DOCS}`)
    const gone = run(['--light', 'tests/thing.test.ts'])
    expect(gone.status).toBe(2)
    expect(gone.err).toContain(`the companion spec apps/jticket/${SUITE_WIRING} is gone`)
    expect(gone.called).toEqual([])

    write(tree, 'pnpm-lock.yaml', 'lock 2\n')
    const stale = run([])
    expect(stale.status).toBe(2)
    expect(stale.err).toContain("node_modules was not installed from this branch's pnpm-lock.yaml")
    expect(stale.called).toEqual([])
    expect(run(['--only', 'relay']).err).toContain("node_modules was not installed from this branch's pnpm-lock.yaml")
    write(tree, 'node_modules/.pnpm/lock.yaml', 'lock 2\n')
    expect(run([]).status).toBe(0)
  })

  it('checks the worktree it is called from, never the main checkout, whichever jsuite is typed', () => {
    const { main, tree, run } = suite()
    write(tree, 'stub/README.md', 'changed\n')
    const viaMain = run(['--dry-run'], { launcher: join(main, 'jsuite'), cwd: join(tree, 'apps/jticket') })
    expect(viaMain.out).toContain(`jsuite verify: ${tree}\n`)
    expect(viaMain.out).toContain(STUB_NEW)

    const inMain = run([], { launcher: join(main, 'jsuite'), cwd: main })
    expect(inMain.status).toBe(2)
    expect(inMain.err).toContain('is the main checkout')
    expect(inMain.called).toEqual([])

    // A worktree borrowing the main checkout's folders would write into it.
    mkdirSync(join(main, 'apps/jticket/.nuxt'), { recursive: true })
    symlinkSync(join(main, 'apps/jticket/.nuxt'), join(tree, 'apps/jticket/.nuxt'))
    const linked = run([])
    expect(linked.status).toBe(2)
    expect(linked.err).toContain('apps/jticket/.nuxt is a link out of this checkout')
    unlinkSync(join(tree, 'apps/jticket/.nuxt'))
    rmSync(join(tree, 'node_modules'), { recursive: true })
    expect(run([]).err).toContain('node_modules is missing')
  })
})
