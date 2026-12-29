// Every vitest project gives a test 20 s or more (TEST_TIMEOUT_MS,
// vitest.unit.config.ts). A project that names no `testTimeout` gets vitest's
// own 5 s, which stopped tests that were only slow. vitest itself resolves the
// two configs here, so a limit that never reaches a project fails too.
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createVitest } from 'vitest/node'

const root = fileURLToPath(new URL('../..', import.meta.url))
const LEAST_MS = 20_000

/** Each project of `config`, with the test time limit vitest resolves for it. */
async function timeouts(config: string): Promise<Record<string, number>> {
  const vitest = await createVitest('test', { root, config, watch: false, run: true })
  try {
    return Object.fromEntries(vitest.projects.map(project => [project.name, project.config.testTimeout]))
  }
  finally {
    await vitest.close()
  }
}

describe('the time limit of a test', () => {
  it.each([
    ['vitest.config.ts', ['nuxt', 'server', 'unit']],
    ['vitest.unit.config.ts', ['unit']],
  ])('is 20 s or more in every project of %s', async (config, projects) => {
    const limits = await timeouts(config)
    expect(Object.keys(limits).sort()).toEqual(projects)
    expect(Object.entries(limits).filter(([, ms]) => ms < LEAST_MS)).toEqual([])
  })
})
