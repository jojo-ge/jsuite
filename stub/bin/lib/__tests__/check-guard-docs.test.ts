import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { guardModuleFiles, importGuardModules, NOT_RUN_BY_CHECK, resolveCheckGuards } from '../guard-registry.js'

/**
 * CLAUDE.md's Verification section keeps one line per guard module in
 * `bin/lib/`, each linking its module, in file-name order: every guard `check`
 * runs, and each module `NOT_RUN_BY_CHECK` names. A guard wired in with no
 * line, or a line left behind by a guard that went, lets the docs and the code
 * drift. This spec holds the two to each other.
 *
 * It reads from disk, not git: the unit suite runs in a sandbox container
 * where git cannot answer.
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const libDir = path.join(repoRoot, 'bin/lib')
const claudeMd = fs.readFileSync(path.join(repoRoot, 'CLAUDE.md'), 'utf8')

/** A guard line: `- [bin/lib/x.ts](bin/lib/x.ts) — what it refuses.` */
const GUARD_LINE = /^- \[bin\/lib\/([\w-]+\.ts)\]\(bin\/lib\/\1\) — \S/

/** Pure. The module each guard line of a markdown text links, in the order the lines stand. */
function listedGuardFiles(markdown: string): string[] {
  return markdown.split('\n').flatMap((line) => {
    const match = GUARD_LINE.exec(line)
    return match ? [match[1]!] : []
  })
}

/** Pure. What is wrong between the listed modules and the modules on disk, or `[]`. */
function guardListProblems(listed: readonly string[], modules: readonly string[]): string[] {
  const problems: string[] = []
  for (const file of modules) {
    if (!listed.includes(file))
      problems.push(`${file} has no line in CLAUDE.md's guard list.`)
  }
  for (const file of listed) {
    if (!modules.includes(file))
      problems.push(`CLAUDE.md lists ${file}, which is no guard module in bin/lib.`)
  }
  const seen = new Set<string>()
  for (const file of listed) {
    if (seen.has(file))
      problems.push(`CLAUDE.md lists ${file} twice.`)
    seen.add(file)
  }
  if (problems.length === 0 && listed.join() !== modules.join())
    problems.push(`CLAUDE.md's guard list is not in file-name order: ${modules.join(', ')}.`)
  return problems
}

describe('listedGuardFiles', () => {
  it('reads the guard lines and skips everything else', () => {
    const markdown = [
      'Prose that links [bin/lib/a-guard.ts](bin/lib/a-guard.ts) inline.',
      '- [bin/lib/a-guard.ts](bin/lib/a-guard.ts) — refuses a.',
      '- [bin/lib/b-register.ts](bin/lib/b-register.ts) — keeps b.',
      '- [bin/lib/c-guard.ts](bin/lib/other.ts) — a link that names another file.',
      '- [bin/lib/d-guard.ts](bin/lib/d-guard.ts)',
    ].join('\n')
    expect(listedGuardFiles(markdown)).toEqual(['a-guard.ts', 'b-register.ts'])
  })
})

describe('guardListProblems', () => {
  const modules = ['a-guard.ts', 'b-guard.ts', 'c-register.ts']

  it('passes a list that names every module once, in file-name order', () => {
    expect(guardListProblems(modules, modules)).toEqual([])
  })

  it('fails a module with no line', () => {
    expect(guardListProblems(['a-guard.ts', 'c-register.ts'], modules))
      .toEqual(['b-guard.ts has no line in CLAUDE.md\'s guard list.'])
  })

  it('fails a line whose module is gone', () => {
    expect(guardListProblems([...modules, 'd-guard.ts'], modules))
      .toEqual(['CLAUDE.md lists d-guard.ts, which is no guard module in bin/lib.'])
  })

  it('fails a module listed twice', () => {
    expect(guardListProblems(['a-guard.ts', 'a-guard.ts', 'b-guard.ts', 'c-register.ts'], modules))
      .toEqual(['CLAUDE.md lists a-guard.ts twice.'])
  })

  it('fails a list out of order', () => {
    expect(guardListProblems(['b-guard.ts', 'a-guard.ts', 'c-register.ts'], modules))
      .toEqual(['CLAUDE.md\'s guard list is not in file-name order: a-guard.ts, b-guard.ts, c-register.ts.'])
  })
})

describe('CLAUDE.md lists the guards in bin/lib', () => {
  let ran: string[]
  let problems: string[]

  beforeAll(async () => {
    const resolved = resolveCheckGuards(await importGuardModules(libDir))
    ran = resolved.guards.map(({ file }) => file)
    problems = resolved.problems
  })

  it('discovers the guards in bin/lib with no problem', () => {
    expect(problems).toEqual([])
  })

  it('gives each guard module exactly one line, in file-name order', () => {
    const modules = guardModuleFiles(fs.readdirSync(libDir))
    expect(modules).toEqual([...ran, ...Object.keys(NOT_RUN_BY_CHECK)].sort())
    expect(guardListProblems(listedGuardFiles(claudeMd), modules)).toEqual([])
  })

  it('names the thirteen the app starts with', () => {
    expect(listedGuardFiles(claudeMd)).toEqual(expect.arrayContaining([
      'adr-register-guard.ts',
      'api-url-param-guard.ts',
      'conflict-marker-guard.ts',
      'doc-corpus-guard.ts',
      'error-status-branch-guard.ts',
      'global-fetch-guard.ts',
      'line-scan-guard.ts',
      'migration-snapshot-guard.ts',
      'route-infra-guard.ts',
      'route-params-guard.ts',
      'service-clock-guard.ts',
      'wire-date-guard.ts',
      'wire-type-boundary-guard.ts',
    ]))
  })
})
