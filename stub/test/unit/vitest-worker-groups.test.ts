import { describe, expect, it } from 'vitest'
import config from '~~/vitest.config'

// vitest 4 schedules the projects of one run in groups by
// `sequence.groupOrder`, and refuses to start when two projects in one group
// resolve different `maxWorkers`. The bin/ runners pass `--project`, so only a
// run that schedules two projects (a bare `vitest`, a path list that hits both)
// sees the error. This spec holds the config to the rule without running one.

interface ProjectTest {
  name?: string
  maxWorkers?: number | string
  fileParallelism?: boolean
  isolate?: boolean
  sequence?: { groupOrder?: number }
}

// Mirrors `groupSpecs` in vitest 4.1: a project with no file parallelism, the
// default isolation and the default group order runs in a sequential group of
// its own, so it is never compared. Every other project joins the group of its
// `groupOrder` (default 0), and an unset `maxWorkers` is vitest's default.
function workerGroupClashes(projects: ProjectTest[]): string[] {
  const groups = new Map<number, { name: string, maxWorkers: string }>()
  const clashes: string[] = []
  for (const project of projects) {
    const order = project.sequence?.groupOrder ?? 0
    const maxWorkers = project.fileParallelism === false ? '1' : String(project.maxWorkers ?? 'default')
    if (order === 0 && project.isolate !== false && maxWorkers === '1')
      continue
    const first = groups.get(order)
    if (!first)
      groups.set(order, { name: project.name ?? '?', maxWorkers })
    else if (first.maxWorkers !== maxWorkers)
      clashes.push(`groupOrder ${order}: "${first.name}" (${first.maxWorkers}) and "${project.name}" (${maxWorkers})`)
  }
  return clashes
}

describe('vitest.config.ts worker groups', () => {
  it('never puts two projects with different maxWorkers in one groupOrder', () => {
    const projects = (config.test?.projects ?? []) as Array<{ test?: ProjectTest }>
    const tests = projects.map(project => project.test ?? {})

    expect(tests.map(test => test.name)).toEqual(['unit', 'nuxt', 'server'])
    expect(workerGroupClashes(tests)).toEqual([])
  })

  // The backend suite's worker cap: every spec file shares the one test
  // database, and the clean before each test deletes with foreign-key checks
  // off, so two files side by side would leave each other orphans.
  it('runs the server project one file at a time', () => {
    const projects = (config.test?.projects ?? []) as Array<{ test?: ProjectTest }>
    const server = projects.map(project => project.test ?? {}).find(test => test.name === 'server')

    expect(server?.fileParallelism).toBe(false)
    expect(server?.maxWorkers).toBeUndefined()
  })

  describe('workerGroupClashes', () => {
    it('names a capped project beside an uncapped one at the default order', () => {
      expect(workerGroupClashes([{ name: 'unit' }, { name: 'nuxt', maxWorkers: '50%' }]))
        .toEqual(['groupOrder 0: "unit" (default) and "nuxt" (50%)'])
    })

    it('passes the same pair once the capped project has its own order', () => {
      expect(workerGroupClashes([{ name: 'unit' }, { name: 'nuxt', maxWorkers: '50%', sequence: { groupOrder: 1 } }]))
        .toEqual([])
    })

    it('passes two projects that share an order and a cap', () => {
      expect(workerGroupClashes([{ name: 'a', maxWorkers: 2 }, { name: 'b', maxWorkers: 2 }])).toEqual([])
    })

    it('leaves a sequential project out of the default group', () => {
      expect(workerGroupClashes([{ name: 'unit' }, { name: 'server', fileParallelism: false }])).toEqual([])
    })

    it('compares a sequential project that names an order', () => {
      expect(workerGroupClashes([{ name: 'unit', sequence: { groupOrder: 2 } }, { name: 'server', fileParallelism: false, sequence: { groupOrder: 2 } }]))
        .toEqual(['groupOrder 2: "unit" (default) and "server" (1)'])
    })

    it('compares a single-worker project that is not isolated', () => {
      expect(workerGroupClashes([{ name: 'unit' }, { name: 'shared', maxWorkers: 1, isolate: false }]))
        .toEqual(['groupOrder 0: "unit" (default) and "shared" (1)'])
    })
  })
})
