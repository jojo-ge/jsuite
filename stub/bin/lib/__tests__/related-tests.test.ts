import type { StackContext } from '../docker.js'
import type { DockerRun } from '../stack.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { unitProject } from '../../../vitest.unit.config.js'
import { listRelatedTests, noRelatedTests, parseRelatedOutput, RELATED_PREFIX, RELATED_PROBE, RELATED_PROBE_LIMIT_MS, RELATED_PROJECTS, RELATED_SUITES, relatedSources } from '../related-tests.js'
import { SUITES } from '../verification-sweep.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

const main: Pick<StackContext, 'app' | 'compose' | 'projectDir'> = {
  app: { name: 'brain', portBase: 21000 },
  projectDir: '/code/brain',
  compose: ['compose', '-p', 'brain', '-f', '/code/brain/docker-compose.yml', '--project-directory', '/code/brain'],
}

describe('RELATED_PROJECTS', () => {
  it('covers the three vitest suites, and neither check nor e2e', () => {
    expect(RELATED_SUITES).toEqual(['unit', 'be', 'fe'])
  })

  it('names the vitest project each suite\'s script runs', () => {
    for (const suite of RELATED_SUITES) {
      const script = SUITES.find(s => s.name === suite)!.script
      const source = fs.readFileSync(path.join(repoRoot, 'bin', script), 'utf8')
      // `test-unit` runs a config of one project, so it names the file.
      if (suite === 'unit')
        expect(source, script).toContain('\'--config\', \'vitest.unit.config.ts\'')
      else
        expect(source, script).toContain(`'--project', '${RELATED_PROJECTS[suite]}'`)
    }
    expect(unitProject.test.name).toBe(RELATED_PROJECTS.unit)
  })
})

describe('relatedSources', () => {
  it('asks about every changed path once, a rename under both names', () => {
    expect(relatedSources([
      'server/services/note.service.ts',
      { from: 'app/utils/old.ts', to: 'app/utils/new.ts' },
      'server/services/note.service.ts',
      'package.json',
    ])).toEqual(['server/services/note.service.ts', 'app/utils/old.ts', 'app/utils/new.ts', 'package.json'])
  })

  it('is empty for no change', () => {
    expect(relatedSources([])).toEqual([])
  })
})

describe('parseRelatedOutput', () => {
  const line = (answer: unknown) => `${RELATED_PREFIX}${JSON.stringify(answer)}\n`

  it('reads the probe\'s line as the spec files of each suite, sorted, by its vitest project', () => {
    expect(parseRelatedOutput(`noise\n${line({
      server: ['test/server/services/note.service.test.ts'],
      nuxt: ['test/nuxt/notes-page.test.ts', 'app/composables/notes/note-writes.test.ts', 'test/nuxt/notes-page.test.ts'],
    })}`)).toEqual({
      unit: [],
      be: ['test/server/services/note.service.test.ts'],
      fe: ['app/composables/notes/note-writes.test.ts', 'test/nuxt/notes-page.test.ts'],
    })
  })

  it('gives every suite an empty list when nothing is related', () => {
    expect(parseRelatedOutput(line({}))).toEqual(noRelatedTests())
  })

  it('leaves out a vitest project no suite runs', () => {
    expect(parseRelatedOutput(line({ unit: ['test/unit/a.test.ts'], browser: ['test/browser/b.test.ts'] }))).toEqual({ unit: ['test/unit/a.test.ts'], be: [], fe: [] })
  })

  it.each([
    ['no line at all', 'vitest said something else\n'],
    ['a line that is no JSON', `${RELATED_PREFIX}{nope\n`],
    ['a list where the projects go', line(['test/unit/a.test.ts'])],
    ['a project whose files are no list', line({ unit: 'test/unit/a.test.ts' })],
    ['a file that is no path', line({ server: ['test/server/a.test.ts', 7] })],
  ])('is null for %s', (_, stdout) => {
    expect(parseRelatedOutput(stdout)).toBeNull()
  })
})

describe('listRelatedTests', () => {
  it('runs the probe in the app container, with no TTY, on the changed files', () => {
    const calls: { args: string[], cwd: string }[] = []
    const run: DockerRun = (args, cwd) => {
      calls.push({ args, cwd })
      return { status: 0, stdout: `${RELATED_PREFIX}{"unit":["test/unit/a.test.ts"]}\n`, stderr: 'vitest booted\n' }
    }
    expect(listRelatedTests(main, ['app/utils/a.ts', 'package.json'], run)).toEqual({ ok: true, tests: { unit: ['test/unit/a.test.ts'], be: [], fe: [] } })
    // The probe carries a suite tag of its own, by which a stopped one's processes are found.
    expect(calls).toEqual([{
      args: [...main.compose, 'exec', '-T', '-e', expect.stringMatching(/^BRAIN_SUITE_TAG=[\w-]{36}$/), 'app', 'pnpm', 'exec', 'tsx', RELATED_PROBE, 'app/utils/a.ts', 'package.json'],
      cwd: '/code/brain',
    }])
  })

  it('reports a probe stopped at its limit, kills what it left in the container by its tag, and gives no list', () => {
    const calls: string[][] = []
    const run: DockerRun = (args) => {
      calls.push(args)
      // The stopped docker client has no exit status; the kill script answers with its count.
      return calls.length === 1 ? { status: null, stdout: '', stderr: '' } : { status: 0, stdout: '3\n', stderr: '' }
    }
    const listing = listRelatedTests(main, ['app/utils/a.ts'], run)
    expect(RELATED_PROBE_LIMIT_MS).toBe(5 * 60_000)
    expect(listing).toEqual({ ok: false, error: `${RELATED_PROBE}: it did not end within 5m00s and was stopped; 3 process(es) it left in the app container were killed` })
    const tag = calls[0]!.find(arg => arg.startsWith('BRAIN_SUITE_TAG='))!.split('=')[1]
    expect(calls[1]!.slice(-2)).toEqual(['BRAIN_SUITE_TAG', tag])
  })

  it('asks nothing for no changed file', () => {
    const run: DockerRun = () => {
      throw new Error('the probe ran')
    }
    expect(listRelatedTests(main, [], run)).toEqual({ ok: true, tests: noRelatedTests() })
  })

  it('reports a probe that failed, with the end of what it said, and gives no list', () => {
    const run: DockerRun = () => ({ status: 1, stdout: '', stderr: 'Error: Cannot find module vitest/node\n    at load\n' })
    const listing = listRelatedTests(main, ['app/utils/a.ts'], run)
    expect(listing.ok).toBe(false)
    expect(listing).toMatchObject({ error: expect.stringContaining(`${RELATED_PROBE}: it exited 1`) })
    expect(listing).toMatchObject({ error: expect.stringContaining('Error: Cannot find module vitest/node') })
  })

  it('reports a probe that exited 0 with no answer, and does not read it as nothing related', () => {
    const run: DockerRun = () => ({ status: 0, stdout: 'no line here\n', stderr: '' })
    expect(listRelatedTests(main, ['app/utils/a.ts'], run)).toMatchObject({ ok: false, error: expect.stringContaining('it printed no answer') })
  })
})

/**
 * The probe itself, on this app's own tree: vitest's answer for the note
 * example and for the vitest configs. It boots vitest once per case, in a
 * process of its own, so these five cases are the whole of it; the rules
 * around the answer are specified above.
 */
describe('the probe, on the real tree', () => {
  const TSX = path.join(repoRoot, 'node_modules', '.bin', 'tsx')
  const PROBE_TIMEOUT_MS = 120_000

  function probe(...files: string[]) {
    const result = spawnSync(TSX, [RELATED_PROBE, ...files], { cwd: repoRoot, encoding: 'utf8', timeout: PROBE_TIMEOUT_MS })
    expect(result.status, result.stderr).toBe(0)
    return parseRelatedOutput(result.stdout)
  }

  it('relates a service to its backend spec, and to no frontend spec', () => {
    const related = probe('server/services/note.service.ts')
    expect(related?.be).toContain('test/server/services/note.service.test.ts')
    expect(related?.fe).toEqual([])
    // The answer holds spec files only, each one the suite's own.
    expect(related?.be.every(file => file.startsWith('test/server/'))).toBe(true)
  }, PROBE_TIMEOUT_MS)

  it('relates a route file changed alone to the route spec that serves it', () => {
    const related = probe('server/routes/api/notes/index.get.ts')
    // The spec loads each route by a literal import(); a path built at run time would relate it to none.
    expect(related?.be).toContain('test/server/routes/notes.test.ts')
    expect(related?.unit).toEqual([])
    expect(related?.fe).toEqual([])
  }, PROBE_TIMEOUT_MS)

  it('relates a changed spec to itself, a client util to the frontend specs that reach it, and package.json to nothing', () => {
    const related = probe('test/unit/failure.test.ts', 'app/utils/api-fetch.ts', 'package.json', 'README.md')
    // Without the emptied `forceRerunTriggers`, package.json would relate every spec of every suite.
    expect(related?.unit).toEqual(['test/unit/failure.test.ts'])
    expect(related?.be).toEqual([])
    expect(related?.fe).toContain('test/nuxt/notes-page.test.ts')
  }, PROBE_TIMEOUT_MS)

  it.each(['vitest.config.ts', 'vitest.unit.config.ts'])('relates %s changed alone to the spec that holds its time limits', (config) => {
    expect(probe(config)?.unit).toContain('test/unit/vitest-timeouts.test.ts')
  }, PROBE_TIMEOUT_MS)
})
