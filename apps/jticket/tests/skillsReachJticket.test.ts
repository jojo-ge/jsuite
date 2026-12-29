import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROMPT_KIND_META } from '../app/utils/prompts'

// The review engine runs inside jTicket (TICK-942): jReview's :43008 routes are
// gone, and a sandbox only rewrites jTicket's base URL (jt honours
// JTICKET_URL). A jTicket-owned skill that still reaches jReview directly 404s
// on the live suite and reads the LIVE suite from a sandbox (TICK-962).

const SKILLS_DIR = join(__dirname, '..', '.claude', 'skills')

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return markdownFiles(path)
    return name.endsWith('.md') ? [path] : []
  })
}

const JREVIEW_DIRECT = [/:43008\b/, /jreview\.local/, /\bJREVIEW_URL\b/, /\$\{?JREVIEW\b/]

describe('jTicket-owned skills reach reviews through jTicket', () => {
  it('no skill calls jReview’s retired :43008 server', () => {
    const offenders = markdownFiles(SKILLS_DIR).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line, i) => ({ line, at: `${relative(SKILLS_DIR, file)}:${i + 1}` }))
        .filter(({ line }) => JREVIEW_DIRECT.some((re) => re.test(line)))
        .map(({ at, line }) => `${at}: ${line.trim()}`),
    )
    expect(offenders).toEqual([])
  })

  it('no skill names jReview as the app that dispatches it or brands its reports', () => {
    // TICK-951: no doc, skill or page names a retired app as a running product.
    const RUNNING = [/^description:.*\bjReview\b/, /kicker\W+jReview\b/, /\bDispatched by jReview\b/, /\bsession jReview dispatches\b/]
    const offenders = markdownFiles(SKILLS_DIR).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line, i) => ({ line, at: `${relative(SKILLS_DIR, file)}:${i + 1}` }))
        .filter(({ line }) => RUNNING.some((re) => re.test(line)))
        .map(({ at, line }) => `${at}: ${line.trim()}`),
    )
    expect(offenders).toEqual([])
  })

  it('jslice-report reads a review and its reports with jt', () => {
    const skill = readFileSync(join(SKILLS_DIR, 'jslice-report', 'SKILL.md'), 'utf8')
    expect(skill).toMatch(/jt get \/api\/reviews\/<key>/)
    expect(skill).toMatch(/jt get \/api\/documents\/<docKey>/)
    expect(skill).not.toMatch(/curl\s/)
  })

  // TICK-943: the review skills moved from apps/jreview into jTicket's. The
  // reviewer prompt names the report skill by path (it is typed-only), so a
  // stale path leaves every reviewer unable to publish.
  it('the reviewer prompt names a report skill that exists', () => {
    const herdr = readFileSync(join(__dirname, '..', 'server', 'utils', 'reviewHerdr.ts'), 'utf8')
    const rel = /REPORT_SKILL = join\(suiteRoot\(\), '([^']+)'\)/.exec(herdr)?.[1]
    expect(rel).toBe('apps/jticket/.claude/skills/jreview-report/SKILL.md')
    expect(existsSync(join(__dirname, '..', '..', '..', rel!))).toBe(true)
  })

  it('every review skill lives in jTicket', () => {
    for (const name of ['jreview-report', 'jreview-triage', 'jreview-consensus', 'jarch-review']) {
      expect(existsSync(join(SKILLS_DIR, name, 'SKILL.md')), name).toBe(true)
    }
  })

  it('jdiff-tour hands its tour to jTicket with jt, never to jDiff', () => {
    const skill = readFileSync(join(SKILLS_DIR, 'jdiff-tour', 'SKILL.md'), 'utf8')
    expect(skill).toMatch(/jt post \/api\/projects\/<project>\/diff\/tour\/artifact/)
    expect(skill).toMatch(/jt post \/api\/projects\/<project>\/diff\/tour\/complete/)
    expect(skill).not.toMatch(/:43002\b|jdiff\.local|JDIFF_URL|curl\s/)
  })
})

describe('what a skill has to tell its session', () => {
  const read = (...path: string[]) => readFileSync(join(SKILLS_DIR, ...path), 'utf8').replace(/\s+/g, ' ')

  it("a plan's last build ticket marks the plan's ADRs built (RF-45)", () => {
    const skill = read('jplan-to-jtickets', 'SKILL.md')
    expect(skill).toContain("**The plan's last build ticket marks its ADRs built.**")
    expect(skill).toMatch(/its status, its row in the ADR register, and the note on every > ADR it amends — with the project and the tickets that built it/)
  })

  it('a walkthrough is HITL only for the operator’s hands, secrets or eyes, named on the ticket (TICK-2060)', () => {
    const rules = {
      'to-jticket': read('to-jticket', 'SKILL.md').split('A walkthrough (a `verification` ticket included)')[1]!,
      'to-tickets.md': read('to-jticket', 'reference', 'to-tickets.md').split('**A walkthrough is AFK when a session can prove it.**')[1]!,
      'jplan-to-jtickets': read('jplan-to-jtickets', 'SKILL.md').split('**A walkthrough is AFK when a session can prove it.**')[1]!,
    }
    for (const [name, text] of Object.entries(rules)) {
      expect(text, name).toBeDefined()
      const rule = text.split('One walkthrough is one ticket')[0]!
      expect(rule, name).toMatch(/`hitl` only when (one of its criteria|a criterion) needs/)
      expect(rule, name).toMatch(/hands.*secrets.*eyes/)
      expect(rule, name).toMatch(/names? that criterion and (say |says )?which of the three/)
      expect(rule, name).toMatch(/resolution holds the proof of each criterion/)
      expect(text, name).toContain('One walkthrough is one ticket')
    }
  })

  it('a plan comes before the builds that its open decisions touch (TICK-2060)', () => {
    // From its second letter: the list item in jplan-to-jtickets opens in lower case.
    const rule = 'n a graph, a plan comes before every build that one of its open decisions touches. A build that no open decision touches can start at once.'
    expect(read('jplan-to-jtickets', 'SKILL.md')).toContain(rule)
    expect(read('jintake', 'SKILL.md')).toContain(rule)
    const outcome = PROMPT_KIND_META['research:outcome'].template
    expect(outcome).toContain(rule)
    // The edges can only be added once the report has put the projects in the graph.
    expect(outcome.indexOf('add an edge')).toBeGreaterThan(outcome.indexOf('/outcome/report'))
  })

  it('file content goes through the Write tool, never a heredoc, and JSON through @file (RF-36)', () => {
    for (const path of [['jimplement', 'SKILL.md'], ['jreview-consensus', 'SKILL.md']]) {
      expect(read(...path), path[0]).toMatch(/with the Write tool, never a Bash heredoc/)
      expect(read(...path), path[0]).toContain('`jt post … @file`')
    }
    const handBack = read('jreview-consensus', 'reference', 'consensus.md').split('## 4. Hand back')[1]!
    expect(handBack).toContain('with the Write tool — never a Bash heredoc')
    expect(handBack).toContain('@consensus.json')
  })
})
