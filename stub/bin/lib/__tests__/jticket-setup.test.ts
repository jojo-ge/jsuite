// `./<app> jticket-setup`'s calls, read from the real app, and how they are
// sent, against a fetch that answers for jTicket. The command itself is run
// once, against a port nothing listens on. No case reaches a real jTicket.
import type { Fetch, SetupCall, VerificationRule } from '../jticket-setup.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { readAppFile } from '../app.js'
import { FLEET_COMMANDS, fleetSources, guideSourceFiles, mergeVerificationRules, runSetup, setupCalls, verificationRules } from '../jticket-setup.js'
import { Refusal } from '../stack-commands.js'
import { GUIDE_FILE, guideSources } from '../worktree-guide.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const app = readAppFile(root).name
const scratch: string[] = []

afterEach(() => {
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** Which of `app`'s rules match `command`, by id, as jTicket matches them: case-insensitive. */
/** A rule the operator added in Codebase settings. */
const operatorRule: VerificationRule = { id: 'my-smoke', category: 'test', pattern: 'smoke\\.sh' }

function matching(name: string, command: string): string[] {
  return verificationRules(name).filter(rule => new RegExp(rule.pattern, 'i').test(command)).map(rule => rule.id)
}

describe('verificationRules', () => {
  // The sweep is `guards`, as jTicket's built-in rule for a `verification-sweep` is: under `test`, Analytics would count a whole gate as test time in this codebase and not in the other.
  it('are the four runner commands\' rules, built from the app\'s name', () => {
    expect(verificationRules('brain')).toEqual([
      { id: 'brain-verification-sweep', category: 'guards', pattern: '(^|[\\s/])brain\\s+verification-sweep\\b' },
      { id: 'brain-test', category: 'test', pattern: '(^|[\\s/])brain\\s+test-(unit|be|fe)\\b' },
      { id: 'brain-test-e2e', category: 'e2e', pattern: '(^|[\\s/])brain\\s+test-e2e\\b' },
      { id: 'brain-check', category: 'guards', pattern: '(^|[\\s/])brain\\s+check\\b' },
    ])
  })

  it.each([
    ['./brain verification-sweep --all', 'brain-verification-sweep'],
    ['./brain verification-sweep --light --since main', 'brain-verification-sweep'],
    ['/Users/me/code/brain/brain verification-sweep --only be,check', 'brain-verification-sweep'],
    ['./brain test-unit bin/lib/__tests__/app.test.ts', 'brain-test'],
    ['./brain test-be', 'brain-test'],
    ['brain test-fe test/nuxt/notes-page.test.ts', 'brain-test'],
    ['./brain test-e2e test/playwright/notes.spec.ts', 'brain-test-e2e'],
    ['./brain check', 'brain-check'],
  ])('%s matches %s alone', (command, rule) => {
    expect(matching('brain', command)).toEqual([rule])
  })

  it.each([
    './notes verification-sweep --all',
    './notes test-unit',
    './notes test-e2e',
    './notes check',
    './brainy check',
    './mybrain check',
    './brain-old check',
    './brain checkout',
    './brain test-unitx',
    './brain slot list',
    'bin/check.ts',
  ])('%s is not one of brain\'s commands', (command) => {
    expect(matching('brain', command)).toEqual([])
  })

  it('match another app\'s commands for that app, and not brain\'s', () => {
    expect(matching('notes', './notes check')).toEqual(['notes-check'])
    expect(matching('notes', './brain check')).toEqual([])
  })
})

describe('setupCalls, on the app itself', () => {
  const calls = setupCalls(root)
  const byStep = Object.fromEntries(calls.map(call => [call.step, call])) as Record<string, SetupCall>
  const repo = encodeURIComponent(root)

  it('registers the codebase, saves the guide and the Fleet record, sets the rules, and gets the TODO project, in that order', () => {
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
      'POST /api/repos',
      `PUT /api/repos/worktree?repo=${repo}`,
      `PUT /api/fleet/record?repo=${repo}`,
      `PATCH /api/repos?path=${repo}`,
      'POST /api/projects/todo',
    ])
    expect(byStep.codebase!.body).toEqual({ path: root })
    expect(byStep['TODO project']!.body).toEqual({ repo: root })
  })

  it('saves the committed guide, as verified, with the guide, its listed sources and the modules those import', () => {
    const guide = fs.readFileSync(path.join(root, GUIDE_FILE), 'utf8')
    const listed = guideSources(guide)
    const sources = byStep['worktree guide']!.body.sources as string[]
    expect(byStep['worktree guide']!.body).toMatchObject({ body: guide, verified: true, sources: [GUIDE_FILE, ...guideSourceFiles(root, listed)] })
    // The listed ones first, as the guide orders them.
    expect(sources.slice(0, listed.length + 1)).toEqual([GUIDE_FILE, ...listed])
    // The guide describes E2E's host mirror; its install rule is in two modules e2e-sandbox.ts imports, which the section does not list.
    expect(listed).toContain('bin/lib/e2e-sandbox.ts')
    for (const imported of ['bin/lib/install-freshness.ts', 'bin/lib/host-install.ts']) {
      expect(listed).not.toContain(imported)
      expect(sources).toContain(imported)
    }
    expect(new Set(sources).size).toBe(sources.length)
    expect(sources.length).toBeLessThanOrEqual(50) // jTicket's cap
    for (const source of sources)
      expect(fs.statSync(path.join(root, source)).isFile()).toBe(true)
  })

  it('saves a Fleet record whose commands call tsx and node directly, never the app\'s runner', () => {
    const record = byStep['Fleet record']!.body
    expect(record).toMatchObject({ ...FLEET_COMMANDS, verified: true })
    expect(record.state).toEqual(['node_modules/.bin/tsx', 'bin/fleet.ts', 'state'])
    expect(record.run).toEqual(['node_modules/.bin/tsx', 'bin/fleet.ts', 'run', '{env}', '{action}', '{params}'])
    expect(record.locks).toEqual(['node', 'bin/fleet-locks.mjs'])
    for (const argv of [record.state, record.run, record.locks] as string[][])
      expect(argv.some(arg => arg === app || arg.endsWith(`/${app}`))).toBe(false)
  })

  it('lists the adapter, the slot modules it rests on and app.json as the Fleet record\'s sources, each a file', () => {
    const sources = byStep['Fleet record']!.body.sources as string[]
    expect(sources).toEqual(expect.arrayContaining(['app.json', 'bin/fleet.ts', 'bin/fleet-locks.mjs', 'bin/lib/fleet.ts', 'bin/lib/slot-status.ts', 'bin/lib/slot.ts', 'bin/lib/app.ts']))
    expect(sources).toEqual(fleetSources(root))
    expect(sources.length).toBeLessThanOrEqual(50) // jTicket's cap
    for (const source of sources)
      expect(fs.statSync(path.join(root, source)).isFile()).toBe(true)
  })

  it('registers the four rules built from app.json\'s name over the codebase\'s own, and never sends the verify ceiling', () => {
    expect(byStep['verification rules']!.body).toEqual({ verificationRules: verificationRules(app) })
    expect(byStep['verification rules']!.mergeRules).toEqual({ repo: root, app })
  })

  it('never reads or writes the decision register', () => {
    expect(calls.filter(call => /register/.test(call.path))).toEqual([])
  })

  it('builds the same calls on a second run', () => {
    expect(setupCalls(root)).toEqual(calls)
  })
})

describe('setupCalls, on a broken app', () => {
  function appWith(guide: string | null): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jticket-setup-'))
    scratch.push(dir)
    fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ name: 'brain', portBase: 25600 }))
    if (guide !== null) {
      fs.mkdirSync(path.join(dir, 'docs'))
      fs.writeFileSync(path.join(dir, GUIDE_FILE), guide)
    }
    return dir
  }

  it('refuses when there is no guide', () => {
    expect(() => setupCalls(appWith(null))).toThrow(new Refusal(`no worktree guide at ${GUIDE_FILE}`))
  })

  it('refuses when the guide lists no sources', () => {
    expect(() => setupCalls(appWith('# Worktrees\n\nNo sources here.\n'))).toThrow(/has no ## Sources section/)
  })
})

describe('guideSourceFiles', () => {
  /** An app whose files are `files`, by path from its root. */
  function appOf(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jticket-setup-'))
    scratch.push(dir)
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      fs.writeFileSync(path.join(dir, file), text)
    }
    return dir
  }
  const files = {
    'app.json': '{}',
    'bin/run.ts': 'import \'./lib/runner.js\'\n',
    'bin/lib/runner.ts': '',
    'bin/lib/sandbox.ts': 'import { install } from \'./install.js\'\nimport fs from \'node:fs\'\n',
    'bin/lib/install.ts': 'import type { Lock } from \'./lock.js\'\n',
    'bin/lib/lock.ts': '',
    'bin/lib/unrelated.ts': '',
  }

  it('adds every module a listed bin/lib module imports, followed to the end, after the listed ones in their order', () => {
    expect(guideSourceFiles(appOf(files), ['bin/lib/sandbox.ts', 'app.json'])).toEqual(['bin/lib/sandbox.ts', 'app.json', 'bin/lib/install.ts', 'bin/lib/lock.ts'])
  })

  it('names a file once, listed or imported, and follows no script\'s imports: a script is listed for its own arguments', () => {
    expect(guideSourceFiles(appOf(files), ['bin/run.ts', 'bin/lib/install.ts', 'bin/lib/sandbox.ts'])).toEqual(['bin/run.ts', 'bin/lib/install.ts', 'bin/lib/sandbox.ts', 'bin/lib/lock.ts'])
  })

  it('leaves a listed source the app has no file at as it is, for the guide\'s own check to name', () => {
    expect(guideSourceFiles(appOf(files), ['bin/lib/gone.ts', 'docker-compose.wt.yml'])).toEqual(['bin/lib/gone.ts', 'docker-compose.wt.yml'])
  })
})

describe('mergeVerificationRules', () => {
  const mine = operatorRule
  const ours = verificationRules('brain')

  it('is the app\'s rules alone for a codebase with none', () => {
    expect(mergeVerificationRules([], ours, 'brain')).toEqual(ours)
  })

  it('keeps the operator\'s rules, in their place, and adds the app\'s after them', () => {
    expect(mergeVerificationRules([mine], ours, 'brain')).toEqual([mine, ...ours])
  })

  it('replaces an earlier copy of an app rule where it stands, and adds none twice', () => {
    const old = { ...ours[1]!, pattern: 'old' }
    expect(mergeVerificationRules([old, mine], ours, 'brain')).toEqual([ours[1], mine, ours[0], ours[2], ours[3]])
  })

  it('removes a rule setup defined before and no longer does: one under the app\'s prefix that is not among today\'s', () => {
    const dropped: VerificationRule = { id: 'brain-old', category: 'test', pattern: 'brain\\s+old' }
    const renamed: VerificationRule = { id: 'brain-test-suites', category: 'test', pattern: 'brain\\s+test-' }
    expect(mergeVerificationRules([dropped, mine, renamed], ours, 'brain')).toEqual([mine, ...ours])
  })

  it('takes only its own app\'s prefix: another app\'s rules, Codebase settings\' own and a name that only starts alike stay', () => {
    const theirs: VerificationRule[] = [
      { id: 'notes-check', category: 'guards', pattern: 'notes\\s+check' },
      { id: 'codebase-1', category: 'test', pattern: 'make\\s+test' },
      { id: 'brainy-check', category: 'guards', pattern: 'brainy\\s+check' },
      { id: 'brain', category: 'test', pattern: 'brain\\.sh' },
    ]
    expect(mergeVerificationRules(theirs, ours, 'brain')).toEqual([...theirs, ...ours])
  })
})

describe('runSetup', () => {
  const calls: SetupCall[] = [
    { step: 'codebase', method: 'POST', path: '/api/repos', body: { path: '/a' } },
    { step: 'TODO project', method: 'POST', path: '/api/projects/todo', body: { repo: '/a' } },
  ]

  /** A fetch that answers each call with `answer(url)`, and the calls it was sent. */
  function fakeJticket(answer: (url: string) => { status: number, body: string }) {
    const sent: { url: string, method: string, body: unknown }[] = []
    const fetchFn: Fetch = async (url, init) => {
      sent.push({ url, method: init.method, body: init.body === undefined ? undefined : JSON.parse(init.body) })
      const { status, body } = answer(url)
      return { ok: status < 400, status, text: async () => body }
    }
    return { sent, fetchFn }
  }

  it('sends each call in order, as JSON, under the base, and returns the answers by step', async () => {
    const { sent, fetchFn } = fakeJticket(url => ({ status: 200, body: JSON.stringify({ url }) }))
    const answers = await runSetup('http://localhost:43100/', calls, fetchFn)
    expect(sent).toEqual([
      { url: 'http://localhost:43100/api/repos', method: 'POST', body: { path: '/a' } },
      { url: 'http://localhost:43100/api/projects/todo', method: 'POST', body: { repo: '/a' } },
    ])
    expect(answers).toEqual({
      'codebase': { url: 'http://localhost:43100/api/repos' },
      'TODO project': { url: 'http://localhost:43100/api/projects/todo' },
    })
  })

  it('answers an empty body with null', async () => {
    const { fetchFn } = fakeJticket(() => ({ status: 204, body: '' }))
    expect(await runSetup('http://localhost:43100', calls, fetchFn)).toEqual({ 'codebase': null, 'TODO project': null })
  })

  it('says in one line that jTicket is not running when nothing answers', async () => {
    const fetchFn: Fetch = async () => {
      throw new TypeError('fetch failed')
    }
    await expect(runSetup('http://localhost:43100', calls, fetchFn)).rejects.toThrow(
      new Refusal('jTicket is not running at http://localhost:43100: start it (or set JTICKET_URL to the one to use) and run this again'),
    )
  })

  it('says jTicket stopped answering, and at which step, when it goes away after the first call', async () => {
    let n = 0
    const fetchFn: Fetch = async () => {
      if (n++)
        throw new TypeError('fetch failed')
      return { ok: true, status: 200, text: async () => '{}' }
    }
    await expect(runSetup('http://localhost:43100', calls, fetchFn)).rejects.toThrow(
      new Refusal('jTicket at http://localhost:43100 stopped answering at the TODO project: run this again once it is up'),
    )
  })

  it.each([
    ['its statusMessage', JSON.stringify({ statusCode: 400, statusMessage: 'not a git repository: /a' }), '400 not a git repository: /a'],
    ['its message, with no statusMessage', JSON.stringify({ message: 'body is required' }), '400 body is required'],
    ['the first line of a body that is not JSON', 'Bad Gateway\nnginx', '400 Bad Gateway'],
    ['the status alone, for an empty body', '', '400'],
  ])('stops at a refusal, naming the step and %s', async (_, body, said) => {
    const { sent, fetchFn } = fakeJticket(() => ({ status: 400, body }))
    await expect(runSetup('http://localhost:43100', calls, fetchFn)).rejects.toThrow(new Refusal(`jTicket refused the codebase: ${said}`))
    expect(sent).toHaveLength(1)
  })
})

describe('runSetup, run again over an operator\'s settings', () => {
  /**
   * A jTicket holding one codebase, answering the five setup calls the way its
   * routes do: `PATCH /api/repos` replaces the rule list it is sent, and
   * `verifyCeiling: 'full'` deletes the ceiling.
   */
  function jticketHolding(codebase: { verificationRules: VerificationRule[], verifyCeiling?: 'light' }, listed: (rows: unknown[]) => unknown = rows => ({ repos: rows })) {
    const sent: string[] = []
    const fetchFn: Fetch = async (url, init) => {
      const { pathname } = new URL(url)
      sent.push(`${init.method} ${pathname}`)
      const body = init.body === undefined ? {} : JSON.parse(init.body) as Record<string, unknown>
      let answer: unknown = {}
      if (init.method === 'POST' && pathname === '/api/repos')
        answer = { path: root }
      else if (init.method === 'GET' && pathname === '/api/repos')
        answer = listed([{ path: '/elsewhere', verificationRules: [operatorRule] }, { path: root, ...codebase, verifyCeiling: codebase.verifyCeiling ?? 'full' }])
      else if (init.method === 'PATCH' && pathname === '/api/repos') {
        if (body.verificationRules !== undefined)
          codebase.verificationRules = body.verificationRules as VerificationRule[]
        if (body.verifyCeiling === 'light')
          codebase.verifyCeiling = 'light'
        else if (body.verifyCeiling === 'full')
          delete codebase.verifyCeiling
        answer = { verificationRules: codebase.verificationRules, verifyCeiling: codebase.verifyCeiling ?? 'full' }
      }
      return { ok: true, status: 200, text: async () => answer === null ? '' : JSON.stringify(answer) }
    }
    return { sent, fetchFn }
  }

  it.each([
    ['does not list the codebase', (rows: unknown[]) => ({ repos: rows.slice(0, 1) })],
    ['answers with no repos', () => ({})],
    ['answers with an empty body', () => null],
  ])('registers the app\'s rules alone when the read %s, taking no other codebase\'s', async (_, listed) => {
    const codebase: { verificationRules: VerificationRule[] } = { verificationRules: [] }
    await runSetup('http://localhost:43100', setupCalls(root), jticketHolding(codebase, listed).fetchFn)
    expect(codebase.verificationRules).toEqual(verificationRules(app))
  })

  it('keeps a rule the operator added and the light ceiling they set, and replaces only the app\'s own rules', async () => {
    const mine = operatorRule
    const stale = { ...verificationRules(app)[0]!, pattern: 'an older pattern' }
    // A rule an earlier setup defined under the app's prefix, which today's no longer does.
    const gone: VerificationRule = { id: `${app}-old`, category: 'test', pattern: 'an old command' }
    const codebase: { verificationRules: VerificationRule[], verifyCeiling?: 'light' } = { verificationRules: [stale, gone, mine], verifyCeiling: 'light' }
    const { sent, fetchFn } = jticketHolding(codebase)

    const answers = await runSetup('http://localhost:43100', setupCalls(root), fetchFn)

    expect(sent).toEqual(['POST /api/repos', 'PUT /api/repos/worktree', 'PUT /api/fleet/record', 'GET /api/repos', 'PATCH /api/repos', 'POST /api/projects/todo'])
    expect(codebase.verifyCeiling).toBe('light')
    // The operator's rule and the four current ones: the earlier copy replaced where it stood, the old rule gone.
    const [sweep, ...rest] = verificationRules(app)
    expect(codebase.verificationRules).toEqual([sweep, mine, ...rest])
    expect(answers['verification rules']).toEqual({ verificationRules: codebase.verificationRules, verifyCeiling: 'light' })

    // And a second run changes nothing.
    const after = structuredClone(codebase)
    await runSetup('http://localhost:43100', setupCalls(root), fetchFn)
    expect(codebase).toEqual(after)
  })

  it('names the verification rules when reading the codebase is refused', async () => {
    const fetchFn: Fetch = async (url, init) => {
      const refused = init.method === 'GET'
      return { ok: !refused, status: refused ? 500 : 200, text: async () => refused ? JSON.stringify({ statusMessage: 'store unreadable' }) : '{}' }
    }
    await expect(runSetup('http://localhost:43100', setupCalls(root), fetchFn)).rejects.toThrow(new Refusal('jTicket refused the verification rules: 500 store unreadable'))
  })
})

describe('the command', () => {
  it.each(['CLAUDE.md', 'README.md'])('is named in %s', (file) => {
    expect(fs.readFileSync(path.join(root, file), 'utf8')).toContain(`./${app} jticket-setup`)
  })

  /** A port on localhost that nothing listens on. */
  async function closedPort(): Promise<number> {
    const server = net.createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    await new Promise<void>(resolve => server.close(() => resolve()))
    return port
  }

  function setup(args: string[], url: string) {
    return spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), [path.join(root, 'bin', 'jticket-setup.ts'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, JTICKET_URL: url },
    })
  }

  it('refuses arguments with its usage, exit 2, sending nothing', async () => {
    const result = setup(['--force'], `http://127.0.0.1:${await closedPort()}`)
    expect(result.status).toBe(2)
    expect(result.stderr).toBe('jticket-setup: usage: jticket-setup [--print] (--print prints the calls as JSON and sends none; JTICKET_URL names the jTicket to use)\n')
    expect(setup(['--print', 'more'], `http://127.0.0.1:${await closedPort()}`).status).toBe(2)
  }, 30_000)

  it('with --print, prints the calls a run would send as one line of JSON, and reaches no jTicket', async () => {
    // Nothing listens there: a call sent would exit 1.
    const result = setup(['--print'], `http://127.0.0.1:${await closedPort()}`)
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout.endsWith('\n')).toBe(true)
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    const printed = JSON.parse(result.stdout) as SetupCall[]
    // What `setupCalls` builds for the main checkout, as JSON carries it.
    expect(printed).toEqual(JSON.parse(JSON.stringify(setupCalls(fs.realpathSync(root)))))
    // The steps are the output's names for the calls: a reader finds the guide and the record by them.
    expect(printed.map(call => call.step)).toEqual(['codebase', 'worktree guide', 'Fleet record', 'verification rules', 'TODO project'])
    expect(printed[1]!.body).toMatchObject({ body: fs.readFileSync(path.join(root, GUIDE_FILE), 'utf8'), sources: expect.arrayContaining([GUIDE_FILE]) })
    expect(printed[2]!.body).toMatchObject({ ...FLEET_COMMANDS, sources: fleetSources(root) })
  }, 30_000)

  it('prints one line and exits non-zero when jTicket is not running', async () => {
    const url = `http://127.0.0.1:${await closedPort()}`
    const result = setup([], url)
    expect(result.status).not.toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(`jticket-setup: jTicket is not running at ${url}: start it (or set JTICKET_URL to the one to use) and run this again\n`)
  }, 30_000)
})
