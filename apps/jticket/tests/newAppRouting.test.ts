import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// A request to make a new app, or to start a new codebase, goes to jStub's
// wizard (TICK-1687, DOC-305 "Routing"). jSuite's CLAUDE.md and the jsuite
// skill each carry one routing row for it, saying how an agent may run the
// wizard; the wizard gets no skill of its own.

const ROOT = join(__dirname, '..', '..', '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const COMMAND = '`jsuite stub new <name>`'

/** The table rows of `doc` between two headings that name `command`. */
function routingRows(doc: string, from: string, to: string) {
  const start = doc.indexOf(from)
  const end = doc.indexOf(to, start + 1)
  expect(start, from).toBeGreaterThan(-1)
  expect(end, to).toBeGreaterThan(start)
  return doc
    .slice(start, end)
    .split('\n')
    .filter(line => line.startsWith('| ') && line.includes(COMMAND))
}

const ROWS = {
  'CLAUDE.md': () => routingRows(read('CLAUDE.md'), '## Routing', '## Rules of the suite'),
  '.claude/skills/jsuite/SKILL.md': () =>
    routingRows(read('.claude/skills/jsuite/SKILL.md'), '## Routing a request', '\n## '),
}

// What each row must say, in the same words in both.
const SAYS = [
  'make a new app, or start a new codebase',
  'confirms the name, the folder and the Nuxt UI answer in conversation first',
  'never picks a name itself',
  'runs the wizard with those answers as flags',
  'never passes `--smoke` or `--start-app-only`',
  'names the port block it took',
  'Making an app is not a jTicket project',
  'goes through intake',
]

describe('routing a request for a new app', () => {
  for (const [path, rows] of Object.entries(ROWS)) {
    describe(path, () => {
      it(`has one routing row that sends it to ${COMMAND}`, () => {
        expect(rows()).toHaveLength(1)
      })

      it('says how an agent runs the wizard, and that the app is no jTicket project', () => {
        const [row] = rows()
        for (const phrase of SAYS) expect(row, phrase).toContain(phrase)
      })
    })
  }

  it('adds no skill of the wizard’s own', () => {
    const manifest = read('jsuite').match(/SKILLS_MANIFEST=\(([\s\S]*?)\n\)/)![1]!
    expect(manifest).not.toMatch(/stub|wizard/i)
    for (const dir of ['.claude/skills', 'apps/jticket/.claude/skills'])
      for (const skill of readdirSync(join(ROOT, dir))) expect(skill, `${dir}/${skill}`).not.toMatch(/stub|wizard/i)
  })

  it('is named in the README’s commands', () => {
    const readme = read('README.md')
    const commands = readme.slice(readme.indexOf('## Commands'), readme.indexOf('\n## ', readme.indexOf('## Commands') + 1))
    expect(commands).toContain('./jsuite stub new')
    expect(commands).toContain('./jsuite stub test')
  })
})
