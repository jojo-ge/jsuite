// The UI layer's shape (ADR-0004): its components live under `App/`, there is
// no `Core/`, and nothing in it imports from the server or from the app's
// data composables. A component takes the layer's own types, which the app's
// composables map responses into.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const LAYER = fileURLToPath(new URL('../../layers/ui', import.meta.url))
const COMPONENTS = join(LAYER, 'app/components')

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && /\.(?:ts|vue)$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name))
}

/** Every module a file imports from: `… from '…'`, `import '…'` and `import('…')`. */
function importsOf(source: string): string[] {
  const from = Array.from(source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g), match => match[1]!)
  const bare = Array.from(source.matchAll(/\bimport\s*\(?['"]([^'"]+)['"]/g), match => match[1]!)
  return [...from, ...bare]
}

/**
 * Does this import reach out of the layer — to the server, or to the app?
 * `~` is the app's own `app/` even inside a layer, and `~~` the repo root, so
 * an aliased import stays inside only as `~~/layers/ui/…`. A relative one
 * stays inside while it resolves under the layer. A package is allowed.
 */
function reachesOut(file: string, spec: string): boolean {
  if (spec.startsWith('~'))
    return !/^~~\/layers\/ui\//.test(spec)
  if (spec.startsWith('.'))
    return relative(LAYER, join(file, '..', spec)).startsWith('..')
  return false
}

describe('layers/ui', () => {
  it('holds its components under App/ and has no Core/', () => {
    const top = readdirSync(COMPONENTS, { withFileTypes: true }).map(entry => entry.name)
    expect(top).toEqual(['App'])
    expect(filesUnder(join(COMPONENTS, 'App')).some(file => file.endsWith('.vue'))).toBe(true)
  })

  it('imports nothing from the server, the app\'s composables or anywhere outside itself', () => {
    const offenders = filesUnder(LAYER).flatMap((file) => {
      const specs = importsOf(readFileSync(file, 'utf8'))
      return specs.filter(spec => reachesOut(file, spec)).map(spec => `${relative(LAYER, file)}: ${spec}`)
    })
    expect(offenders).toEqual([])
  })

  it('catches an import of a server type or an app composable, and lets the layer\'s own through', () => {
    const file = join(COMPONENTS, 'App/Example.vue')
    expect(importsOf(`import type { NoteResponse } from '~~/server/types/notes/note'`)).toEqual(['~~/server/types/notes/note'])
    expect(reachesOut(file, '~~/server/types/notes/note')).toBe(true)
    expect(reachesOut(file, '../../../../../server/types/notes/note')).toBe(true)
    expect(reachesOut(file, '~/composables/notes/useFetchNotes')).toBe(true)
    expect(reachesOut(file, '../../utils/types')).toBe(false)
    expect(reachesOut(file, '~~/layers/ui/app/utils/date')).toBe(false)
    expect(reachesOut(file, 'dayjs')).toBe(false)
  })
})
