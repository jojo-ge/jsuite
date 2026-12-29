// `up`, `slot` and `nuke`, run against a fake `docker` first on PATH that
// answers `docker info` as the case asks and logs every call, with the ports
// compose was handed. Each case copies the commands into a scratch repo of its
// own and runs them with the stub's tsx.
import type { CommandResult } from './command-fixtures.js'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CADDYFILE, COMPOSE_FILE } from '../stack.js'
import { claimBlock, killCommands, releaseBlocks, runCommand } from './command-fixtures.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const scratch: string[] = []
const servers: http.Server[] = []

interface Repo { dir: string, base: number, log: string, envLog: string, fakes: string }

interface FakeDocker {
  /** What `docker info` says the operating system is. */
  os: string
  /** `docker info`'s exit status: not 0 is a Docker that does not answer. */
  infoStatus?: number
  /** `docker info` answers only after 30 s, longer than a case waits for it. */
  infoHangs?: boolean
  /** What `docker ps -aq` lists: a leftover container. */
  leftover?: string
  /** `docker rm`'s exit status. */
  rmStatus?: number
  /** The exit status of `docker compose … <subcommand>`, by subcommand: `up`, `down`. */
  composeStatus?: Record<string, number>
}

async function repoWith(docker: FakeDocker, { portBase, files = {} }: { portBase?: number, files?: Record<string, string> } = {}): Promise<Repo> {
  const base = portBase ?? await claimBlock()
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-stack-')))
  scratch.push(dir)
  fs.cpSync(path.join(root, 'bin'), path.join(dir, 'bin'), { recursive: true, filter: src => !src.includes('__tests__') })
  for (const f of ['package.json', COMPOSE_FILE, CADDYFILE, '.env.example'])
    fs.copyFileSync(path.join(root, f), path.join(dir, f))
  // `up` runs `bin/slot.ts` through its shebang, which takes tsx from here.
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ name: 'brain', portBase: base }))
  for (const [name, body] of Object.entries(files))
    fs.writeFileSync(path.join(dir, name), body)
  const fakes = path.join(dir, '.fakes')
  const log = path.join(dir, '.docker-calls')
  const envLog = path.join(dir, '.docker-env')
  fs.mkdirSync(fakes)
  fs.writeFileSync(path.join(fakes, 'docker'), [
    '#!/bin/sh',
    `echo "$*" >> '${log}'`,
    `[ "$1" = compose ] && echo "PORT_APP=$PORT_APP PORT_DB=$PORT_DB PORT_DB_TEST=$PORT_DB_TEST" >> '${envLog}'`,
    'if [ "$1" = info ]; then',
    ...(docker.infoHangs ? ['  sleep 30'] : []),
    `  [ ${docker.infoStatus ?? 0} -eq 0 ] || { echo 'Cannot connect to the Docker daemon' >&2; exit ${docker.infoStatus}; }`,
    `  echo '${docker.os}'`,
    'fi',
    `[ "$1" = ps ] && echo '${docker.leftover ?? ''}'`,
    `[ "$1" = rm ] && exit ${docker.rmStatus ?? 0}`,
    ...Object.entries(docker.composeStatus ?? {}).map(([sub, status]) => `[ "$1" = compose ] && case " $* " in *" ${sub} "*) exit ${status};; esac`),
    'exit 0',
  ].join('\n'))
  fs.chmodSync(path.join(fakes, 'docker'), 0o755)
  return { dir, base, log, envLog, fakes }
}

function run(repo: Repo, command: string, args: string[] = [], env: Record<string, string> = {}): Promise<CommandResult> {
  return runCommand(path.join(repo.dir, 'bin', `${command}.ts`), args, {
    cwd: repo.dir,
    env: { ...process.env, ...env, PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` },
  })
}

function calls(repo: Repo): string[] {
  return fs.existsSync(repo.log) ? fs.readFileSync(repo.log, 'utf8').trim().split('\n').filter(Boolean) : []
}

/** An HTTP server on the app's port of a block claimed for the case: the page `up` waits for. */
async function pageOnAClaimedBase(building = 0): Promise<number> {
  const base = await claimBlock()
  let asked = 0
  // A dev server that is still building answers 503 for its first `building` requests.
  const server = http.createServer((_, res) => {
    res.statusCode = ++asked <= building ? 503 : 200
    res.end('page')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(base, '127.0.0.1', resolve)
  })
  servers.push(server)
  return base
}

afterEach(async () => {
  await killCommands()
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
  await Promise.all(servers.splice(0).map(s => new Promise(resolve => s.close(resolve))))
  await releaseBlocks()
})

describe('run', () => {
  let repo: Repo
  let ended: Promise<unknown>
  /** What still holds the output of `run`'s command: tsx, or the script it runs in a child. `run` ends once neither does. */
  const left = () => Promise.race([ended.then(() => 'nothing'), new Promise(resolve => setImmediate(resolve, 'a process'))])
  beforeEach(async () => { repo = await repoWith({ os: 'OrbStack', infoHangs: true }) })

  // Each pair is one case cut short, which fails, and what the clean-up after
  // it left: the second reads what the first set, so `-t` has to pick both.
  it.fails('is cut short by a 1 ms limit', async () => {
    ended = run(repo, 'up')
    await ended
  }, 1)
  it('leaves no process behind after a 1 ms limit', async () => {
    expect(await left()).toBe('nothing')
  })

  let reached = false
  it.fails('is cut short once tsx has started the script', async () => {
    reached = false
    ended = run(repo, 'up')
    await vi.waitFor(() => expect(calls(repo)).toEqual(['info --format {{.OperatingSystem}}']), 20_000)
    reached = true
    throw new Error('the case fails here')
  }, 25_000)
  it('leaves no script behind that tsx had started', async () => {
    expect(reached).toBe(true)
    expect(await left()).toBe('nothing')
  })
})

describe('up', () => {
  it('starts the app\'s own project on the block\'s ports, waits for the page and names where it is', async () => {
    const base = await pageOnAClaimedBase()
    const repo = await repoWith({ os: 'OrbStack' }, { portBase: base })
    const result = await run(repo, 'up')
    expect(result.status, result.stderr).toBe(0)
    // Nothing else is started: no dashboard, no second project.
    expect(calls(repo)).toEqual([
      'info --format {{.OperatingSystem}}',
      `compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} up -d --wait`,
    ])
    expect(fs.readFileSync(repo.envLog, 'utf8').trim()).toBe(`PORT_APP=${base} PORT_DB=${base + 1} PORT_DB_TEST=${base + 2}`)
    expect(result.stdout).toContain('Ready: https://brain.local')
    expect(result.stdout).toContain(`http://localhost:${base}`)
  })
  it('waits while the dev server answers 503 as it builds', async () => {
    const base = await pageOnAClaimedBase(2)
    const repo = await repoWith({ os: 'OrbStack' }, { portBase: base })
    const started = Date.now()
    const result = await run(repo, 'up')
    expect(result.status, result.stderr).toBe(0)
    expect(Date.now() - started).toBeGreaterThan(1500)
    expect(result.stdout).toContain('Ready: https://brain.local')
  }, 20_000)
})

describe('up --app-only', () => {
  it('starts the app container of the app\'s own project alone, on the block\'s ports, and waits for no page', async () => {
    // Nothing listens on the app's port: a run that waited for the page would never end.
    const repo = await repoWith({ os: 'OrbStack' })
    const result = await run(repo, 'up', ['--app-only'])
    expect(result.status, result.stderr).toBe(0)
    // No database, no test database, no Caddy: compose starts the one service, with no dependency.
    expect(calls(repo)).toEqual([
      'info --format {{.OperatingSystem}}',
      `compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} up -d --wait --wait-timeout 300 --no-deps app`,
    ])
    expect(fs.readFileSync(repo.envLog, 'utf8').trim()).toBe(`PORT_APP=${repo.base} PORT_DB=${repo.base + 1} PORT_DB_TEST=${repo.base + 2}`)
    expect(result.stdout).toContain('brain\'s app container is up, alone.')
    expect(result.stdout).not.toContain('Waiting for the app')
  })

  it('refuses in one line, and starts nothing, when Docker is not OrbStack', async () => {
    const repo = await repoWith({ os: 'Docker Desktop' })
    const result = await run(repo, 'up', ['--app-only'])
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^up: Docker here is "Docker Desktop", not OrbStack\./)])
    expect(calls(repo)).toEqual(['info --format {{.OperatingSystem}}'])
  })

  it('a failed compose step is refused by stack-commands\' run, with compose\'s status', async () => {
    const repo = await repoWith({ os: 'OrbStack', composeStatus: { up: 3 } })
    const result = await run(repo, 'up', ['--app-only'])
    expect(result.status).toBe(3)
    expect(result.stderr.trim().split('\n')).toEqual([`up: \`docker compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} up -d --wait --wait-timeout 300 --no-deps app\` exited 3.`])
    expect(result.stdout).not.toContain('is up, alone')
  })

  it('refuses any other argument with exit 2, and runs nothing', async () => {
    for (const args of [['--all'], ['--app-only', '--all'], ['0']]) {
      const repo = await repoWith({ os: 'OrbStack' })
      const result = await run(repo, 'up', args)
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n')).toEqual([`up: takes no arguments but --app-only; got ${args.join(' ')}.`])
      expect(calls(repo)).toEqual([])
    }
  })
})

describe('up when Docker is not OrbStack', () => {
  for (const [label, command, args] of [['up', 'up', []], ['slot up 0', 'slot', ['up', '0']]] as const) {
    it(`${label} exits non-zero with one line that says why, and starts nothing`, async () => {
      const repo = await repoWith({ os: 'Docker Desktop' })
      const result = await run(repo, command, [...args])
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot up: Docker here is "Docker Desktop", not OrbStack\./)])
      expect(calls(repo)).toEqual(['info --format {{.OperatingSystem}}'])
    })
  }

  it('says so in one line when Docker does not answer, and starts nothing', async () => {
    const repo = await repoWith({ os: '', infoStatus: 1 })
    const result = await run(repo, 'up')
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot up: Docker is not answering \(Cannot connect to the Docker daemon\)\. The app needs OrbStack/)])
    expect(calls(repo).filter(c => c.startsWith('compose'))).toEqual([])
  })
})

describe('a bad app.json', () => {
  // `up` is `slot up 0`, so its refusal names that command.
  const commands = [
    ['up', 'up', [], 'slot up'],
    ['slot up 0', 'slot', ['up', '0'], 'slot up'],
    ['slot down 0', 'slot', ['down', '0'], 'slot down'],
    ['nuke', 'nuke', ['--yes'], 'nuke'],
  ] as const
  for (const [what, appJson, why] of [
    ['not JSON', '{ "name": ', /Cannot read app\.json/],
    ['a bad name', JSON.stringify({ name: 'Not A Name', portBase: 25600 }), /name/i],
  ] as const) {
    for (const [label, command, args, refusedAs] of commands) {
      it(`${label} refuses in one line when app.json is ${what}, and runs nothing`, async () => {
        const repo = await repoWith({ os: 'OrbStack' }, { files: { 'app.json': appJson } })
        const result = await run(repo, command, [...args])
        expect(result.status).toBe(1)
        expect(result.stdout).toBe('')
        const lines = result.stderr.trim().split('\n')
        expect(lines).toEqual([expect.stringMatching(new RegExp(`^${refusedAs}: `))])
        expect(lines[0]).toMatch(why)
        expect(calls(repo)).toEqual([])
      })
    }
  }
})

describe('slot', () => {
  // One case each: a spawn of tsx takes long enough that ten in one case came near its time limit.
  it.each([
    ['up', '1'],
    ['down', '4'],
    ['up', '5'],
    ['up', 'x'],
    ['up'],
    ['down', '0', '1'],
    ['migrate', '1'],
    ['seed', '3'],
    ['seed', '0', '1'],
    ['nope'],
  ].map(args => [args.join(' '), args] as const))('refuses `slot %s` in one line, and runs nothing: no slot made yet, or no such environment or command', async (_, args) => {
    const repo = await repoWith({ os: 'OrbStack' })
    const result = await run(repo, 'slot', args)
    expect(result.status).toBe(2)
    expect(result.stderr.trim().split('\n')).toHaveLength(1)
    expect(calls(repo)).toEqual([])
  })

  it('stops the main stack\'s project with down 0', async () => {
    const repo = await repoWith({ os: 'OrbStack' })
    expect((await run(repo, 'slot', ['down', '0'])).status).toBe(0)
    expect(calls(repo)).toEqual([`compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} stop`])
  })

  it('migrates the main stack\'s database with migrate 0, and seeds it with seed 0 by dropping, migrating and seeding', async () => {
    const repo = await repoWith({ os: 'OrbStack' })
    expect((await run(repo, 'slot', ['migrate', '0'])).status).toBe(0)
    expect((await run(repo, 'slot', ['seed', '0'])).status).toBe(0)
    const exec = `compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} exec`
    const inApp = calls(repo).filter(c => c !== 'info --format {{.OperatingSystem}}')
    expect(inApp.every(c => c.startsWith(exec) && c.includes(' app pnpm exec tsx server/database/')), inApp.join('\n')).toBe(true)
    expect(inApp.map(c => c.split('server/database/')[1])).toEqual(['migrate-cli.ts', 'drop-all.ts', 'migrate-cli.ts', 'seed.ts'])
  })

  it('refuses migrate 0 and seed 0 when Docker is not OrbStack, and runs nothing in the app', async () => {
    const repo = await repoWith({ os: 'Docker Desktop' })
    for (const command of ['migrate', 'seed']) {
      const result = await run(repo, 'slot', [command, '0'])
      expect(result.status, command).toBe(1)
      expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(new RegExp(`^slot ${command}: Docker here is "Docker Desktop", not OrbStack\\.`))])
    }
    expect(calls(repo).filter(c => c.startsWith('compose'))).toEqual([])
  })
})

describe('nuke', () => {
  it('removes the app\'s own project with its volumes, and looks for leftovers by its label alone', async () => {
    const repo = await repoWith({ os: 'OrbStack' })
    const result = await run(repo, 'nuke', ['--yes'])
    expect(result.status, result.stderr).toBe(0)
    expect(calls(repo)).toEqual([
      `compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} down -v --remove-orphans`,
      'ps -aq --filter label=com.docker.compose.project=brain',
      'network ls -q --filter label=com.docker.compose.project=brain',
      'volume ls -q --filter label=com.docker.compose.project=brain',
    ])
  })

  it('removes a leftover compose could not reach, and fails when it cannot', async () => {
    const removed = await repoWith({ os: 'OrbStack', leftover: 'c1' })
    expect((await run(removed, 'nuke', ['--yes'])).status).toBe(0)
    expect(calls(removed)).toContain('rm -f c1')
    const stuck = await repoWith({ os: 'OrbStack', leftover: 'c1', rmStatus: 5 })
    const result = await run(stuck, 'nuke', ['--yes'])
    expect(result.status).toBe(5)
    expect(result.stderr.trim().split('\n')).toEqual(['nuke: some of brain\'s leftovers could not be removed; see above.'])
    expect(result.stdout).not.toContain('is gone')
  })

  it('names the app\'s project even when the shell or .env names another', async () => {
    const repo = await repoWith({ os: 'OrbStack' }, { files: { '.env': 'COMPOSE_PROJECT_NAME=other\n' } })
    expect((await run(repo, 'nuke', ['--yes'], { COMPOSE_PROJECT_NAME: 'brain-slot-1' })).status).toBe(0)
    for (const call of calls(repo))
      expect(call).toMatch(/(-p brain |project=brain$)/)
  })

  it('removes nothing without a "yes" when there is no terminal to ask in, refused in confirmRemoval\'s own words', async () => {
    const repo = await repoWith({ os: 'OrbStack' })
    const result = await run(repo, 'nuke')
    expect(result.status).toBe(2)
    expect(result.stderr.trim().split('\n')).toEqual(['nuke: removing brain\'s containers and volumes needs a "yes": pass --yes when there is no terminal to ask in.'])
    expect(calls(repo)).toEqual([])
  })

  it('refuses an argument it does not take with exit 2, and runs nothing', async () => {
    const repo = await repoWith({ os: 'OrbStack' })
    const result = await run(repo, 'nuke', ['--yes', '--all'])
    expect(result.status).toBe(2)
    expect(result.stderr.trim().split('\n')).toEqual(['nuke: takes no arguments but --yes; got --all.'])
    expect(calls(repo)).toEqual([])
  })

  it('still looks for leftovers when compose down fails, then exits with compose\'s status in one line', async () => {
    const repo = await repoWith({ os: 'OrbStack', composeStatus: { down: 4 } })
    const result = await run(repo, 'nuke', ['--yes'])
    expect(result.status).toBe(4)
    expect(result.stderr.trim().split('\n')).toEqual([`nuke: \`docker compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} down -v --remove-orphans\` exited 4.`])
    expect(calls(repo)).toContain('volume ls -q --filter label=com.docker.compose.project=brain')
    expect(result.stdout).not.toContain('is gone')
  })
})

// The main stack's commands are the stack commands' too: one way to refuse
// and one way to spawn (stack-commands.ts), so an edit to either reaches every
// command at once.
describe('the main stack\'s commands refuse and spawn as the other stack commands do', () => {
  it('a failed compose step in up is refused by stack-commands\' run, as in slot up <n>, with compose\'s status', async () => {
    const repo = await repoWith({ os: 'OrbStack', composeStatus: { up: 3 } })
    const result = await run(repo, 'up')
    expect(result.status).toBe(3)
    expect(result.stderr.trim().split('\n')).toEqual([`slot up: \`docker compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} up -d --wait\` exited 3.`])
    expect(result.stdout).not.toContain('Waiting for the app')
  })

  it('a failed compose stop in slot down 0 is refused the same way, with compose\'s status', async () => {
    const repo = await repoWith({ os: 'OrbStack', composeStatus: { stop: 6 } })
    const result = await run(repo, 'slot', ['down', '0'])
    expect(result.status).toBe(6)
    expect(result.stderr.trim().split('\n')).toEqual([`slot down: \`docker compose -p brain -f ${repo.dir}/docker-compose.yml --project-directory ${repo.dir} stop\` exited 6.`])
  })

  it('main-stack.ts keeps no spawn helper or refusal printer of its own', () => {
    const source = fs.readFileSync(path.join(root, 'bin', 'lib', 'main-stack.ts'), 'utf8')
    expect(source).not.toMatch(/node:child_process/)
    expect(source).not.toMatch(/console\.error|function refuse\b|orbstackProblem/)
    expect(source).toMatch(/from '\.\/stack-commands\.js'/)
  })
})
