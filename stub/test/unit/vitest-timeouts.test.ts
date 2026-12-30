// Every vitest project gives a test 20 s or more (TEST_TIMEOUT_MS,
// vitest.unit.config.ts). A project that names no `testTimeout` gets vitest's
// own 5 s, which stopped tests that were only slow. vitest itself resolves the
// two configs here, so a limit that never reaches a project fails too. They are
// imported as well as named: `createVitest` takes a path, which is no import,
// and a light sweep runs only the specs that import a changed file.
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createVitest } from 'vitest/node'
import config from '~~/vitest.config'
import { unitProject } from '~~/vitest.unit.config'

const root = fileURLToPath(new URL('../..', import.meta.url))
const LEAST_MS = 20_000

/** Each project of the config `file`, with the test time limit vitest resolves for it. */
async function timeouts(file: string): Promise<Record<string, number>> {
  const vitest = await createVitest('test', { root, config: file, watch: false, run: true })
  try {
    return Object.fromEntries(vitest.projects.map(project => [project.name, project.config.testTimeout]))
  }
  finally {
    await vitest.close()
  }
}

/** The names of the projects `vitest.config.ts` lists. */
const projectNames = (config.test?.projects as Array<{ test: { name: string } }>).map(project => project.test.name)

describe('the time limit of a test', () => {
  it.each([
    ['vitest.config.ts', projectNames],
    ['vitest.unit.config.ts', [unitProject.test.name]],
  ])('is 20 s or more in every project of %s', async (file, projects) => {
    const limits = await timeouts(file)
    expect(Object.keys(limits).sort()).toEqual([...projects].sort())
    expect(Object.entries(limits).filter(([, ms]) => ms < LEAST_MS)).toEqual([])
  })
})
