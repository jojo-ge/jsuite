import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer as createTcpServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  APP_PORT_OFFSET,
  appAddresses,
  BASE_MAX,
  BASE_MIN,
  BLOCK_SIZE,
  blockBases,
  blockListening,
  chooseBase,
  commitMessage,
  copyStub,
  envWithSecrets,
  excludeNote,
  firstCommit,
  gitInit,
  INSTALLED_LOCKFILE,
  jsuiteCommit,
  LOCKFILE,
  nameProblem,
  newNote,
  NOTE_FILE,
  NUXT_UI_DIR,
  nuxtUiFiles,
  orbstackProblem,
  parseSmoke,
  portListening,
  readNote,
  readNuxtUiOption,
  registeredApps,
  removeNote,
  renameText,
  runSteps,
  smokeStep,
  startSteps,
  stepFailure,
  stubFiles,
  SWEEP_SUITES,
  targetProblem,
  withDependencies,
  withLines,
  writeNote,
} from '../../../bin/lib/stub.mjs'

// `jsuite stub new` (TICK-1648): the wizard is plain node beside bin/jt
// (bin/stub.mjs over bin/lib/stub.mjs, DOC-305). These specs hold its rename,
// its name rule, its block choice and what a run of the command leaves behind.

const ROOT = join(__dirname, '..', '..', '..')
const WIZARD = join(ROOT, 'bin', 'stub.mjs')

const tmp: string[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const dir of tmp.splice(0)) rmSync(dir, { recursive: true, force: true })
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))))
})
function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tmp.push(dir)
  return dir
}

/** Every path under `dir` but .git, relative to it. */
function walk(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === '.git') return []
    const full = join(dir, e.name)
    return e.isDirectory() ? [relative(base, full), ...walk(full, base)] : [relative(base, full)]
  })
}

const PLACEHOLDER_FORMS = /stubapp|STUBAPP|Stubapp/

// The commit's identity is the spec's, and no machine config of the person's (signing, hooks) reaches it.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'stub-spec',
  GIT_AUTHOR_EMAIL: 'stub-spec@localhost',
  GIT_COMMITTER_NAME: 'stub-spec',
  GIT_COMMITTER_EMAIL: 'stub-spec@localhost',
}
/** `git <args>` in `cwd`, under the spec's identity; its output trimmed. */
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } }).trim()

/**
 * Runs the wizard with these arguments. `input` is what the person types, its
 * stdin ended after it ('' by default, so a question nobody answers is refused
 * rather than waited on); null leaves stdin open and never writes to it, so a
 * run that asked anything would hang until the spec's timeout.
 */
function runWizard(args: string[], { env = {}, input = '' }: { env?: Record<string, string>, input?: string | null } = {}) {
  return new Promise<{ code: number | null, stdout: string, stderr: string }>((resolve) => {
    const child = spawn('node', [WIZARD, ...args], { env: { ...process.env, ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    if (input !== null) child.stdin.end(input)
  })
}

/** A jSuite commit for a note a spec writes by hand: every note holds the one its run began from. */
const FROM = { sha: 'a'.repeat(40), dirty: false }

/** Every flag but --dir and --base, for a run that asks nothing: no Nuxt UI, on without jTicket. */
const UNASKED = ['--no-nuxt-ui', '--without-jticket']

describe('the rename', () => {
  it('turns stubapp, STUBAPP and Stubapp into the name’s three forms', () => {
    expect(renameText('./stubapp env · stubapp-slot-1 · stubapp_test · stubapp.local', 'brain')).toBe(
      './brain env · brain-slot-1 · brain_test · brain.local',
    )
    expect(renameText('STUBAPP_NO_HOST_LOCK=1', 'brain')).toBe('BRAIN_NO_HOST_LOCK=1')
    expect(renameText('# Stubapp', 'brain')).toBe('# Brain')
    expect(renameText('stubapp STUBAPP Stubapp', 'app2')).toBe('app2 APP2 App2')
  })

  it('leaves every other word alone', () => {
    expect(renameText('vi.stubGlobal and jStub and StubApp stay', 'brain')).toBe('vi.stubGlobal and jStub and StubApp stay')
  })
})

describe('the name rule', () => {
  it('takes lowercase letters and digits starting with a letter', () => {
    for (const name of ['brain', 'app2', 'x', 'stubapp']) expect(nameProblem(name), name).toBeNull()
  })

  it('refuses anything else, and tnt', () => {
    for (const name of ['Brain', 'BRAIN', '2app', 'brain-app', 'brain_app', 'brain.app', '', ' brain', 'brän'])
      expect(nameProblem(name), name).toMatch(/lowercase letters and digits/)
    expect(nameProblem('tnt')).toMatch(/tnt/)
    expect(nameProblem(undefined)).not.toBeNull()
  })
})

describe('the wizard and the stub agree', () => {
  // The wizard cannot import the stub's TS module: it is plain node, and stub/
  // is never installed in place (its tsconfig extends a .nuxt only a made app
  // has). So it keeps its own copy of the two rules app.json is read by, and
  // this holds the copy to the stub's source.
  const source = readFileSync(join(ROOT, 'stub/bin/lib/app.ts'), 'utf8')
  const constant = (name: string) => source.match(new RegExp(`^(?:export )?const ${name} = (.+)$`, 'm'))?.[1]

  // The wizard refuses tnt on its own (above); the stub knows nothing of it.
  it('on the name rule and the block range', () => {
    expect(constant('APP_NAME')).toBe(String(/^[a-z][a-z0-9]*$/))
    expect(Number(constant('BLOCK_SIZE'))).toBe(BLOCK_SIZE)
    expect(Number(constant('BASE_MIN'))).toBe(BASE_MIN)
    expect(Number(constant('BASE_MAX'))).toBe(BASE_MAX)
    expect(blockBases()[0]).toBe(BASE_MIN)
    expect(blockBases().at(-1)).toBe(BASE_MAX)
    for (const name of ['brain', 'app2', 'brain-app', 'Brain'])
      expect(nameProblem(name) === null, name).toBe(new RegExp(constant('APP_NAME')!.slice(1, -1)).test(name))
  })

  // TICK-1652: the address the start step prints is the app service's port.
  it('on the app service\'s port', () => {
    expect(Number(source.match(/\{ name: 'app', offset: (\d+) \}/)?.[1])).toBe(APP_PORT_OFFSET)
    expect(source).toContain('host: `${name}.local`,')
    expect(appAddresses('brain', 21300)).toEqual({ local: 'https://brain.local', localhost: 'http://localhost:21300' })
  })

  // TICK-1652: the wizard asks stack.ts's OrbStack question before the copy.
  it('on what OrbStack answers', () => {
    const stack = readFileSync(join(ROOT, 'stub/bin/lib/stack.ts'), 'utf8')
    expect(stack).toContain(`run(['info', '--format', '{{.OperatingSystem}}'], cwd)`)
    expect(stack).toContain(`if (os !== 'OrbStack')`)
    const answer = (stdout: string, status = 0) => () => ({ status, stdout, stderr: '' })
    expect(orbstackProblem(answer('OrbStack\n'))).toBeNull()
    expect(orbstackProblem(answer('Docker Desktop\n'))).toMatch(/"Docker Desktop", not OrbStack/)
    expect(orbstackProblem(answer('', 1))).toMatch(/Docker is not answering/)
  })

  // TICK-1685: --smoke names suites of the app's own sweep.
  it('on the suites of the app\'s sweep, in its order', () => {
    const sweep = readFileSync(join(ROOT, 'stub/bin/lib/verification-sweep.ts'), 'utf8')
    const from = sweep.indexOf('export const SUITES')
    const list = sweep.slice(from, sweep.indexOf('\n]', from))
    expect([...list.matchAll(/\{ name: '([a-z0-9]+)', script:/g)].map((m) => m[1])).toEqual(SWEEP_SUITES)
  })

  // TICK-2096: `jsuite stub unit` asks of the stub what an app's runners ask of its container.
  it('on when an install is the lockfile\'s', () => {
    const freshness = readFileSync(join(ROOT, 'stub/bin/lib/install-freshness.ts'), 'utf8')
    expect(freshness).toContain(`export const LOCKFILE = '${LOCKFILE}'`)
    expect(freshness).toContain(`export const INSTALLED_LOCKFILE = '${INSTALLED_LOCKFILE}'`)
    expect(freshness).toContain(`return probe.lockfile === probe.installed ? 'match' : 'mismatch'`)
  })
})

/** `file:line: text` for each line of the files under `dir` that `isHit` holds. */
function lineHits(dir: string, files: string[], isHit: (file: string, line: string) => boolean): string[] {
  return files.flatMap((file) =>
    readFileSync(join(dir, file), 'utf8')
      .split('\n')
      .flatMap((line, i) => (isHit(file, line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
  )
}

describe('the wizard\'s header names every write it makes itself', () => {
  // TICK-1924. The header of bin/lib/stub.mjs is where a reader checks the
  // "every check before the first write" rule, so it names each function that
  // writes: to the target's files, to its index, or a commit.
  const source = readFileSync(join(ROOT, 'bin', 'lib', 'stub.mjs'), 'utf8')
  const header = source.slice(0, source.indexOf('\nimport '))
  const WRITES = /\bfs\.(?:writeFileSync|mkdirSync|symlinkSync|chmodSync|rmSync|unlinkSync|renameSync|cpSync|copyFileSync|appendFileSync)\(|\['(?:init|add|rm|commit)'/
  /** Each function of the module, by name, with its body: the source from its line to the next function's. */
  const functions = [...source.matchAll(/^(?:export )?(?:async )?function (\w+)\(/gm)].map((m, i, all) => ({ name: m[1]!, body: source.slice(m.index, all[i + 1]?.index) }))

  it('names each function that writes a file, the index or a commit, the note\'s first', () => {
    const writers = functions.filter(({ body }) => WRITES.test(body)).map(({ name }) => name)
    expect(writers).toEqual(expect.arrayContaining(['writeNote', 'copyStub', 'writeAppFile', 'writeEnv', 'gitInit', 'stageAll', 'firstCommit', 'removeNote']))
    for (const name of writers) expect(header, name).toMatch(new RegExp(`\\b${name}\\b`))
    // The note is written before the copy, and the header says so in that order.
    expect(header.indexOf('writeNote')).toBeLessThan(header.indexOf('copyStub'))
  })

  it('catches a write function the header leaves out', () => {
    expect(WRITES.test('function x(target) {\n  fs.writeFileSync(target, \'\')\n}')).toBe(true)
    expect(WRITES.test('function x(target) {\n  git(target, [\'add\', \'-A\'])\n}')).toBe(true)
    expect(WRITES.test('function x(target) {\n  return fs.readFileSync(target, \'utf8\')\n}')).toBe(false)
  })
})

describe('the stub names nothing of jSuite\'s neighbours', () => {
  // TICK-1646: every app `jsuite stub new` makes is a copy of stub/, so nothing
  // in it may name tnt or trythings — refusing those names is the wizard's job.
  it('no file the wizard copies contains tnt or trythings', () => {
    const stub = join(ROOT, 'stub')
    const files = stubFiles(stub)
      // The lockfile's base64 integrity hashes spell TNT by chance.
      .filter((file) => file !== 'pnpm-lock.yaml')
    expect(lineHits(stub, files, (_, line) => /tnt|trythings/i.test(line))).toEqual([])
  })
})

describe('nothing under stub/ is the wizard\'s', () => {
  // TICK-1921 (DOC-305): stub/ holds only what is copied into an app. The
  // wizard's note was once ignored by a line in stub/.gitignore, so every app
  // kept the wizard's rule, and a tidy of that file would have put the note
  // into every app's first commit. The wizard owns its exclusion now.
  it('no file the wizard copies names the wizard\'s note', () => {
    const stub = join(ROOT, 'stub')
    const files = stubFiles(stub).filter((file) => file !== 'pnpm-lock.yaml')
    expect(files).toContain('.gitignore')
    expect(lineHits(stub, files, (_, line) => line.includes(NOTE_FILE))).toEqual([])
  })

  describe('the wizard ignores its note itself', () => {
    const ignored = (cwd: string) => spawnSync('git', ['check-ignore', '--quiet', NOTE_FILE], { cwd }).status === 0
    const exclude = (cwd: string) => join(cwd, '.git', 'info', 'exclude')
    /** A folder as the wizard leaves it before its git repo step: an app whose .gitignore does not name the note, and the note. */
    function app() {
      const dir = tempDir('stub-note-')
      writeFileSync(join(dir, '.gitignore'), 'node_modules\n.env\n')
      writeFileSync(join(dir, 'app.json'), '{}\n')
      writeNote(dir, newNote({ name: 'brain', base: 42800, nuxtUi: false, from: FROM }))
      return dir
    }

    it('the git repo step ignores the note in the repo\'s own exclude file, once, in a repo it made or one it kept', () => {
      const made = app()
      expect(gitInit(made)).toBe(true)
      expect(ignored(made)).toBe(true)
      expect(git(made, 'status', '--porcelain', '--untracked-files=all')).not.toContain(NOTE_FILE)

      const kept = app()
      execFileSync('git', ['init', '--quiet', kept])
      writeFileSync(exclude(kept), '# the person\'s own\n*.log')
      expect(gitInit(kept)).toBe(false)
      excludeNote(kept)
      expect(readFileSync(exclude(kept), 'utf8')).toBe(`# the person's own\n*.log\n/${NOTE_FILE}\n`)
      expect(ignored(kept)).toBe(true)
    })

    it('the first commit leaves the note out whatever the ignore rules say, and the note\'s line goes with the note', () => {
      const dir = app()
      gitInit(dir)
      // The failure scenario: nothing ignores the note any more (a tidied
      // .gitignore, a repo from an older run), and it is still in the folder
      // when the smoke test stages every file and the first commit is made.
      writeFileSync(exclude(dir), '# the person\'s own\n')
      expect(ignored(dir)).toBe(false)
      const prev = { ...process.env }
      Object.assign(process.env, GIT_ENV)
      try {
        firstCommit(dir, 'Make brain from jStub\n')
      } finally {
        for (const key of Object.keys(GIT_ENV)) if (prev[key] === undefined) delete process.env[key]
        Object.assign(process.env, prev)
      }
      const tracked = git(dir, 'ls-files').split('\n')
      expect(tracked).toEqual(['.gitignore', 'app.json'])
      expect(existsSync(join(dir, NOTE_FILE))).toBe(true)

      excludeNote(dir)
      removeNote(dir)
      expect(existsSync(join(dir, NOTE_FILE))).toBe(false)
      expect(readFileSync(exclude(dir), 'utf8')).toBe('# the person\'s own\n')
      expect(git(dir, 'status', '--porcelain')).toBe('')
    })
  })
})

describe('the stub\'s records are its own', () => {
  // TICK-1658: jTicket numbers tickets across every codebase, so a key copied
  // from the source app would point a new app's reader at another app's
  // ticket. The reasoning beside such a key stays; the key goes.
  it('no file the wizard copies names a jTicket ticket, project or doc key', () => {
    const stub = join(ROOT, 'stub')
    const files = stubFiles(stub).filter((file) => file !== 'pnpm-lock.yaml')
    expect(lineHits(stub, files, (_, line) => /\b(?:TICK|PROJ|DOC)-\d+\b/.test(line))).toEqual([])
  })

  // DOC-300 keeps fifteen of the source's ADRs, renumbered 0001 to 0015 in
  // this order, each describing only the stub's code.
  const ADRS: [string, string][] = [
    ['0001-mutation-composables-share-one-factory.md', 'Mutation composables share one `useMutation` factory'],
    ['0002-mutations-own-their-cache-invalidation.md', 'Mutations own their cache invalidation'],
    ['0003-read-composables-share-query-factories.md', 'Read composables share query factories'],
    ['0004-the-ui-layer-has-its-own-types-and-imports-nothing-from-the-server.md', 'The UI layer has its own types and imports nothing from the server'],
    ['0005-the-handler-context-supplies-the-database-and-the-time.md', 'The handler context supplies the database and the time'],
    ['0006-e2e-specs-seed-through-factories.md', 'E2E specs seed through factories'],
    ['0007-cross-boundary-types-are-twinned-policy-is-shared.md', 'Cross-boundary types are twinned, policy is shared'],
    ['0008-reads-modules-sit-beside-services.md', 'Reads modules sit beside services'],
    ['0009-responses-carry-answers-not-ingredients.md', 'Responses carry answers, not ingredients'],
    ['0010-what-earns-a-doc-its-place.md', 'What earns a doc its place'],
    ['0011-the-server-owns-now.md', 'The server owns "now"'],
    ['0012-response-types-describe-json.md', 'Response types describe JSON'],
    ['0013-zod-schemas-are-the-input-rules.md', 'Zod schemas are the input rules'],
    ['0014-how-fast-a-vulnerable-dependency-is-fixed.md', 'How fast a vulnerable dependency is fixed'],
    ['0015-app-code-calls-the-api-through-apifetch.md', 'App code calls the API through `apiFetch`'],
  ]
  const ADR_DIR = join(ROOT, 'stub', 'docs', 'adr')
  const adr = (file: string) => readFileSync(join(ADR_DIR, file), 'utf8')

  it('docs/adr holds the fifteen DOC-300 maps, 0001 to 0015, and the register lists each', () => {
    expect(readdirSync(ADR_DIR).filter((f) => f !== 'README.md').sort()).toEqual(ADRS.map(([file]) => file))
    const register = adr('README.md')
    for (const [file, title] of ADRS) {
      expect(adr(file).split('\n')[0], file).toBe(`# ${title}`)
      expect(register, file).toContain(`| [${file.slice(0, 4)}](${file}) | ${title} |`)
    }
  })

  it('carries none of the source\'s amendment history', () => {
    const history = /\b(?:amended|audited|addendum|superseded|renumbered|landed)\b|^status:|^date:|\b20\d\d-\d\d-\d\d\b/im
    const dated = ['README.md', ...ADRS.map(([file]) => file)].filter((file) => history.test(adr(file)))
    expect(dated).toEqual([])
  })

  it('0005 mentions no images, and 0006 no signing in', () => {
    expect(adr(ADRS[4]![0])).not.toMatch(/image/i)
    expect(adr(ADRS[5]![0])).not.toMatch(/sign(?:s|ed|ing)?[ -]in|log(?:s|ged|ging)?[ -]?in|auth/i)
  })

  // What jStub chose not to ship is jSuite's record (DOC-300), never the
  // app's: an app's register holds decisions about its own code.
  it('records nothing about the stub itself or what it left out', () => {
    const aboutTheStub = /\bjstub\b|\bthe stub\b|\bnot shipp?ed\b|\bleft out of\b|\bstays? behind\b/i
    const hits = ['README.md', ...ADRS.map(([file]) => file)].flatMap((file) =>
      adr(file).split('\n').flatMap((line, i) => (aboutTheStub.test(line) ? [`${file}:${i + 1}: ${line}`] : [])))
    expect(hits).toEqual([])
  })
})

describe('the stub leaves three marked places for the app, and nothing else', () => {
  // DOC-300: an agent in a new app finds the setup's rules complete and the
  // product's visibly empty, not half-filled with another product.
  const read = (file: string) => readFileSync(join(ROOT, 'stub', file), 'utf8')

  it('CLAUDE.md opens with a "Product rules" section that holds no text', () => {
    const headings = read('CLAUDE.md').split('\n').filter((line) => line.startsWith('#'))
    expect(headings[1]).toBe('## Product rules')
    const section = read('CLAUDE.md').split('## Product rules\n')[1]!.split('\n## ')[0]!
    expect(section.replace(/<!--[\s\S]*?-->/g, '').trim()).toBe('')
  })

  it('CONTEXT.md has headings only', () => {
    const lines = read('CONTEXT.md').split('\n').filter((line) => line.trim() !== '')
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.filter((line) => !line.startsWith('#'))).toEqual([])
  })

  it('GLOSSARY.md defines the setup\'s words and none of a product\'s', () => {
    const glossary = read('GLOSSARY.md')
    const terms = [...glossary.matchAll(/^\*\*(.+)\*\*:$/gm)].map((m) => m[1])
    expect(terms).toEqual(expect.arrayContaining(['Slot', 'Sandbox', 'Sweep', 'Guard', 'Judged rerun']))
    expect(terms).not.toContain('Note')
    expect(glossary.split('\n').filter((line) => SOURCE_DOMAIN.test(line) || /\bgroups?\b|\bnotes?\b/i.test(line))).toEqual([])
  })

  it('ships no brand, design or product guide', () => {
    for (const file of ['BRAND.md', 'DESIGN.md', 'PRODUCT.md']) expect(existsSync(join(ROOT, 'stub', file)), file).toBe(false)
  })
})

describe('the stub carries the twelve project skills DOC-300 keeps', () => {
  // TICK-1665: five as the source has them, seven repointed at the note
  // example. Out: sign-in (`nuxt-auth`), the two written for a `Core/` the stub
  // does not have, and every one DOC-277 strips. jTicket reviews a codebase with
  // its own `code-review` skill when it carries one, so the stub carries none and
  // an app's reviews run the global skill until it writes its own.
  const SKILLS_DIR = join(ROOT, 'stub', '.claude', 'skills')
  const KEPT = [
    'get-real-diff',
    'nuxt',
    'nuxt-api-endpoint',
    'nuxt-backend-unit-tests',
    'nuxt-data-composables',
    'nuxt-db-requests',
    'nuxt-drizzle-model',
    'nuxt-frontend-composition',
    'nuxt-pagination',
    'playwright-e2e',
    'vitest',
    'vue',
  ]

  it('holds those twelve and no other: no code-review skill, nor any left out', () => {
    const skills = readdirSync(SKILLS_DIR).sort()
    expect(skills).toEqual(KEPT)
    for (const gone of ['code-review', 'nuxt-auth', 'new-ui-headless-component', 'new-ui-headless-component-review', 'predeploy-audit', 'predeploy-status', 'bug-batch', 'request-wire-audit', 'ui-usage-audit', 'impeccable', 'impeccable-scratchpad'])
      expect(skills, gone).not.toContain(gone)
  })

  it('names each skill by its folder, and the wizard copies every one', () => {
    const copied = new Set(stubFiles(join(ROOT, 'stub')))
    for (const skill of KEPT) {
      const file = `.claude/skills/${skill}/SKILL.md`
      expect(copied.has(file), file).toBe(true)
      expect(readFileSync(join(ROOT, 'stub', file), 'utf8'), file).toMatch(new RegExp(`^---\\nname: ${skill}\\n`))
    }
  })
})

// The source app's own domain, as code and paths spell it. ADR 0001 keeps none
// of it. Plain words are left alone: a capture group, a process group
// (`signalGroup`), `groupOrder` and a context member are no feature.
const SOURCE_DOMAIN = new RegExp([
  // its routes and folders
  String.raw`\/api\/(?:groups|group-invites|proofs|seasons|me|auth)\b`,
  String.raw`\b(?:groups|proofs|seasons)\/`,
  // its services and ids
  String.raw`\b(?:group|group-invite|proof|season)\.service\b`,
  String.raw`\b(?:group|proof|season)Id\b`,
  // its types, composables and components: GroupMemberRole, ListGroupInvitesResponse,
  // toGroupInvite, useCreateGroup, UIAppProofPage, useFetchMe
  String.raw`\b(?:Group|Proof|Season|Recap)[A-Z]\w*`,
  String.raw`\w*(?:Group|Proof|Season)\w*Response\b`,
  String.raw`(?:\bto|\buse(?:Create|Fetch|Update|Delete|Remove)?|App)(?:Group|Proof|Season|Recap)`,
  String.raw`\buseFetchMe\b`,
  // its things, named in a fixture's text
  String.raw`\b(?:proofs|seasons)\b`,
  // its sign-in: auth.client, the authed and anon Playwright projects and folders
  // (`chromium-anon` ends the name; docker's `--renew-anon-volumes` goes on past it)
  String.raw`\bauth\.client\b|\bauthClient\b|\b(?:un)?authed\b|-anon(?![\w-])|\banon\/|\bunsubscribe\b`,
  // its storage: the transcoder, presigned uploads, the image uploader
  String.raw`[Tt]ranscod|[Pp]resign|ImageUploader`,
].join('|'))

// Lines that name a source-app concept on purpose, to assert it is gone.
const SOURCE_DOMAIN_ALLOWED = [
  // "has no MinIO, transcoder, …": the compose file carries none of them.
  { file: 'bin/lib/__tests__/stack-files.test.ts', line: /transcoder/ },
]

/** Every stub file an app author reads as a spec's pattern: the specs and their fixtures. */
function stubSpecFiles(stub: string): string[] {
  return stubFiles(stub).filter((file) => /(^|\/)(__tests__|test)\//.test(file) || /\.(test|spec)\.ts$/.test(file))
}

/** Each line of a spec that speaks the source app's domain, but for the ones allowed. */
function sourceDomainHits(dir: string, files: string[]): string[] {
  return lineHits(dir, files, (file, line) =>
    SOURCE_DOMAIN.test(line) && !SOURCE_DOMAIN_ALLOWED.some((a) => a.file === file && a.line.test(line)))
}

describe('the stub\'s specs speak the note example\'s domain', () => {
  // TICK-1725: the guard specs were copied from the source app, and their
  // synthetic fixtures kept its groups, proofs, seasons, sign-in and
  // transcoder. They passed — they are only strings — but an app author who
  // copies a spec as the pattern gets concepts the stub never had.
  it('no spec or fixture under stub/ names the source app\'s domain', () => {
    const stub = join(ROOT, 'stub')
    const files = stubSpecFiles(stub)
    expect(files).toContain('bin/lib/__tests__/api-url-param-guard.test.ts')
    expect(files).toContain('test/server/services/note.service.test.ts')
    expect(sourceDomainHits(stub, files)).toEqual([])
  })

  it('catches each way a copied fixture spells it, and leaves plain words alone', () => {
    const dir = tempDir('jstub-domain-')
    const dirty = [
      "`/api/groups/${groupId}/members`",
      "'app/composables/groups/useFetchGroupDetail.ts'",
      "'server/types/proofs/delete'",
      "import type { authClient } from '~/composables/auth.client'",
      "import { GroupMemberRole } from '~~/shared/group-member-role'",
      "'server/transcoder/index.ts'",
      "'layers/ui/app/components/App/Proof/Page/UIAppProofPage.vue'",
      "isFilteredE2eRun(['--project=chromium-authed'])",
      "isFilteredE2eRun(['--project=chromium-anon'])",
      "pwReport({ 'anon/b.spec.ts': [true] })",
      "useQuery({ url: '/api/me' })",
      "'server/services/group.service.ts'",
      "fetch(presign.uploadUrl)",
      "`useFetchMe()`",
      "transform: (raw: ListGroupInvitesResponse) => raw",
      "const label = `${count} proofs`",
      "'layers/ui/app/composables/useImageUploader.ts'",
      "'app/pages/unsubscribe.vue'",
      "'bin/lib/__tests__/stack-files.test.ts' would allow a transcoder only in that file",
    ]
    const clean = [
      '/** A guard with a capture group: the token is the part after `x-`. */',
      "child.signalGroup('SIGKILL')",
      "useProcessGroup()",
      "it('names the context member to take')",
      "'app/composables/notes/useFetchNoteDetail.ts'",
      "sequence: { groupOrder: 1 }",
      "`/api/notes/${apiParam(id)}`",
      "`${compose} up -d --build --force-recreate --renew-anon-volumes --wait app`",
    ]
    writeFileSync(join(dir, 'dirty.test.ts'), dirty.join('\n'))
    writeFileSync(join(dir, 'clean.test.ts'), clean.join('\n'))
    expect(sourceDomainHits(dir, ['dirty.test.ts'])).toHaveLength(dirty.length)
    expect(sourceDomainHits(dir, ['clean.test.ts'])).toEqual([])
  })

  it('lets an allowed line through only in its own file', () => {
    const dir = tempDir('jstub-domain-')
    const line = "it('has no MinIO, transcoder, backup, worker or dashboard', () => {"
    mkdirSync(join(dir, 'bin', 'lib', '__tests__'), { recursive: true })
    writeFileSync(join(dir, 'bin/lib/__tests__/stack-files.test.ts'), line)
    writeFileSync(join(dir, 'other.test.ts'), line)
    expect(sourceDomainHits(dir, ['bin/lib/__tests__/stack-files.test.ts', 'other.test.ts'])).toEqual([`other.test.ts:1: ${line}`])
  })
})

describe('the block choice', () => {
  it('takes the lowest block when nothing holds it', async () => {
    expect(await chooseBase({ listening: () => false })).toBe(21000)
  })

  it('skips the blocks registered codebases hold, then any block something listens on', async () => {
    const asked: number[] = []
    const base = await chooseBase({
      taken: new Set([21000, 21200]),
      listening: (b) => {
        asked.push(b)
        return b === 21100 || b === 21300
      },
    })
    expect(base).toBe(21400)
    // The listening check is asked only of blocks no codebase holds, lowest first.
    expect(asked).toEqual([21100, 21300, 21400])
  })

  it('answers null when no block is free', async () => {
    expect(await chooseBase({ taken: new Set(blockBases()), listening: () => false })).toBeNull()
    expect(await chooseBase({ listening: () => true })).toBeNull()
  })

  it('sees a port something listens on, and not one nothing does', async () => {
    const server = createTcpServer().listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    const { port } = server.address() as AddressInfo
    expect(await portListening(port)).toBe(true)
    await new Promise((r) => server.close(r))
    expect(await portListening(port)).toBe(false)
  })

  it('reads the base of every codebase registered in jTicket from its committed file', async () => {
    const a = tempDir('stub-reg-a-')
    const b = tempDir('stub-reg-b-')
    writeFileSync(join(a, 'app.json'), JSON.stringify({ name: 'one', portBase: 21000 }))
    writeFileSync(join(b, 'app.json'), JSON.stringify({ name: 'two', portBase: 30500 }))
    const url = await fakeJticket([a, b, tempDir('stub-reg-none-'), '/nowhere/at/all'])
    expect((await registeredApps(url))?.bases).toEqual(new Map([[21000, a], [30500, b]]))
  })

  it('answers null when jTicket does not', async () => {
    expect(await registeredApps('http://127.0.0.1:9', { timeoutMs: 500 })).toBeNull()
  })
})

/** A jTicket that answers GET /api/repos with these paths; its URL. */
async function fakeJticket(paths: string[]) {
  const server = createHttpServer((req, res) => {
    if (req.url !== '/api/repos') {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ repos: paths.map((path) => ({ path })) }))
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('the copy', () => {
  /** A git repo with a stub/ holding tracked, new, ignored and deleted files. */
  function fixture() {
    const repo = tempDir('stub-src-')
    const stub = join(repo, 'stub')
    const write = (rel: string, body: string | Buffer) => {
      mkdirSync(join(stub, rel, '..'), { recursive: true })
      writeFileSync(join(stub, rel), body)
    }
    execFileSync('git', ['init', '--quiet', repo])
    write('.gitignore', 'node_modules\n.env\n')
    write('stubapp', '#!/usr/bin/env bash\necho stubapp STUBAPP Stubapp\n')
    chmodSync(join(stub, 'stubapp'), 0o755)
    write('STUBAPP.md', '# Stubapp\n')
    write('lib/Stubapp/stubapp-names.ts', 'export const host = "stubapp.local"\n')
    write('logo.bin', Buffer.from([0x00, 0x73, 0x74, 0x75, 0x62, 0x61, 0x70, 0x70]))
    write('latin1.txt', Buffer.from('caf\xe9 stubapp', 'latin1'))
    write('gone.txt', 'deleted after commit\n')
    execFileSync('git', ['add', '-A'], { cwd: repo })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'x'], { cwd: repo })
    unlinkSync(join(stub, 'gone.txt'))
    write('stubapp.changed.txt', 'new, not ignored: stubapp\n')
    write('.env', 'SECRET=ignored\n')
    write('node_modules/x/index.js', 'ignored\n')
    writeFileSync(join(repo, 'outside.txt'), 'not under stub/\n')
    return stub
  }

  it('takes the files git knows under stub/ — tracked, and new ones not ignored — and nothing else', () => {
    expect(stubFiles(fixture())).toEqual([
      '.gitignore',
      'STUBAPP.md',
      'latin1.txt',
      'lib/Stubapp/stubapp-names.ts',
      'logo.bin',
      'stubapp',
      'stubapp.changed.txt',
    ])
  })

  it('renames all three forms in file names and contents, as the working tree has them', () => {
    const stub = fixture()
    const target = join(tempDir('stub-out-'), 'app')
    copyStub(stub, stubFiles(stub), target, 'brain')
    expect(walk(target).sort()).toEqual(['.gitignore', 'BRAIN.md', 'brain', 'brain.changed.txt', 'latin1.txt', 'lib', 'lib/Brain', 'lib/Brain/brain-names.ts', 'logo.bin'])
    expect(readFileSync(join(target, 'brain'), 'utf8')).toBe('#!/usr/bin/env bash\necho brain BRAIN Brain\n')
    expect(readFileSync(join(target, 'BRAIN.md'), 'utf8')).toBe('# Brain\n')
    expect(readFileSync(join(target, 'lib/Brain/brain-names.ts'), 'utf8')).toBe('export const host = "brain.local"\n')
    expect(readFileSync(join(target, 'brain.changed.txt'), 'utf8')).toBe('new, not ignored: brain\n')
    expect(statSync(join(target, 'brain')).mode & 0o111).not.toBe(0)
    // A binary file is copied byte for byte.
    expect(readFileSync(join(target, 'logo.bin'))).toEqual(readFileSync(join(stub, 'logo.bin')))
    // So is a text file that is not UTF-8, rather than mangled by decoding it.
    expect(readFileSync(join(target, 'latin1.txt'))).toEqual(readFileSync(join(stub, 'latin1.txt')))
  })

  it('fills every empty password and secret in .env, and keeps every other line', () => {
    let n = 0
    const example = '# a note\nPOSTGRES_USER=\nPOSTGRES_PASSWORD=\nSESSION_SECRET=\nKEPT_PASSWORD=set\nAPP_URL=\n'
    const { text, filled } = envWithSecrets(example, () => `s${++n}`)
    expect(filled).toEqual(['POSTGRES_PASSWORD', 'SESSION_SECRET'])
    expect(text).toBe('# a note\nPOSTGRES_USER=\nPOSTGRES_PASSWORD=s1\nSESSION_SECRET=s2\nKEPT_PASSWORD=set\nAPP_URL=\n')
    expect(envWithSecrets(example).text).toMatch(/^POSTGRES_PASSWORD=[0-9a-f]{48}$/m)
  })

  it('takes a new folder, an empty one, or one holding only a .git with no commits; refuses any other', () => {
    const dir = tempDir('stub-target-')
    expect(targetProblem(join(dir, 'new'))).toBeNull()
    expect(targetProblem(dir)).toBeNull()
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', dir])
    expect(targetProblem(dir)).toBeNull()
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'x'], { cwd: dir })
    expect(targetProblem(dir)).toMatch(/git repo with commits/)
    const withFile = tempDir('stub-target-')
    execFileSync('git', ['init', '--quiet', withFile])
    writeFileSync(join(withFile, 'file'), '')
    expect(targetProblem(withFile)).toMatch(/already has content \(\.git, file\)/)
    expect(targetProblem(join(withFile, 'file'))).toMatch(/not a folder/)
  })

  // TICK-1684: a folder holding the wizard's note is a run to continue.
  it('takes a folder with content that holds the wizard\'s note, and refuses one whose note is not one', () => {
    const dir = tempDir('stub-target-')
    writeFileSync(join(dir, 'README.md'), 'made by the first run')
    expect(targetProblem(dir)).toMatch(/already has content/)
    const note = { ...newNote({ name: 'brain', base: 42800, nuxtUi: false, from: FROM }), done: ['copy'] }
    writeNote(dir, note)
    expect(targetProblem(dir)).toBeNull()
    expect(readNote(dir)).toEqual({ name: 'brain', base: 42800, nuxtUi: false, smoke: null, appOnly: false, from: FROM, done: ['copy'] })
    // Every note the wizard writes holds its smoke test, its start and its jSuite commit (TICK-1925):
    // one without any of them, or with one it never writes, is no note of the wizard's.
    for (const wrong of [
      { ...note, smoke: undefined },
      { ...note, appOnly: undefined },
      { ...note, from: undefined },
      { ...note, from: null },
      { ...note, smoke: ['lint'] },
      { ...note, appOnly: 'yes' },
      { ...note, from: { sha: FROM.sha } },
    ]) {
      writeFileSync(join(dir, NOTE_FILE), JSON.stringify(wrong))
      expect(targetProblem(dir), JSON.stringify(wrong)).toMatch(/its smoke test, start or jSuite commit is not one the wizard writes; it cannot be continued/)
      expect(() => readNote(dir), JSON.stringify(wrong)).toThrow(/its smoke test, start or jSuite commit is not one the wizard writes/)
    }
    writeFileSync(join(dir, NOTE_FILE), '{"name": "brain"}')
    expect(targetProblem(dir)).toMatch(/holds the wizard's \.jstub-wizard\.json, but it does not hold a name/)
    writeFileSync(join(dir, NOTE_FILE), 'not json')
    expect(targetProblem(dir)).toMatch(/but it is not JSON; it cannot be continued/)
    expect(readNote(tempDir('stub-target-'))).toBeNull()
  })

  it('continues a copy that stopped part way, and never overwrites a file that differs', () => {
    const stub = fixture()
    const target = join(tempDir('stub-out-'), 'app')
    mkdirSync(target)
    writeFileSync(join(target, 'BRAIN.md'), '# Brain\n')
    copyStub(stub, stubFiles(stub), target, 'brain')
    expect(readFileSync(join(target, 'brain'), 'utf8')).toBe('#!/usr/bin/env bash\necho brain BRAIN Brain\n')
    writeFileSync(join(target, 'BRAIN.md'), 'mine')
    expect(() => copyStub(stub, stubFiles(stub), target, 'brain')).toThrow(/EEXIST/)
    expect(readFileSync(join(target, 'BRAIN.md'), 'utf8')).toBe('mine')
  })
})

describe('`jsuite stub new`, run', () => {
  const wizard = (args: string[], env: Record<string, string> = {}) => runWizard(args, { env })

  it('makes the app from stub/ with no prompt: renamed, on a free block, with .env and a fresh repo on main', async () => {
    const held = tempDir('stub-held-')
    writeFileSync(join(held, 'app.json'), JSON.stringify({ name: 'held', portBase: 21000 }))
    const url = await fakeJticket([held])
    const target = join(tempDir('stub-run-'), 'brain-app')

    const res = await wizard(['new', 'brain', '--dir', target, '--base', 'first', ...UNASKED, '--no-start'], { JTICKET_URL: url })
    expect(res.code, res.stderr).toBe(0)

    // Every file git knows under stub/, renamed, and nothing else (but .env and .git).
    const expected = stubFiles(join(ROOT, 'stub')).map((f) => renameText(f, 'brain'))
    const files = walk(target).filter((p) => statSync(join(target, p)).isFile())
    expect(files.sort()).toEqual([...expected, '.env'].sort())
    for (const file of files) {
      expect(file, 'a file name').not.toMatch(PLACEHOLDER_FORMS)
      expect(readFileSync(join(target, file), 'utf8'), file).not.toMatch(PLACEHOLDER_FORMS)
    }
    expect(statSync(join(target, 'brain')).mode & 0o111).not.toBe(0)

    // The base: written into app.json, not the block jTicket's codebase holds.
    const app = JSON.parse(readFileSync(join(target, 'app.json'), 'utf8'))
    expect(app.name).toBe('brain')
    expect(app.portBase % 100).toBe(0)
    expect(app.portBase).toBeGreaterThan(21000)
    expect(res.stdout).toContain(`port block ${app.portBase}`)

    const env = readFileSync(join(target, '.env'), 'utf8')
    expect(env).toMatch(/^POSTGRES_PASSWORD=[0-9a-f]{48}$/m)
    expect(env).toMatch(/^POSTGRES_TEST_PASSWORD=[0-9a-f]{48}$/m)

    const git = (...args: string[]) => execFileSync('git', args, { cwd: target, encoding: 'utf8' }).trim()
    expect(git('rev-parse', '--show-toplevel')).toBe(execFileSync('realpath', [target], { encoding: 'utf8' }).trim())
    expect(git('symbolic-ref', '--short', 'HEAD')).toBe('main')
    expect(() => git('rev-parse', '--verify', '--quiet', 'HEAD')).toThrow()
  })

  it('writes the base it is given', async () => {
    const target = join(tempDir('stub-run-'), 'app')
    const res = await wizard(['new', 'given', '--dir', target, '--base', '42900', ...UNASKED, '--no-start'], { JTICKET_URL: 'http://127.0.0.1:9' })
    expect(res.code, res.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(target, 'app.json'), 'utf8')).portBase).toBe(42900)
    expect(res.stdout).toMatch(/jTicket does not answer/)
  })

  it('refuses a bad name, tnt, a bad base or a folder with content before writing anything', async () => {
    const parent = tempDir('stub-refuse-')
    for (const [args, why] of [
      [['new', 'Brain', '--dir', join(parent, 'a'), ...UNASKED], /lowercase letters and digits/],
      [['new', 'my-app', '--dir', join(parent, 'b'), ...UNASKED], /lowercase letters and digits/],
      [['new', 'tnt', '--dir', join(parent, 'c'), ...UNASKED], /tnt/],
      [['new', 'brain', '--dir', join(parent, 'd'), '--base', '21050', ...UNASKED], /multiple of 100/],
      [['new', 'brain', ...UNASKED], /--dir/],
    ] as const) {
      const res = await wizard([...args, '--no-start'], { JTICKET_URL: 'http://127.0.0.1:9' })
      expect(res.code, args.join(' ')).toBe(1)
      expect(res.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(why)])
    }
    expect(readdirSync(parent)).toEqual([])

    const full = join(parent, 'full')
    mkdirSync(full)
    writeFileSync(join(full, 'keep.txt'), 'mine')
    const res = await wizard(['new', 'brain', '--dir', full, ...UNASKED], { JTICKET_URL: 'http://127.0.0.1:9' })
    expect(res.code).toBe(1)
    expect(res.stderr).toMatch(/already has content/)
    expect(readdirSync(full)).toEqual(['keep.txt'])
    expect(readFileSync(join(full, 'keep.txt'), 'utf8')).toBe('mine')
    expect(existsSync(join(full, '.git'))).toBe(false)
  })
})

// TICK-1686: the one switch. `--nuxt-ui` (or a yes) writes the option's
// shape of four files in the copy, before the install; every other file is the
// default shape's. The option's files are bin/stub-nuxt-ui's.
describe('the Nuxt UI option', () => {
  const STUB = join(ROOT, 'stub')
  /** The four files the option's shape has its own way, under the app. */
  const CHANGED = ['layers/ui/app/assets/main.css', 'nuxt.config.ts', 'package.json', 'pnpm-lock.yaml']

  /** Makes `name` in a new folder with `flags`, not started, against no jTicket; answers its folder. */
  async function made(flags: string[], name = 'brain') {
    const target = join(tempDir('stub-shape-'), name)
    const res = await runWizard(['new', name, '--dir', target, '--base', '42800', '--without-jticket', ...flags, '--no-start'], { env: { JTICKET_URL: 'http://127.0.0.1:9' } })
    expect(res.code, res.stderr).toBe(0)
    return { target, res }
  }
  const lines = (file: string) => readFileSync(file, 'utf8').split('\n')

  it('adds the module, its config and its CSS import before the install, and nothing else: every other file is the default shape\'s', async () => {
    const plain = (await made(['--no-nuxt-ui'])).target
    const { target: ui, res } = await made(['--nuxt-ui'])
    expect(res.stdout).toContain('Nuxt UI added: the module, its config and its CSS import')
    // The copy writes the shape; nothing after it runs here (--no-start), so it is there before the install.
    expect(res.stdout).toContain('Next: pnpm install --frozen-lockfile')

    const files = (dir: string) => walk(dir).filter((p) => statSync(join(dir, p)).isFile() && p !== '.env').sort()
    expect(files(ui)).toEqual(files(plain))
    const differ = files(ui).filter((f) => !readFileSync(join(ui, f)).equals(readFileSync(join(plain, f))))
    expect(differ).toEqual(CHANGED)

    // The module: one dependency, every other byte of package.json as it was.
    const pkg = (dir: string) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const { dependencies } = readNuxtUiOption()
    expect(pkg(ui).dependencies).toEqual({ ...pkg(plain).dependencies, ...dependencies })
    expect({ ...pkg(ui), dependencies: null }).toEqual({ ...pkg(plain), dependencies: null })
    expect(lines(join(ui, 'package.json')).filter((l) => !lines(join(plain, 'package.json')).includes(l))).toEqual([`    "@nuxt/ui": "${dependencies['@nuxt/ui']}",`])
    // Its config: the module in `modules`, and the stub's own Tailwind plugin out, which the module registers itself.
    const config = (dir: string) => lines(join(dir, 'nuxt.config.ts'))
    expect(config(ui).filter((l) => !config(plain).includes(l))).toEqual(['    \'@nuxt/ui\','])
    expect(config(plain).filter((l) => !config(ui).includes(l))).toEqual(['import tailwindcss from \'@tailwindcss/vite\'', '    plugins: [tailwindcss()],'])
    expect(config(ui)[config(ui).indexOf('  modules: [') + 1]).toBe('    \'@nuxt/ui\',')
    // Its CSS import, right after Tailwind's.
    const css = lines(join(ui, 'layers/ui/app/assets/main.css'))
    expect(css.slice(0, 2)).toEqual(['@import "tailwindcss";', '@import "@nuxt/ui";'])
    expect(css.filter((l) => l !== '@import "@nuxt/ui";')).toEqual(lines(join(plain, 'layers/ui/app/assets/main.css')))
    // And its lockfile: the option's own, byte for byte.
    expect(readFileSync(join(ui, LOCKFILE))).toEqual(readFileSync(join(NUXT_UI_DIR, LOCKFILE)))
    expect(readFileSync(join(plain, LOCKFILE))).toEqual(readFileSync(join(STUB, LOCKFILE)))
  }, 60_000)

  it('keeps the option\'s files with the wizard, a second committed lockfile among them, and nothing of the option under stub/', () => {
    expect(NUXT_UI_DIR).toBe(join(ROOT, 'bin', 'stub-nuxt-ui'))
    const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'bin/stub-nuxt-ui', 'stub/pnpm-lock.yaml'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean).sort()
    expect(tracked).toEqual(['bin/stub-nuxt-ui/README.md', 'bin/stub-nuxt-ui/option.json', 'bin/stub-nuxt-ui/pnpm-lock.yaml', 'bin/stub-nuxt-ui/refresh-lockfile.mjs', 'stub/pnpm-lock.yaml'])
    // stub/ has one lockfile, names the option's folder nowhere, and its own files carry none of the option's lines.
    expect(stubFiles(STUB).filter((f) => f.endsWith(LOCKFILE))).toEqual([LOCKFILE])
    expect(lineHits(STUB, stubFiles(STUB), (_, line) => line.includes('stub-nuxt-ui'))).toEqual([])
    expect(lineHits(STUB, CHANGED.filter((f) => f !== LOCKFILE), (_, line) => line.includes('@nuxt/ui'))).toEqual([])
  })

  it('writes down beside its files that the option changes marked lines, not whole files', () => {
    const readme = readFileSync(join(NUXT_UI_DIR, 'README.md'), 'utf8')
    expect(readme).toMatch(/^## Marked lines, not whole files$/m)
    // Every line the option changes is a line of the stub's, there once: the mark.
    for (const { file, ...change } of readNuxtUiOption().lines) {
      const mark = 'drop' in change ? change.drop : change.after
      expect(lines(join(STUB, file)).filter((l) => l === mark), `${file}: ${mark}`).toHaveLength(1)
    }
  })

  it('installs both shapes frozen from their committed lockfile, and runs no `pnpm add`', () => {
    const steps = startSteps('brain')
    expect(steps[0]).toEqual({ step: 'install', cmd: 'pnpm', args: ['install', '--frozen-lockfile'] })
    expect(steps.filter((s) => s.cmd === 'pnpm')).toHaveLength(1)
    // This code runs pnpm in three places: that install, `jsuite stub test`'s suite, and `jsuite stub unit`'s install of the stub itself. Nothing adds a package.
    const code = ['bin/stub.mjs', 'bin/lib/stub.mjs'].map((file) => readFileSync(join(ROOT, file), 'utf8')).join('\n')
    expect([...code.matchAll(/'pnpm',? ([^\n]{0,80})/g)].map((m) => m[1]!.split(']')[0])).toEqual([
      "['--dir', path.join(ROOT, 'apps', 'jticket'), 'run', 'test:stub'",
      "['install', '--frozen-lockfile', '--config.confirm-modules-purge=false'",
      "args: ['install', '--frozen-lockfile'",
    ])
  })

  // What `pnpm install --frozen-lockfile` holds the lockfile to: each
  // dependency's specifier and the overrides. Caught here, in `pnpm test`,
  // before jStub's test fails at the Nuxt UI shape's install.
  it('holds the option\'s lockfile in step with the stub\'s package.json, the option\'s dependency and the stub\'s overrides', () => {
    const pkg = JSON.parse(nuxtUiFiles(STUB, 'stubapp').get('package.json')!.toString('utf8'))
    const lock = readFileSync(join(NUXT_UI_DIR, LOCKFILE), 'utf8')
    expect(lockSpecifiers(lock)).toEqual({ ...pkg.dependencies, ...pkg.devDependencies })
    expect(topLevelMap(lock, 'overrides')).toEqual(topLevelMap(readFileSync(join(STUB, 'pnpm-workspace.yaml'), 'utf8'), 'overrides'))
    // The reader sees what it reads: the stub's own lockfile matches the stub's own package.json the same way.
    const own = JSON.parse(readFileSync(join(STUB, 'package.json'), 'utf8'))
    expect(lockSpecifiers(readFileSync(join(STUB, LOCKFILE), 'utf8'))).toEqual({ ...own.dependencies, ...own.devDependencies })
  })

  it('places an added dependency in the names\' order and changes no other byte; refuses a package file laid out otherwise, or one naming it', () => {
    const text = `${JSON.stringify({ name: 'x', dependencies: { '@a/b': '1', 'c': '2' }, devDependencies: { d: '3' } }, null, 2)}\n`
    expect(withDependencies(text, { '@a/c': '^9' })).toBe(text.replace('    "c": "2"', '    "@a/c": "^9",\n    "c": "2"'))
    expect(withDependencies(text, { zz: '1' })).toBe(text.replace('    "c": "2"', '    "c": "2",\n    "zz": "1"'))
    expect(() => withDependencies(text.replace(/\n {4}/g, '\n\t'), { zz: '1' })).toThrow(/laid out/)
    expect(() => withDependencies(text, { d: '1' })).toThrow(/names d already/)
  })

  it('changes each marked line once, and refuses a mark the stub no longer has, or has twice', () => {
    const change = [{ file: 'f', after: 'a', add: ['b'] }, { file: 'f', drop: 'c' }, { file: 'g', drop: 'a' }]
    expect(withLines('a\nc\nd\n', 'f', change)).toBe('a\nb\nd\n')
    expect(() => withLines('x\nc\n', 'f', change)).toThrow(/line "a" is no longer in the stub's f/)
    expect(() => withLines('a\na\nc\n', 'f', change)).toThrow(/line "a" is in the stub's f 2 times/)
  })

  it('refuses a yes in one line, before writing anything, when a marked line has moved in the stub', async () => {
    // A jSuite of its own: the wizard and the option as they are, over a stub whose nuxt.config.ts lacks a mark.
    const repo = tempDir('stub-moved-')
    for (const rel of ['bin/stub.mjs', 'bin/lib/stub.mjs', 'bin/stub-nuxt-ui/option.json', 'bin/stub-nuxt-ui/pnpm-lock.yaml']) {
      mkdirSync(join(repo, rel, '..'), { recursive: true })
      writeFileSync(join(repo, rel), readFileSync(join(ROOT, rel)))
    }
    for (const rel of ['package.json', 'pnpm-lock.yaml', 'layers/ui/app/assets/main.css']) {
      mkdirSync(join(repo, 'stub', rel, '..'), { recursive: true })
      writeFileSync(join(repo, 'stub', rel), readFileSync(join(STUB, rel)))
    }
    writeFileSync(join(repo, 'stub', 'nuxt.config.ts'), readFileSync(join(STUB, 'nuxt.config.ts'), 'utf8').replace('  modules: [\n', '  modules: [ // moved on\n'))
    execFileSync('git', ['init', '--quiet', repo])
    execFileSync('git', ['add', '-A'], { cwd: repo })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'x'], { cwd: repo })

    const parent = tempDir('stub-refuse-')
    const target = join(parent, 'app')
    const res = await new Promise<{ code: number | null, stderr: string }>((resolve) => {
      const child = spawn('node', [join(repo, 'bin', 'stub.mjs'), 'new', 'brain', '--dir', target, '--nuxt-ui', '--without-jticket', '--base', 'first', '--no-start'], { env: { ...process.env, JTICKET_URL: 'http://127.0.0.1:9' } })
      let stderr = ''
      child.stderr.on('data', (d) => (stderr += d))
      child.on('close', (code) => resolve({ code, stderr }))
      child.stdin.end('')
    })
    expect(res.code).toBe(1)
    expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^jsuite stub: Nuxt UI cannot be added: the Nuxt UI option's line " {2}modules: \[" is no longer in the stub's nuxt\.config\.ts; bring bin\/stub-nuxt-ui\/option\.json in step with it\.$/)])
    expect(readdirSync(parent)).toEqual([])
  }, 60_000)

  it('continues a run on the Nuxt UI answer its note holds', async () => {
    const target = join(tempDir('stub-continue-'), 'app')
    writeNote(target, newNote({ name: 'brain', base: 42800, nuxtUi: true, from: FROM }))
    const res = await runWizard(['new', 'brain', '--dir', target, '--without-jticket', '--no-start'], { env: { JTICKET_URL: 'http://127.0.0.1:9' }, input: null })
    expect(res.code, res.stderr).toBe(0)
    expect(readFileSync(join(target, LOCKFILE))).toEqual(readFileSync(join(NUXT_UI_DIR, LOCKFILE)))
    expect(readFileSync(join(target, 'nuxt.config.ts'), 'utf8')).toContain('    \'@nuxt/ui\',')
  }, 60_000)
})

/** A lockfile's root importer, as `pnpm install --frozen-lockfile` compares it: each dependency's name and specifier. */
function lockSpecifiers(lock: string): Record<string, string> {
  const root = lock.split('\nimporters:\n\n  .:\n')[1]!.split('\n\n')[0]!
  const out: Record<string, string> = {}
  for (const m of root.matchAll(/^ {6}'?([^':\n]+)'?:\n {8}specifier: (.+)$/gm)) out[m[1]!] = m[2]!.replace(/^'(.*)'$/, '$1')
  return out
}

/** A top-level YAML map of plain `key: value` lines, such as `overrides:`. */
function topLevelMap(text: string, key: string): Record<string, string> {
  const block = text.split(`\n${key}:\n`)[1]?.split(/\n(?! {2})/)[0] ?? ''
  return Object.fromEntries([...block.matchAll(/^ {2}(\S+): (.+)$/gm)].map((m) => [m[1]!, m[2]!]))
}

/**
 * A block this process listens on: the first from 42700 down whose port base + 55 binds.
 * Ports are the whole machine's, so a fixed one would fail another run of this spec; here
 * the bind decides which run owns a block. 42800 and 42900 stay free: cases make apps on them.
 */
async function heldBlock() {
  for (let base = 42700; base >= 41000; base -= 100) {
    const server = createTcpServer()
    const bound = await new Promise<boolean>((r) => {
      server.once('error', () => r(false))
      server.listen(base + 55, '127.0.0.1', () => r(true))
    })
    if (bound) return { server, base }
  }
  throw new Error('no block to listen on')
}

describe('`jsuite stub new` asks, and checks before it writes', () => {
  // TICK-1683. Every run here is --no-start: Docker is not asked, nothing is installed.
  const DOWN = 'http://127.0.0.1:9'
  const ask = (args: string[], input: string | null, url = DOWN) => runWizard(['new', ...args, '--no-start'], { env: { JTICKET_URL: url }, input })
  const PROMPTS = ['App name:', 'Folder for the app:', 'Add Nuxt UI? [y/N]', 'Port block base [']
  const app = (dir: string) => JSON.parse(readFileSync(join(dir, 'app.json'), 'utf8'))
  const proposedIn = (stdout: string) => Number(stdout.match(/Port block base \[(\d+)\]/)![1])

  it('asks for the name, the folder, "Add Nuxt UI?" and the port block, in that order, and takes the first free block on Enter', async () => {
    const held = tempDir('stub-held-')
    writeFileSync(join(held, 'app.json'), JSON.stringify({ name: 'held', portBase: 21000 }))
    const url = await fakeJticket([held])
    const target = join(tempDir('stub-ask-'), 'brain-app')

    const res = await ask([], `brain\n${target}\n\n\n`, url)
    expect(res.code, res.stderr).toBe(0)
    const at = PROMPTS.map((p) => res.stdout.indexOf(p))
    expect(at.every((i) => i >= 0), res.stdout).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    // With jTicket up, nothing is said about it and nothing more is asked.
    expect(res.stdout).not.toMatch(/jTicket does not answer|Go on without/)

    const proposed = proposedIn(res.stdout)
    expect(proposed).toBeGreaterThan(21000)
    expect(app(target)).toEqual({ name: 'brain', portBase: proposed })
  })

  it('takes another base typed over the proposal', async () => {
    const target = join(tempDir('stub-ask-'), 'app')
    const res = await ask(['brain', '--dir', target, '--no-nuxt-ui', '--without-jticket'], '42900\n')
    expect(res.code, res.stderr).toBe(0)
    expect(res.stdout).toMatch(/Port block base \[\d+\]: /)
    expect(app(target).portBase).toBe(42900)
  })

  it('with every flag, asks nothing and never reads stdin', async () => {
    const target = join(tempDir('stub-flags-'), 'app')
    // stdin is left open: a question would wait on it until the spec timed out.
    const res = await ask(['--name', 'brain', '--dir', target, '--no-nuxt-ui', '--base', 'first', '--without-jticket'], null)
    expect(res.code, res.stderr).toBe(0)
    for (const prompt of [...PROMPTS, 'Go on without']) expect(res.stdout).not.toContain(prompt)
    expect(app(target).name).toBe('brain')
  })

  it('refuses a question nobody answers, naming its flag, and writes nothing', async () => {
    const parent = tempDir('stub-unanswered-')
    const dir = join(parent, 'app')
    for (const [args, flag] of [
      [[], '--name'],
      [['brain'], '--dir'],
      [['brain', '--dir', dir], '--nuxt-ui'],
      [['brain', '--dir', dir, '--no-nuxt-ui'], '--base'],
    ] as const) {
      const res = await ask([...args, '--without-jticket'], '')
      expect(res.code, flag).toBe(1)
      expect(res.stderr.trim().split('\n'), flag).toEqual([expect.stringContaining(`give ${flag}`)])
    }
    expect(readdirSync(parent)).toEqual([])
  })

  it('checks each typed answer before the first write, and says why in one line', async () => {
    const held = tempDir('stub-held-')
    writeFileSync(join(held, 'app.json'), JSON.stringify({ name: 'held', portBase: 30500 }))
    const url = await fakeJticket([held])
    const parent = tempDir('stub-typed-')
    const full = join(parent, 'full')
    mkdirSync(full)
    writeFileSync(join(full, 'keep.txt'), 'mine')
    for (const [input, why] of [
      ['my-app\n', /lowercase letters and digits/],
      [`brain\n${full}\n`, /already has content/],
      [`brain\n${join(parent, 'a')}\nmaybe\n`, /answer y or n/],
      [`brain\n${join(parent, 'a')}\nn\n21050\n`, /multiple of 100/],
      [`brain\n${join(parent, 'a')}\nn\n30500\n`, new RegExp(`30500 is ${held.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'s`)],
    ] as const) {
      const res = await ask([], input, url)
      expect(res.code, input).toBe(1)
      expect(res.stderr.trim().split('\n'), input).toEqual([expect.stringMatching(why)])
    }
    expect(readdirSync(parent)).toEqual(['full'])
    expect(readdirSync(full)).toEqual(['keep.txt'])
  })

  it('refuses a block something listens on when it is typed', async () => {
    const { server, base } = await heldBlock()
    try {
      const parent = tempDir('stub-listen-')
      const res = await ask(['brain', '--dir', join(parent, 'app'), '--no-nuxt-ui', '--without-jticket', '--base', String(base)], '')
      expect(res.code).toBe(1)
      expect(res.stderr).toContain(`Something listens on a port from ${base} to ${base + 99}`)
      expect(readdirSync(parent)).toEqual([])
    } finally {
      await new Promise((r) => server.close(r))
    }
  })

  it('holds another block while one is held, and never one a case makes an app on', async () => {
    // TICK-2105: what a second run of this spec on the machine meets.
    const held = [await heldBlock()]
    try {
      held.push(await heldBlock())
      const [first, second] = held.map((h) => h.base)
      expect(second).not.toBe(first)
      for (const base of [first, second]) expect([42800, 42900]).not.toContain(base)
    } finally {
      for (const { server } of held) await new Promise((r) => server.close(r))
    }
  })

  it('refuses a name another codebase registered in jTicket already uses, whatever its folder is called', async () => {
    const other = tempDir('stub-other-')
    writeFileSync(join(other, 'app.json'), JSON.stringify({ name: 'brain', portBase: 30500 }))
    const url = await fakeJticket([other])
    const parent = tempDir('stub-dup-')
    for (const res of [
      await ask(['brain', '--dir', join(parent, 'brain-app'), '--no-nuxt-ui', '--base', 'first'], null, url),
      await ask([], 'brain\n', url),
    ]) {
      expect(res.code).toBe(1)
      // Refused at the name, before the folder is asked.
      expect(res.stdout).not.toContain('Folder for the app:')
      expect(res.stderr.trim().split('\n')).toEqual([`jsuite stub: The name "brain" is taken: the codebase at ${other} is that app. Give another name.`])
    }
    expect(readdirSync(parent)).toEqual([])
    // Another name goes ahead beside it.
    const res = await ask(['cortex', '--dir', join(parent, 'brain-app'), '--no-nuxt-ui', '--base', 'first'], null, url)
    expect(res.code, res.stderr).toBe(0)
  })

  it('reads the names and bases of registered codebases from their committed files', async () => {
    const a = tempDir('stub-reg-a-')
    const b = tempDir('stub-reg-b-')
    writeFileSync(join(a, 'app.json'), JSON.stringify({ name: 'one', portBase: 21000 }))
    writeFileSync(join(b, 'app.json'), JSON.stringify({ name: 'two', portBase: 30500 }))
    const url = await fakeJticket([a, b, tempDir('stub-reg-none-')])
    expect(await registeredApps(url)).toEqual({ bases: new Map([[21000, a], [30500, b]]), names: new Map([['one', a], ['two', b]]) })
  })

  it('keeps a .git with no commits, on its own branch, and makes nothing else of it', async () => {
    const target = join(tempDir('stub-repo-'), 'brain-app')
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', target])
    execFileSync('git', ['config', 'jstub.mark', 'kept'], { cwd: target })
    const res = await ask(['brain', '--dir', target, '--no-nuxt-ui', '--base', 'first', '--without-jticket'], null)
    expect(res.code, res.stderr).toBe(0)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: target, encoding: 'utf8' }).trim()
    expect(git('config', 'jstub.mark')).toBe('kept')
    expect(git('symbolic-ref', '--short', 'HEAD')).toBe('trunk')
    expect(() => git('rev-parse', '--verify', '--quiet', 'HEAD')).toThrow()
    expect(res.stdout).toMatch(/the git repo already there kept, on its own branch/)
    expect(app(target).name).toBe('brain')
  })

  it('refuses a folder whose .git has commits, or that holds anything else, and leaves it as it was', async () => {
    const withCommit = tempDir('stub-repo-')
    execFileSync('git', ['init', '--quiet', withCommit])
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'x'], { cwd: withCommit })
    const withFile = tempDir('stub-repo-')
    execFileSync('git', ['init', '--quiet', withFile])
    writeFileSync(join(withFile, 'README.md'), 'mine')
    const gitFile = tempDir('stub-repo-')
    writeFileSync(join(gitFile, '.git'), 'gitdir: /nowhere\n')
    const broken = tempDir('stub-repo-')
    mkdirSync(join(broken, '.git'))
    for (const [dir, why] of [[withCommit, /git repo with commits/], [withFile, /already has content/], [gitFile, /\.git that git cannot read/], [broken, /\.git that git cannot read/]] as const) {
      const res = await ask(['brain', '--dir', dir, '--no-nuxt-ui', '--base', 'first', '--without-jticket'], null)
      expect(res.code).toBe(1)
      expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(why)])
    }
    expect(readdirSync(withCommit)).toEqual(['.git'])
    expect(readdirSync(withFile).sort()).toEqual(['.git', 'README.md'])
  })

  describe('with jTicket down', () => {
    const NOTICE = 'so two things cannot be checked: the port blocks of apps that are stopped, and whether another codebase already uses the name'

    it('says once what it cannot check and asks whether to go on, no by default, before any other question', async () => {
      for (const input of ['\n', 'n\n', '']) {
        const parent = tempDir('stub-down-')
        const res = await ask(['brain', '--dir', join(parent, 'app'), '--no-nuxt-ui', '--base', 'first'], input)
        expect(res.code, JSON.stringify(input)).toBe(1)
        expect(res.stdout.split(NOTICE)).toHaveLength(2)
        expect(res.stdout).toContain('Go on without those checks? [y/N] ')
        expect(res.stderr.trim().split('\n')).toHaveLength(1)
        expect(readdirSync(parent)).toEqual([])
      }
      const res = await ask([], 'y\n')
      expect(res.stdout.indexOf('Go on without')).toBeGreaterThan(-1)
      expect(res.stdout.indexOf('Go on without')).toBeLessThan(res.stdout.indexOf('App name:'))
    })

    it('on a yes, or --without-jticket, goes on and takes the block from the listening check alone', async () => {
      // A yes, then Enter at the block: the proposal is the first block nothing listens on.
      const asked = join(tempDir('stub-down-'), 'app')
      const yes = await ask(['brain', '--dir', asked, '--no-nuxt-ui'], 'y\n\n')
      expect(yes.code, yes.stderr).toBe(0)
      expect(yes.stdout.split(NOTICE)).toHaveLength(2)
      const first = await chooseBase({ listening: blockListening })
      expect(proposedIn(yes.stdout)).toBe(first)
      expect(app(asked).portBase).toBe(first)

      const flagged = join(tempDir('stub-down-'), 'app')
      const res = await ask(['brain', '--dir', flagged, '--no-nuxt-ui', '--base', 'first', '--without-jticket'], null)
      expect(res.code, res.stderr).toBe(0)
      expect(res.stdout.split(NOTICE)).toHaveLength(2)
      expect(res.stdout).not.toContain('Go on without')
      expect(app(flagged).portBase).toBe(first)
    })
  })
})

describe('`jsuite stub new` starts the app it made', () => {
  // TICK-1652. `pnpm` and `docker` are fakes put first on PATH: each logs how
  // it was called, from where, and whether .env was there yet. The app's own
  // runner is real — `./brain env` execs bin/env.ts, whose `pnpm exec tsx`
  // shebang reaches the fake pnpm — so the log shows each step going through it.
  // The jTicket step's call also logs the jTicket it was pointed at.
  const FAKE_PNPM = `#!/bin/sh
echo "$(pwd -P)|$(test -f .env && echo env)|$*" >> "$FAKE_LOG"
case "$*" in *jticket-setup*) echo "jticket|$JTICKET_URL" >> "$FAKE_LOG" ;; esac
if [ -n "$FAKE_FAIL" ]; then case "$*" in *"$FAKE_FAIL"*) exit 3 ;; esac; fi
exit 0
`
  const FAKE_DOCKER = `#!/bin/sh
echo "docker|$*" >> "$FAKE_LOG"
echo "$FAKE_DOCKER_OS"
exit \${FAKE_DOCKER_STATUS:-0}
`
  function fakes() {
    const bin = tempDir('stub-fakes-')
    for (const [name, text] of [['pnpm', FAKE_PNPM], ['docker', FAKE_DOCKER]] as const) {
      writeFileSync(join(bin, name), text)
      chmodSync(join(bin, name), 0o755)
    }
    const log = join(bin, 'calls.log')
    writeFileSync(log, '')
    const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
    return { bin, log, calls }
  }
  const wizard = (args: string[], f: ReturnType<typeof fakes>, env: Record<string, string> = {}) =>
    runWizard(args, { env: { PATH: `${f.bin}:${process.env.PATH}`, FAKE_LOG: f.log, FAKE_DOCKER_OS: 'OrbStack', JTICKET_URL: 'http://127.0.0.1:9', ...GIT_ENV, ...env } })
  const pnpmCalls = (f: ReturnType<typeof fakes>) => f.calls().filter((c) => !c.startsWith('docker|') && !c.startsWith('jticket|'))
  const commits = (cwd: string) => (spawnSync('git', ['rev-list', '--all'], { cwd, encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean)
  /** What the full start runs through the fake pnpm, from the app's folder. */
  const STARTED = (real: string) => [
    `${real}|env|install --frozen-lockfile`,
    `${real}|env|exec tsx ${real}/bin/env.ts`,
    `${real}|env|exec tsx ${real}/bin/up.ts`,
    `${real}|env|exec tsx ${real}/bin/db-seed.ts`,
  ]
  const SMOKE = (real: string, args = '--all') => `${real}|env|exec tsx ${real}/bin/verification-sweep.ts ${args}`
  const SETUP = (real: string) => `${real}|env|exec tsx ${real}/bin/jticket-setup.ts`

  it('passes over the steps already done, tells of each it finishes, and names a write that failed', () => {
    const ran: string[] = []
    const finished: string[] = []
    const steps = [
      { step: 'copy', run: () => ran.push('copy') },
      { step: '.env', run: () => { throw new Error('EEXIST: file already exists') } },
      { step: 'install', cmd: 'pnpm', args: ['install'] },
    ]
    const spawn = (() => { ran.push('install'); return { status: 0 } }) as never
    const failed = runSteps(steps, '/x', { done: ['copy'], onDone: (step: string) => finished.push(step), spawn, log: () => {} })
    expect(ran).toEqual([])
    expect(finished).toEqual([])
    expect(failed).toEqual({ step: '.env', status: null, command: null, error: 'EEXIST: file already exists' })
    expect(stepFailure(failed!, '/x')).toBe('the .env step failed: EEXIST: file already exists. Nothing was deleted; the app is in /x. Run the same command again to continue from that step.')
    expect(runSteps(steps, '/x', { done: ['copy', '.env'], onDone: (step: string) => finished.push(step), spawn, log: () => {} })).toBeNull()
    expect(ran).toEqual(['install'])
    expect(finished).toEqual(['install'])
  })

  it('names its steps in order: the frozen install, then env, up and db-seed through the runner', () => {
    expect(startSteps('brain')).toEqual([
      { step: 'install', cmd: 'pnpm', args: ['install', '--frozen-lockfile'] },
      { step: 'env', cmd: './brain', args: ['env'] },
      { step: 'up', cmd: './brain', args: ['up'] },
      { step: 'migrate and seed', cmd: './brain', args: ['db-seed'] },
    ])
    expect(startSteps('brain', { appOnly: true }).slice(2)).toEqual([
      { step: 'app container', cmd: './brain', args: ['up', '--app-only'] },
    ])
  })

  // TICK-1923: how the stub starts a stack is the stub's to know. The wizard calls docker for nothing but its OrbStack question.
  it('starts through the app\'s own runner at every step after the install, the app-only start included', () => {
    for (const steps of [startSteps('brain'), startSteps('brain', { appOnly: true })])
      expect(steps.slice(1).map(({ cmd }) => cmd)).toEqual(steps.slice(1).map(() => './brain'))
    // The runner the wizard copies takes the flag, and holds the compose call itself.
    expect(readFileSync(join(ROOT, 'stub', 'bin', 'up.ts'), 'utf8')).toMatch(/args\[0\] === '--app-only'/)
    expect(readFileSync(join(ROOT, 'stub', 'bin', 'lib', 'main-stack.ts'), 'utf8')).toMatch(/'--no-deps', 'app'\]/)
    for (const file of ['bin/stub.mjs', 'bin/lib/stub.mjs']) {
      const code = readFileSync(join(ROOT, file), 'utf8').split('\n').filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*')).join('\n')
      expect(code, file).not.toMatch(/'compose'|--no-deps|--wait\b/)
    }
  })

  it('after the copy and .env, installs frozen, runs env, up and db-seed through the app’s runner, then the gate, and ends with its addresses', async () => {
    const f = fakes()
    const target = join(tempDir('stub-start-'), 'app')
    const res = await wizard(['new', 'brain', '--dir', target, '--base', '42800', ...UNASKED], f)
    expect(res.code, res.stderr).toBe(0)

    const real = execFileSync('realpath', [target], { encoding: 'utf8' }).trim()
    expect(pnpmCalls(f)).toEqual([...STARTED(real), SMOKE(real)])
    expect(f.calls()[0]).toBe('docker|info --format {{.OperatingSystem}}')
    expect(res.stdout.trimEnd().split('\n').slice(-4, -2)).toEqual(['  https://brain.local', '  http://localhost:42800'])
  })

  // TICK-1685 (DOC-305): the smoke test, the first commit and the jTicket step.
  describe('the smoke test, the first commit and the jTicket step', () => {
    const ARGS = (target: string) => ['new', 'brain', '--dir', target, '--base', '42800', ...UNASKED]

    it('runs the gate once after the start, every file staged; a red one stops before the commit, and the next run starts again at it', async () => {
      const f = fakes()
      const target = join(tempDir('stub-smoke-'), 'app')
      const red = await wizard(ARGS(target), f, { FAKE_FAIL: 'verification-sweep.ts' })
      expect(red.code).toBe(1)
      const real = execFileSync('realpath', [target], { encoding: 'utf8' }).trim()
      expect(red.stderr.trim().split('\n')).toEqual([`jsuite stub: the smoke test step failed: \`./brain verification-sweep --all\` exited 3. Nothing was deleted; the app is in ${target}. Run the same command again to continue from that step.`])
      expect(pnpmCalls(f)).toEqual([...STARTED(real), SMOKE(real)])
      // Nothing committed, nothing set up; the files were staged for the guards, which read `git ls-files`.
      expect(commits(target)).toEqual([])
      expect(git(target, 'ls-files')).toContain('app.json')
      expect(f.calls().some((c) => c.startsWith('jticket|'))).toBe(false)
      expect(JSON.parse(readFileSync(join(target, NOTE_FILE), 'utf8')).done.slice(-1)).toEqual(['migrate and seed'])

      writeFileSync(f.log, '')
      const again = await wizard(ARGS(target), f)
      expect(again.code, again.stderr).toBe(0)
      expect(again.stdout).toContain('going on from the smoke test step')
      expect(pnpmCalls(f)).toEqual([SMOKE(real)])
      expect(commits(target)).toHaveLength(1)
    })

    it('makes the first commit of every file the app holds but ignored ones, naming the jSuite commit it was made from, with no hook, no remote and no push', async () => {
      const f = fakes()
      const target = join(tempDir('stub-commit-'), 'app')
      // A hook that fails every commit, as the app's pre-commit would without gitleaks.
      const hooks = tempDir('stub-hooks-')
      writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n')
      chmodSync(join(hooks, 'pre-commit'), 0o755)
      const res = await wizard(ARGS(target), f, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks })
      expect(res.code, res.stderr).toBe(0)

      expect(commits(target)).toHaveLength(1)
      const sha = git(ROOT, 'rev-parse', 'HEAD')
      expect(git(target, 'log', '-1', '--format=%B')).toBe(commitMessage('brain', jsuiteCommit(ROOT), null).trim())
      expect(git(target, 'log', '-1', '--format=%B')).toContain(`from jSuite commit ${sha}`)
      // The smoke test this run passed was the whole gate, and the commit says so.
      expect(git(target, 'log', '-1', '--format=%B').split('\n').at(-1)).toBe('Smoke test before this commit: the app\'s whole gate, `./brain verification-sweep --all`.')
      expect(git(target, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
      // Every file but the ignored .env and the note; nothing left out of the commit.
      const tracked = git(target, 'ls-files').split('\n')
      expect(tracked).toContain('app.json')
      expect(tracked).not.toContain('.env')
      expect(tracked).not.toContain(NOTE_FILE)
      expect(git(target, 'status', '--porcelain')).toBe('')
      // No remote, so nothing could be pushed, and no remote-tracking ref.
      expect(git(target, 'remote')).toBe('')
      expect(git(target, 'for-each-ref', 'refs/remotes')).toBe('')
      expect(res.stdout).toMatch(new RegExp(`\\n  committed as ${git(target, 'rev-parse', 'HEAD').slice(0, 9)} on main; no remote\\n`))
    })

    it('names the jSuite commit the run began from, noted at the copy, not the one the checkout is at by the commit', async () => {
      const f = fakes()
      const target = join(tempDir('stub-commit-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'verification-sweep.ts' })).code).toBe(1)
      const noted = JSON.parse(readFileSync(join(target, NOTE_FILE), 'utf8'))
      expect(noted.from).toEqual(jsuiteCommit(ROOT))
      // As if the checkout had moved on while the person fixed the red gate.
      writeFileSync(join(target, NOTE_FILE), JSON.stringify({ ...noted, from: { sha: 'f'.repeat(40), dirty: true } }))
      expect((await wizard(ARGS(target), f)).code).toBe(0)
      expect(git(target, 'log', '-1', '--format=%B')).toBe(commitMessage('brain', { sha: 'f'.repeat(40), dirty: true }, null).trim())
    })

    it('refuses to continue on a note that holds no jSuite commit: the commit never names the checkout\'s HEAD in its place', async () => {
      const f = fakes()
      const target = join(tempDir('stub-commit-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'verification-sweep.ts' })).code).toBe(1)
      const { from: _, ...noted } = JSON.parse(readFileSync(join(target, NOTE_FILE), 'utf8'))
      writeFileSync(join(target, NOTE_FILE), JSON.stringify(noted))
      writeFileSync(f.log, '')
      const res = await wizard(ARGS(target), f)
      expect(res.code).toBe(1)
      expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(/holds the wizard's \.jstub-wizard\.json, but its smoke test, start or jSuite commit is not one the wizard writes; it cannot be continued\.$/)])
      expect(pnpmCalls(f)).toEqual([])
      expect(commits(target)).toEqual([])
    })

    it('a continued run keeps the smoke test it began with: an app red at the gate is never committed on a narrower one', async () => {
      const f = fakes()
      const target = join(tempDir('stub-smoke-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'verification-sweep.ts' })).code).toBe(1)
      for (const [extra, why] of [
        [['--smoke', 'none'], /began with the whole gate as its smoke test, which a continued run keeps; leave --smoke out/],
        [['--smoke', 'unit'], /began with the whole gate as its smoke test/],
        [['--smoke', 'unit', '--start-app-only'], /began with the whole gate as its smoke test/],
      ] as const) {
        const res = await wizard([...ARGS(target), ...extra], f)
        expect(res.code, extra.join(' ')).toBe(1)
        expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(why)])
      }
      expect(commits(target)).toEqual([])

      // Begun on --smoke unit, a continued run with the flag left out keeps it.
      const narrow = join(tempDir('stub-smoke-'), 'app')
      expect((await wizard([...ARGS(narrow), '--smoke', 'unit'], f, { FAKE_FAIL: 'verification-sweep.ts' })).code).toBe(1)
      writeFileSync(f.log, '')
      expect((await wizard(ARGS(narrow), f)).code).toBe(0)
      const real = execFileSync('realpath', [narrow], { encoding: 'utf8' }).trim()
      expect(pnpmCalls(f)).toEqual([SMOKE(real, '--only unit')])
    })

    it('fails the commit step on a commit it did not make, and keeps that commit', async () => {
      const f = fakes()
      const target = join(tempDir('stub-commit-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'verification-sweep.ts' })).code).toBe(1)
      git(target, 'commit', '--quiet', '--no-verify', '-m', 'my own commit')
      const mine = commits(target)
      const res = await wizard(ARGS(target), f)
      expect(res.code).toBe(1)
      expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^jsuite stub: the commit step failed: the repo has a commit the wizard did not make \([0-9a-f]+ my own commit\)/)])
      expect(commits(target)).toEqual(mine)
    })

    it('names the jSuite commit, and says so when stub/ held changes it does not', () => {
      const GATE = 'Smoke test before this commit: the app\'s whole gate, `./brain verification-sweep --all`.\n'
      expect(commitMessage('brain', { sha: 'abc123', dirty: false }, null)).toBe(`Make brain from jStub\n\nMade by \`jsuite stub new\` from jSuite commit abc123.\n${GATE}`)
      expect(commitMessage('brain', { sha: 'abc123', dirty: true }, null)).toBe(`Make brain from jStub\n\nMade by \`jsuite stub new\` from jSuite commit abc123, with changes under stub/ that commit does not hold.\n${GATE}`)
    })

    // TICK-1922: a first commit the whole gate did not run on is told from one that passed it.
    it('names the smoke test that ran before the commit: the whole gate, the suites --smoke named, or none', () => {
      const smokeLine = (smoke: string[] | null) => commitMessage('brain', { sha: 'abc123', dirty: false }, smoke).trimEnd().split('\n').at(-1)
      expect(smokeLine(null)).toBe('Smoke test before this commit: the app\'s whole gate, `./brain verification-sweep --all`.')
      expect(smokeLine(['unit', 'check'])).toBe('Smoke test before this commit: `./brain verification-sweep --only unit,check` alone (--smoke unit,check); the app\'s whole gate, `./brain verification-sweep --all`, has not run on it.')
      expect(smokeLine([])).toBe('Smoke test before this commit: none (--smoke none); the app\'s whole gate, `./brain verification-sweep --all`, has not run on it.')
      // The command it names is the one the smoke test's step runs.
      for (const smoke of [null, ['unit', 'check'], ['e2e']]) {
        const step = smokeStep('/app', 'brain', smoke)!
        expect(smokeLine(smoke)).toContain(`\`${step.cmd} ${step.args.join(' ')}\``)
      }
      // Only the whole gate's message leaves out "has not run".
      expect(smokeLine(null)).not.toContain('has not run')
    })

    it('runs `./<app> jticket-setup` last, against the jTicket it checked', async () => {
      const f = fakes()
      const target = join(tempDir('stub-setup-'), 'app')
      const url = await fakeJticket([])
      const res = await wizard(['new', 'brain', '--dir', target, '--base', '42800', '--no-nuxt-ui'], f, { JTICKET_URL: url })
      expect(res.code, res.stderr).toBe(0)
      const real = execFileSync('realpath', [target], { encoding: 'utf8' }).trim()
      expect(pnpmCalls(f)).toEqual([...STARTED(real), SMOKE(real), SETUP(real)])
      expect(f.calls().filter((c) => c.startsWith('jticket|'))).toEqual([`jticket|${url}`])
      expect(commits(target)).toHaveLength(1)
      expect(res.stdout.trimEnd().split('\n').at(-1)).toBe(`brain is registered with jTicket at ${url}.`)
      expect(existsSync(join(target, NOTE_FILE))).toBe(false)
    })

    it('leaves it out with --no-jticket-setup, its last line naming it as the one step left', async () => {
      const f = fakes()
      const target = join(tempDir('stub-setup-'), 'app')
      const res = await wizard(['new', 'brain', '--dir', target, '--base', '42800', '--no-nuxt-ui', '--no-jticket-setup'], f, { JTICKET_URL: await fakeJticket([]) })
      expect(res.code, res.stderr).toBe(0)
      expect(f.calls().some((c) => c.includes('jticket'))).toBe(false)
      expect(commits(target)).toHaveLength(1)
      expect(res.stdout.trimEnd().split('\n').at(-1)).toBe('One step is left: ./brain jticket-setup, which --no-jticket-setup left out.')
    })

    it('with jTicket down, still finishes the app, and its last line names `./brain jticket-setup` as the one step left', async () => {
      const f = fakes()
      const target = join(tempDir('stub-down-'), 'app')
      const res = await wizard(ARGS(target), f)
      expect(res.code, res.stderr).toBe(0)
      expect(f.calls().some((c) => c.includes('jticket'))).toBe(false)
      expect(commits(target)).toHaveLength(1)
      expect(existsSync(join(target, NOTE_FILE))).toBe(false)
      expect(res.stdout.trimEnd().split('\n').at(-1)).toBe('One step is left: ./brain jticket-setup, once jTicket answers at http://127.0.0.1:9.')
    })

    it('after a failed jTicket step, the same command again runs only it, and keeps the commit a run made before it could note it', async () => {
      const f = fakes()
      const target = join(tempDir('stub-setup-'), 'app')
      const url = await fakeJticket([])
      const args = ['new', 'brain', '--dir', target, '--base', '42800', '--no-nuxt-ui']
      const failed = await wizard(args, f, { JTICKET_URL: url, FAKE_FAIL: 'jticket-setup' })
      expect(failed.code).toBe(1)
      expect(failed.stderr).toMatch(/the jticket setup step failed: `\.\/brain jticket-setup` exited 3/)
      const first = commits(target)
      expect(first).toHaveLength(1)
      // As if the run had stopped between the commit and its note.
      const note = JSON.parse(readFileSync(join(target, NOTE_FILE), 'utf8'))
      writeFileSync(join(target, NOTE_FILE), JSON.stringify({ ...note, done: note.done.filter((s: string) => s !== 'commit') }))

      writeFileSync(f.log, '')
      const again = await wizard(args, f, { JTICKET_URL: url })
      expect(again.code, again.stderr).toBe(0)
      const real = execFileSync('realpath', [target], { encoding: 'utf8' }).trim()
      expect(pnpmCalls(f)).toEqual([SETUP(real)])
      expect(commits(target)).toEqual(first)
      expect(again.stdout).toContain(`committed as ${first[0]!.slice(0, 9)} on main`)
    })

    it('--smoke runs only those suites of the sweep, or none; --start-app-only starts the app container alone', async () => {
      const f = fakes()
      const target = join(tempDir('stub-smoke-'), 'app')
      const res = await wizard([...ARGS(target), '--smoke', 'check,unit', '--start-app-only'], f)
      expect(res.code, res.stderr).toBe(0)
      const real = execFileSync('realpath', [target], { encoding: 'utf8' }).trim()
      // The app-only start goes through the app's runner, like every other start step: the wizard asks docker only what it is.
      expect(pnpmCalls(f)).toEqual([...STARTED(real).slice(0, 2), `${real}|env|exec tsx ${real}/bin/up.ts --app-only`, SMOKE(real, '--only unit,check')])
      expect(f.calls().filter((c) => c.startsWith('docker|'))).toEqual(['docker|info --format {{.OperatingSystem}}'])
      expect(res.stdout).toContain('brain\'s app container is running alone: no database, no Caddy, no seed.')
      expect(commits(target)).toHaveLength(1)
      // The commit names the narrower smoke test, and that the whole gate has not run on it (TICK-1922).
      expect(git(target, 'log', '-1', '--format=%B')).toBe(commitMessage('brain', jsuiteCommit(ROOT), ['unit', 'check']).trim())
      expect(git(target, 'log', '-1', '--format=%B')).toContain('`./brain verification-sweep --only unit,check` alone (--smoke unit,check); the app\'s whole gate, `./brain verification-sweep --all`, has not run on it.')

      const none = fakes()
      const other = join(tempDir('stub-smoke-'), 'app')
      expect((await wizard([...ARGS(other), '--smoke', 'none'], none)).code).toBe(0)
      expect(pnpmCalls(none).some((c) => c.includes('verification-sweep'))).toBe(false)
      expect(commits(other)).toHaveLength(1)
      // No gate ran at all, and the commit says so: it cannot be read as one that passed it.
      expect(git(other, 'log', '-1', '--format=%B')).toContain('Smoke test before this commit: none (--smoke none); the app\'s whole gate, `./brain verification-sweep --all`, has not run on it.')
    })

    it('refuses --smoke or --start-app-only it cannot honour, before writing anything', async () => {
      expect(parseSmoke('e2e,unit')).toEqual({ suites: ['unit', 'e2e'] })
      expect(parseSmoke('none')).toEqual({ suites: [] })
      expect(parseSmoke('unit,lint')).toHaveProperty('problem')
      for (const [extra, why] of [
        [['--smoke', 'lint'], /--smoke takes the app sweep's suites/],
        [['--no-start', '--smoke', 'unit'], /--no-start runs no smoke test/],
        [['--no-start', '--smoke', 'unit', '--start-app-only'], /--no-start runs no smoke test; leave out --start-app-only/],
        [['--start-app-only'], /--start-app-only starts no database, which the whole gate needs/],
      ] as const) {
        const f = fakes()
        const parent = tempDir('stub-smoke-')
        const res = await wizard([...ARGS(join(parent, 'app')), ...extra], f)
        expect(res.code, extra.join(' ')).toBe(1)
        expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(why)])
        expect(readdirSync(parent)).toEqual([])
        expect(f.calls()).toEqual([])
      }
    })
  })

  it('stops at a failed step with one line that names it, and deletes nothing', async () => {
    for (const [fail, step, after] of [
      ['install', 'install', 'env.ts'],
      ['env.ts', 'env', 'up.ts'],
      ['up.ts', 'up', 'db-seed.ts'],
      ['db-seed.ts', 'migrate and seed', null],
    ] as const) {
      const f = fakes()
      const target = join(tempDir('stub-fail-'), 'app')
      const res = await wizard(['new', 'brain', '--dir', target, '--base', '42800', ...UNASKED], f, { FAKE_FAIL: fail })
      expect(res.code, fail).toBe(1)
      const lines = res.stderr.trim().split('\n')
      expect(lines, fail).toHaveLength(1)
      expect(lines[0]).toMatch(new RegExp(`^jsuite stub: the ${step} step failed: .* exited 3\\. Nothing was deleted`))
      if (after) expect(pnpmCalls(f).some((c) => c.includes(after)), fail).toBe(false)
      expect(res.stdout).not.toMatch(/is running/)
      // Everything the copy made is still there.
      const expected = stubFiles(join(ROOT, 'stub')).map((p) => renameText(p, 'brain'))
      for (const file of [...expected, '.env', '.git']) expect(existsSync(join(target, file)), `${fail}: ${file}`).toBe(true)
    }
  })

  it('refuses with one line when Docker is not OrbStack, before the copy', async () => {
    for (const env of [{ FAKE_DOCKER_OS: 'Docker Desktop' }, { FAKE_DOCKER_OS: '', FAKE_DOCKER_STATUS: '1' }] as Record<string, string>[]) {
      const f = fakes()
      const parent = tempDir('stub-docker-')
      const res = await wizard(['new', 'brain', '--dir', join(parent, 'app'), '--base', '42800', ...UNASKED], f, env)
      expect(res.code).toBe(1)
      const lines = res.stderr.trim().split('\n')
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(/OrbStack/)
      expect(readdirSync(parent)).toEqual([])
      expect(pnpmCalls(f)).toEqual([])
    }
  })

  it('with --no-start, stops after the copy: nothing installed or started, and Docker never asked', async () => {
    const f = fakes()
    const target = join(tempDir('stub-nostart-'), 'app')
    const res = await wizard(['new', 'brain', '--dir', target, '--base', '42800', ...UNASKED, '--no-start'], f, { FAKE_DOCKER_OS: 'Docker Desktop' })
    expect(res.code, res.stderr).toBe(0)
    expect(existsSync(join(target, 'app.json'))).toBe(true)
    expect(existsSync(join(target, '.env'))).toBe(true)
    expect(f.calls()).toEqual([])
    expect(res.stdout).toMatch(/Next: pnpm install --frozen-lockfile/)
    expect(res.stdout).not.toMatch(/is running/)
  })

  describe('continues a run that stopped', () => {
    // TICK-1684 (DOC-305): each finished step is noted in a gitignored file in
    // the folder, and the same command again goes on from the first step the
    // note does not have.
    const note = (target: string) => JSON.parse(readFileSync(join(target, NOTE_FILE), 'utf8'))
    const ARGS = (target: string) => ['new', 'brain', '--dir', target, '--base', '42800', ...UNASKED]

    it('after a failed install, the same command again starts at the install: nothing is copied again, and the note goes at the end', async () => {
      const f = fakes()
      const target = join(tempDir('stub-again-'), 'brain-app')
      const first = await wizard(ARGS(target), f, { FAKE_FAIL: 'install' })
      expect(first.code).toBe(1)
      expect(first.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^jsuite stub: the install step failed: .*Run the same command again to continue from that step\.$/)])

      // The note: the answers, and the four writes done; git ignores it by the wizard's line in the repo's exclude file, not by the app's .gitignore.
      expect(note(target)).toEqual({ name: 'brain', base: 42800, nuxtUi: false, smoke: null, appOnly: false, from: jsuiteCommit(ROOT), done: ['copy', 'app.json', '.env', 'git repo'] })
      expect(execFileSync('git', ['check-ignore', '--verbose', NOTE_FILE], { cwd: target, encoding: 'utf8' })).toMatch(/^\.git\/info\/exclude:\d+:/)
      expect(readFileSync(join(target, '.gitignore'), 'utf8')).not.toContain(NOTE_FILE)

      // Mark what the first run made: a copy run again would refuse the changed file.
      writeFileSync(join(target, 'README.md'), 'changed after the first run\n')
      const env = readFileSync(join(target, '.env'), 'utf8')
      writeFileSync(f.log, '')

      const again = await wizard(ARGS(target), f)
      expect(again.code, again.stderr).toBe(0)
      expect(again.stdout).toContain(`Continuing brain in ${target}: copy, app.json, .env, git repo finished before; going on from the install step.`)
      expect(again.stdout).not.toMatch(/files copied from stub/)
      expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe('changed after the first run\n')
      expect(readFileSync(join(target, '.env'), 'utf8')).toBe(env)
      const real = execFileSync('realpath', [target], { encoding: 'utf8' }).trim()
      expect(pnpmCalls(f)).toEqual([...STARTED(real), SMOKE(real)])
      expect(again.stdout.trimEnd().split('\n').slice(-5, -2)).toEqual(['brain is running:', '  https://brain.local', '  http://localhost:42800'])
      expect(existsSync(join(target, NOTE_FILE))).toBe(false)
      expect(readFileSync(join(target, '.git', 'info', 'exclude'), 'utf8')).not.toContain(NOTE_FILE)
    })

    it('notes each step as it finishes, and goes on from the first one not noted', async () => {
      const f = fakes()
      const target = join(tempDir('stub-again-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'up.ts' })).code).toBe(1)
      expect(note(target).done).toEqual(['copy', 'app.json', '.env', 'git repo', 'install', 'env'])
      writeFileSync(f.log, '')
      const again = await wizard(ARGS(target), f, { FAKE_FAIL: 'db-seed.ts' })
      expect(again.code).toBe(1)
      expect(again.stderr).toMatch(/the migrate and seed step failed/)
      expect(pnpmCalls(f).map((c) => c.split('|')[2])).toEqual([expect.stringMatching(/up\.ts$/), expect.stringMatching(/db-seed\.ts$/)])
      expect(note(target).done.slice(-1)).toEqual(['up'])
    })

    it('takes its answers from the note, and refuses another name or a flag that says otherwise', async () => {
      const f = fakes()
      const target = join(tempDir('stub-again-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'install' })).code).toBe(1)
      for (const [args, why] of [
        [['new', 'cortex', '--dir', target, ...UNASKED], /holds a run of the wizard for "brain" that has not finished; run it again with that name/],
        [['new', 'brain', '--dir', target, '--base', '42700', ...UNASKED], /began on the port block from 42800; continue with --base 42800/],
      ] as const) {
        const res = await wizard([...args], f)
        expect(res.code, args.join(' ')).toBe(1)
        expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(why)])
      }
      // Asked nothing past the folder: Nuxt UI and the block are the note's.
      writeFileSync(f.log, '')
      const res = await runWizard(['new', '--without-jticket'], {
        env: { PATH: `${f.bin}:${process.env.PATH}`, FAKE_LOG: f.log, FAKE_DOCKER_OS: 'OrbStack', JTICKET_URL: 'http://127.0.0.1:9' },
        input: `brain\n${target}\n`,
      })
      expect(res.code, res.stderr).toBe(0)
      expect(res.stdout).not.toContain('Add Nuxt UI?')
      expect(res.stdout).not.toContain('Port block base')
      expect(JSON.parse(readFileSync(join(target, 'app.json'), 'utf8')).portBase).toBe(42800)
    })

    it('leaves its own folder out of the name and block checks when jTicket has it registered, and no other', async () => {
      const f = fakes()
      const target = join(tempDir('stub-again-'), 'brain-app')
      // jTicket already knows the folder, as it knows brain-app; the first run writes its app.json.
      const url = await fakeJticket([target])
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'install', JTICKET_URL: url })).code).toBe(1)
      const again = await wizard(ARGS(target), f, { JTICKET_URL: url })
      expect(again.code, again.stderr).toBe(0)

      // Another folder that holds an unfinished run of the name keeps it.
      const other = join(tempDir('stub-again-'), 'other')
      expect((await wizard(ARGS(other), fakes(), { FAKE_FAIL: 'install' })).code).toBe(1)
      const elsewhere = join(tempDir('stub-again-'), 'new')
      const res = await wizard(ARGS(elsewhere), f, { JTICKET_URL: await fakeJticket([other]) })
      expect(res.code).toBe(1)
      expect(res.stderr.trim().split('\n')).toEqual([`jsuite stub: The name "brain" is taken: the codebase at ${other} is that app. Give another name.`])
      expect(existsSync(elsewhere)).toBe(false)
    })

    it('keeps an .env a run wrote before it stopped short of noting it', async () => {
      const f = fakes()
      const target = join(tempDir('stub-again-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'install' })).code).toBe(1)
      const env = readFileSync(join(target, '.env'), 'utf8')
      writeFileSync(join(target, NOTE_FILE), JSON.stringify({ ...note(target), done: ['copy', 'app.json'] }))
      const again = await wizard(ARGS(target), f)
      expect(again.code, again.stderr).toBe(0)
      expect(again.stdout).toContain('going on from the .env step')
      expect(readFileSync(join(target, '.env'), 'utf8')).toBe(env)
    })

    it('refuses the folder once its note is gone, and leaves it as it was', async () => {
      const f = fakes()
      const target = join(tempDir('stub-again-'), 'app')
      expect((await wizard(ARGS(target), f, { FAKE_FAIL: 'install' })).code).toBe(1)
      unlinkSync(join(target, NOTE_FILE))
      const before = walk(target).sort()
      writeFileSync(f.log, '')
      const res = await wizard(ARGS(target), f)
      expect(res.code).toBe(1)
      expect(res.stderr.trim().split('\n')).toEqual([expect.stringMatching(/already has content/)])
      expect(walk(target).sort()).toEqual(before)
      expect(pnpmCalls(f)).toEqual([])
    })
  })
})
