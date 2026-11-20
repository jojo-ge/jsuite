import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codebaseReviewSkill } from '../server/utils/reviewHerdr'

// Which skill an agreement review's reviewers run: the codebase's own
// `code-review`, or the global /code-review when it carries none.

const dirs: string[] = []

function checkout(skills: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'jt-review-skill-'))
  dirs.push(dir)
  for (const name of skills) {
    mkdirSync(join(dir, '.claude/skills', name), { recursive: true })
    writeFileSync(join(dir, '.claude/skills', name, 'SKILL.md'), `# ${name}\n`)
  }
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('codebaseReviewSkill', () => {
  it("is the codebase's code-review skill when it carries one", () => {
    const dir = checkout(['code-review', 'vitest'])
    expect(codebaseReviewSkill(dir)).toEqual({ name: 'code-review', path: join(dir, '.claude/skills/code-review/SKILL.md') })
  })

  it('is not a skill that only has "review" in its name', () => {
    // A narrow checklist (one component kind, one audit) is not a code review:
    // run in place of /code-review, it reviews the whole diff against that.
    expect(codebaseReviewSkill(checkout(['new-ui-headless-component-review', 'review-checklist', 'vitest']))).toBeNull()
  })

  it('is nothing for a codebase with no skills, or a code-review folder with no SKILL.md', () => {
    expect(codebaseReviewSkill(checkout([]))).toBeNull()
    const dir = checkout([])
    mkdirSync(join(dir, '.claude/skills/code-review'), { recursive: true })
    expect(codebaseReviewSkill(dir)).toBeNull()
  })
})
