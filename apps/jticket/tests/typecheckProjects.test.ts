import { dirname, join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { PROJECTS } from '../scripts/typecheck.mjs'

// `pnpm typecheck` says nothing of a file none of its projects holds: a type
// error there exits 0 (TICK-2091). So every server file and spec must be in one.

const APP = join(__dirname, '..')

/** The files a project names itself, which it checks whether or not anything imports them. */
function filesOf(project: string): string[] {
  const path = join(APP, project)
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile)
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  return ts.parseJsonConfigFileContent(config, ts.sys, dirname(path), undefined, path).fileNames.map((f) => relative(APP, f))
}

describe('the projects of pnpm typecheck', () => {
  const checked = new Set(PROJECTS.flatMap(filesOf))

  it.each(['server', 'tests', 'test'])('hold every TypeScript file under %s', (dir) => {
    const files = ts.sys.readDirectory(join(APP, dir), ['.ts']).map((f) => relative(APP, f))
    expect(files.length).toBeGreaterThan(0)
    expect(files.filter((f) => !checked.has(f))).toEqual([])
  })
})
