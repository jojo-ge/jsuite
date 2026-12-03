import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// One intake rule picks a new project's type (TICK-1236). The jintake skill
// states it; the jsuite skill's routing and the repo's CLAUDE.md lead with it.
// It must read the same everywhere, and a model must be able to reach it.

const ROOT = join(__dirname, '..', '..', '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const RULE = '**Outcome unknown → research; outcome known but decisions open → plan; acceptance criteria writable now → build.**'
const SKILL = read('apps/jticket/.claude/skills/jintake/SKILL.md')

describe('the intake rule', () => {
  it('is stated by a skill a model can invoke', () => {
    const frontmatter = SKILL.split('---')[1]!
    expect(frontmatter).toMatch(/^name: jintake$/m)
    expect(frontmatter).not.toMatch(/disable-model-invocation/)
    expect(SKILL).toContain(RULE)
  })

  it('names what to run for each answer', () => {
    for (const lead of ['to-jresearch', 'jplan', 'to-jticket', '"mode": "research"', '"mode": "plan"', '"mode": "standard"'])
      expect(SKILL, lead).toContain(lead)
  })

  it('reads the same wherever it appears', () => {
    for (const path of ['.claude/skills/jsuite/SKILL.md', 'CLAUDE.md']) expect(read(path), path).toContain(RULE)
  })

  it('leads the jsuite routing for new work instead of session size', () => {
    const jsuite = read('.claude/skills/jsuite/SKILL.md')
    const routing = jsuite.slice(jsuite.indexOf('## Routing a request'))
    expect(routing.indexOf(RULE)).toBeLessThan(routing.indexOf('| The user wants… |'))
    expect(jsuite).not.toMatch(/too big for one session/)
  })

  it('is installed with the other jTicket skills', () => {
    expect(read('jsuite')).toMatch(/"apps\/jticket\|[^"]*\bjintake\b/)
  })
})
