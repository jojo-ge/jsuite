import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { importPath } from './fixtures/imports'

// A constant read across an import cycle is there or not by which module loads
// first. The rules in app/utils grew one of eleven modules round the engine
// (TICK-2155); none is left but the pair named below.

const dir = 'app/utils'
const modules = readdirSync(join(__dirname, '..', dir)).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`)

/** A graph holds its run, and the run's rules read the graph: they read each other inside functions only. */
const KNOWN = [`${dir}/graphRun.ts`, `${dir}/graphs.ts`]

describe('app/utils imports one way', () => {
  it('no module leads back to itself, but the known pair', () => {
    expect(modules).toContain(`${dir}/hitlHold.ts`)
    const cycles = modules.map((m) => importPath(m, m)).filter((p) => !!p && !KNOWN.includes(p[0]!))
    expect(cycles).toEqual([])
    for (const m of KNOWN) expect(new Set(importPath(m, m))).toEqual(new Set(KNOWN))
  })

  it.each(['hitlHold', 'asideRules', 'setAside', 'takenIn', 'graphQuestions'])("%s doesn't lead to what imports it", (name) => {
    expect(importPath(`${dir}/${name}.ts`, `${dir}/${name}.ts`)).toBeNull()
  })

  it('the set-aside and take-in rules, and their words, load without the engine (TICK-2153)', () => {
    for (const name of ['hitlHold', 'asideRules', 'setAside', 'takenIn']) expect(importPath(`${dir}/${name}.ts`, `${dir}/autoLoop.ts`), name).toBeNull()
    expect(importPath(`${dir}/autoLoop.ts`, `${dir}/asideRules.ts`)).toHaveLength(2)
  })
})

describe('app/utils/tracker.ts, which server code reads (TICK-2102)', () => {
  const files = (root: string): string[] =>
    readdirSync(join(__dirname, '..', root), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.ts'))
      .map((f) => relative(join(__dirname, '..'), join(f.parentPath, f.name)))

  it("no server file, and nothing in app/utils, imports a composable: Nuxt's app-side auto-imports are not there", () => {
    const reads = [...files('server'), ...modules].filter((f) => /from '[^']*composables\//.test(readFileSync(join(__dirname, '..', f), 'utf8')))
    expect(reads).toEqual([])
    expect(files('server').length).toBeGreaterThan(100)
  })
})
