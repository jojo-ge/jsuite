import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fileImports, importChain, importClosure, readSourceTree, resolveSpecifier } from '../import-graph.js'

const tree = (files: Record<string, string>) => new Map(Object.entries(files))

describe('fileImports', () => {
  const specifiers = (source: string, file = 'a.ts') => fileImports(file, source).specifiers.sort()

  it('reads static imports, side-effect imports and re-exports', () => {
    expect(specifiers([
      'import a from \'./a\'',
      'import { b } from "./b"',
      'import * as c from \'./c\'',
      'import \'./d\'',
      'export { e } from \'./e\'',
      'export * from \'./f\'',
    ].join('\n'))).toEqual(['./a', './b', './c', './d', './e', './f'])
  })

  it('counts a type import and an inline import type', () => {
    expect(specifiers([
      'import type { A } from \'~~/server/types/a\'',
      'import { type B } from \'#shared/b\'',
      'let c: import(\'~~/server/types/c\').C',
      'type D = typeof import(\'./d\')',
    ].join('\n'))).toEqual(['#shared/b', './d', '~~/server/types/a', '~~/server/types/c'])
  })

  it('sees a dynamic import, on one line or over several, and a require', () => {
    expect(specifiers([
      'const a = await import(\'./a\')',
      'const b = () => import(\n  \'./b\',\n)',
      'const c = require(\'./c\')',
      'const d = await import(`./d`)',
    ].join('\n'))).toEqual(['./a', './b', './c', './d'])
  })

  it('counts a module a spec names for vitest to load', () => {
    expect(specifiers([
      'vi.mock(\'~/composables/a\', () => ({}))',
      'vi.doMock("~/composables/b")',
      'const c = await vi.importActual<typeof import(\'~/composables/c\')>(\'~/composables/c\')',
    ].join('\n'))).toEqual(['~/composables/a', '~/composables/b', '~/composables/c'])
  })

  it('ignores an import that a comment or a string only mentions', () => {
    expect(specifiers('// import x from \'./commented\'\n/* import(\'./also\') */\nconst s = \'no import here\'')).toEqual([])
  })

  it('reads every script block of a .vue file, and nothing of its template', () => {
    const source = [
      '<script lang="ts">',
      'import a from \'./a\'',
      '</script>',
      '<script setup lang="ts">',
      'import B from \'~/components/B.vue\'',
      '</script>',
      '<template><p>import c from \'./c\'</p></template>',
    ].join('\n')
    expect(specifiers(source, 'app/pages/x.vue')).toEqual(['./a', '~/components/B.vue'])
  })

  it('reports an import() of a computed path, and not one of a plain string', () => {
    const { opaque, specifiers: named } = fileImports('a.ts', [
      'await import(file)',
      'await import(path.join(dir, name))',
      'await import(`./routes/${name}`)',
      'const label = `${count} of ${names.map(n => `<${n}>`).join()} and an import(mention)`',
      'await import(\'./routes/\' + name)',
      'await import (spaced)',
      'await import(\'./plain\')',
      'await import(\n  \'./spread\',\n)',
      '// dynamic `import()` on purpose, and prose with import (a bracket) in it',
      'const url = import.meta.url',
    ].join('\n'))
    expect(opaque).toEqual(['file', 'path.join(dir, name', '`./routes/${name}`', '\'./routes/\' + name', 'spaced'])
    // The scan still names the string a joined path starts with. It resolves to no file, so the walk reports it.
    expect(named.sort()).toEqual(['./plain', './routes/', './spread'])
  })
})

describe('resolveSpecifier', () => {
  const files = tree({
    'app/utils/a.ts': '',
    'app/components/B.vue': '',
    'layers/ui/app/utils/cn.ts': '',
    'server/types/index.ts': '',
    'server/utils/backfill.ts': '',
    'server/routes/.well-known/assetlinks.json.get.ts': '',
    'shared/mode.ts': '',
    'shared/data.json': '',
    'bin/lib/docker.ts': '',
    'app/assets/logo.svg': '',
    'nuxt.config.ts': '',
  })
  const resolve = (specifier: string, from = 'app/pages/x.vue') => resolveSpecifier(specifier, from, files)

  it.each([
    ['~/utils/a', 'app/utils/a.ts'],
    ['@/utils/a', 'app/utils/a.ts'],
    ['~~/server/utils/backfill', 'server/utils/backfill.ts'],
    ['@@/server/utils/backfill', 'server/utils/backfill.ts'],
    ['#shared/mode', 'shared/mode.ts'],
    ['#server/utils/backfill', 'server/utils/backfill.ts'],
    ['#layers/ui/app/utils/cn', 'layers/ui/app/utils/cn.ts'],
    ['~/components/B.vue', 'app/components/B.vue'],
    ['../utils/a', 'app/utils/a.ts'],
    ['../../nuxt.config', 'nuxt.config.ts'],
    ['~~/server/types', 'server/types/index.ts'],
    ['#shared/data.json', 'shared/data.json'],
    ['~/assets/logo.svg?raw', 'app/assets/logo.svg'],
  ])('%s → %s', (specifier, file) => {
    expect(resolve(specifier)).toEqual({ kind: 'file', file })
  })

  it('reads an emitted .js name as the .ts file behind it', () => {
    expect(resolve('./lib/docker.js', 'bin/check.ts')).toEqual({ kind: 'file', file: 'bin/lib/docker.ts' })
  })

  it('resolves a file whose own name has dots', () => {
    expect(resolve('../../../server/routes/.well-known/assetlinks.json.get', 'test/server/routes/x.test.ts'))
      .toEqual({ kind: 'file', file: 'server/routes/.well-known/assetlinks.json.get.ts' })
  })

  it.each(['vue', '@nuxt/kit', 'node:fs', '#imports', '#app', '#build/types', 'virtual:x'])('%s is external', (specifier) => {
    expect(resolve(specifier)).toEqual({ kind: 'external' })
  })

  it('reports a relative or aliased import that names no file', () => {
    expect(resolve('~/utils/gone')).toEqual({ kind: 'unresolved', tried: 'app/utils/gone' })
    expect(resolve('./gone')).toEqual({ kind: 'unresolved', tried: 'app/pages/gone' })
    expect(resolve('../../../outside')).toEqual({ kind: 'unresolved', tried: '../../../outside' })
  })
})

describe('importClosure', () => {
  const files = tree({
    'app/a.ts': 'import { b } from \'./b\'\nimport { ext } from \'vue\'',
    'app/b.ts': 'export const b = () => import(\'~~/server/c\')',
    'server/c.ts': 'import \'./d\'\nimport \'./gone\'\nconst later = (name: string) => import(name)',
    'server/d.ts': 'import { a } from \'~/a\'',
    'server/unreached.ts': 'import \'./d\'',
    'shared/data.json': '',
  })

  it('follows imports to the end, through a dynamic import and round a cycle', () => {
    const closure = importClosure(files, ['app/a.ts'])
    expect([...closure.reached.keys()].sort()).toEqual(['app/a.ts', 'app/b.ts', 'server/c.ts', 'server/d.ts'])
  })

  it('reports what it could not follow', () => {
    const closure = importClosure(files, ['app/a.ts'])
    expect(closure.unresolved).toEqual([{ from: 'server/c.ts', specifier: './gone' }])
    expect(closure.opaque).toEqual([{ from: 'server/c.ts', argument: 'name' }])
  })

  it('gives the chain from a root to a reached file', () => {
    const closure = importClosure(files, ['app/a.ts'])
    expect(importChain(closure, 'server/d.ts')).toEqual(['app/a.ts', 'app/b.ts', 'server/c.ts', 'server/d.ts'])
    expect(importChain(closure, 'app/a.ts')).toEqual(['app/a.ts'])
  })

  it('ignores a root the tree does not hold, and does not parse a file that is no script', () => {
    const closure = importClosure(files, ['missing.ts', 'shared/data.json'])
    expect([...closure.reached.keys()]).toEqual(['shared/data.json'])
  })
})

describe('readSourceTree', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir)
      fs.rmSync(dir, { recursive: true, force: true })
  })

  function write(rel: string, text: string): void {
    const full = path.join(dir!, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
  }

  it('reads the source folders and the root\'s files, and leaves installs and build output alone', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-graph-'))
    write('nuxt.config.ts', 'export default {}')
    write('.env', 'SECRET=1')
    write('app/pages/index.vue', '<template />')
    write('app/assets/logo.png', 'not text')
    write('server/routes/.well-known/a.get.ts', 'export default 1')
    write('app/node_modules/pkg/index.ts', 'x')
    write('layers/ui/.nuxt/types.d.ts', 'x')
    write('.worktrees/other/app/a.ts', 'x')
    write('node_modules/pkg/index.ts', 'x')
    write('docs/note.md', 'x')
    write('dist/app.js', 'x')

    const read = readSourceTree(dir)
    expect([...read.keys()].sort()).toEqual([
      'app/assets/logo.png',
      'app/pages/index.vue',
      'nuxt.config.ts',
      'server/routes/.well-known/a.get.ts',
    ])
    // A script carries its text. Any other file is there by name only.
    expect(read.get('nuxt.config.ts')).toBe('export default {}')
    expect(read.get('app/assets/logo.png')).toBe('')
  })
})
