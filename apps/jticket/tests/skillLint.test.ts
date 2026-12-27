import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// Every skill jSuite owns, held to what Claude Code's skill docs prescribe
// (code.claude.com/docs/en/skills, and the Agent Skills best practices). Each
// rule here guards a failure that is otherwise silent: Claude Code ignores a
// frontmatter field it doesn't know, loads a skill whose YAML doesn't parse
// with no fields at all, and rewrites `$1` in a skill's body before the
// session ever sees it.

const ROOT = join(__dirname, '..', '..', '..')
const SKILL_DIRS = ['.claude/skills', 'apps/jticket/.claude/skills']

interface Skill {
  name: string
  dir: string
  file: string
  text: string
  front: string
  body: string
}

const SKILLS: Skill[] = SKILL_DIRS.flatMap((base) =>
  readdirSync(join(ROOT, base))
    .filter((name) => existsSync(join(ROOT, base, name, 'SKILL.md')))
    .map((name) => {
      const dir = join(ROOT, base, name)
      const text = readFileSync(join(dir, 'SKILL.md'), 'utf8')
      const end = text.indexOf('\n---', 3)
      return { name, dir, file: `${base}/${name}/SKILL.md`, text, front: text.slice(4, end), body: text.slice(end + 4) }
    }),
)

function markdownUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return markdownUnder(path)
    return name.endsWith('.md') ? [path] : []
  })
}

// The fields the skills reference documents. `when_to_use` is the one written
// with underscores; every other name is hyphenated.
const FIELDS = new Set([
  'name',
  'description',
  'when_to_use',
  'argument-hint',
  'arguments',
  'disable-model-invocation',
  'user-invocable',
  'allowed-tools',
  'disallowed-tools',
  'model',
  'effort',
  'context',
  'agent',
  'background',
  'hooks',
  'paths',
  'shell',
  'metadata',
  'license',
  'compatibility',
])

/** `key: value` lines of a skill's frontmatter (every skill here keeps it flat). */
function fields(skill: Skill): Array<[string, string]> {
  return skill.front
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const at = line.indexOf(': ')
      expect(at, `${skill.file}: "${line.slice(0, 40)}" is not a key: value line`).toBeGreaterThan(0)
      return [line.slice(0, at), line.slice(at + 2)] as [string, string]
    })
}

/** Would YAML read this unquoted value as the text it is? */
function plainScalarProblem(value: string): string | null {
  if (/^".*"$/.test(value) || /^'.*'$/.test(value)) return null
  if (value.includes(': ')) return 'holds ": ", which YAML reads as a nested key — quote it'
  if (value.includes(' #')) return 'holds " #", which YAML reads as a comment — quote it'
  if (/^[[{*&!|>%@`'"]/.test(value)) return `starts with ${value[0]}, which YAML reads as syntax — quote it`
  return null
}

// Skills whose text Claude Code really expands: typed by a person, invoked by
// the model, or dispatched on a hand-off short enough to arrive as a command.
// Most hand-offs jTicket dispatches arrive as pasted text instead (measured
// 2026-12-27: 732 of 863 sessions), and that session reads SKILL.md from disk
// — where a placeholder is never filled in and would be read as literal text.
const EXPANDED = new Set(['jplan', 'to-jticket', 'to-jresearch', 'jpromote', 'j-chart', 'j-explain'])

describe('every skill follows the skill format', () => {
  it('finds the skills', () => {
    expect(SKILLS.length).toBeGreaterThan(20)
  })

  it('opens with frontmatter on its first line', () => {
    for (const skill of SKILLS) expect(skill.text.startsWith('---\n'), skill.file).toBe(true)
  })

  it('uses only documented frontmatter fields, which Claude Code would otherwise ignore silently', () => {
    const unknown = SKILLS.flatMap((skill) =>
      fields(skill)
        .filter(([key]) => !FIELDS.has(key))
        .map(([key]) => `${skill.file}: ${key}`),
    )
    expect(unknown).toEqual([])
  })

  it('has frontmatter YAML reads as written — a file that fails to parse loads with no fields set', () => {
    const problems = SKILLS.flatMap((skill) =>
      fields(skill).flatMap(([key, value]) => {
        const problem = plainScalarProblem(value)
        return problem ? [`${skill.file}: ${key} ${problem}`] : []
      }),
    )
    expect(problems).toEqual([])
  })

  it('is named after its directory, in lowercase letters, digits and hyphens', () => {
    for (const skill of SKILLS) {
      const name = fields(skill).find(([key]) => key === 'name')?.[1]
      expect(name, skill.file).toBe(skill.name)
      expect(skill.name, skill.file).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(skill.name.length, skill.file).toBeLessThanOrEqual(64)
    }
  })

  it('has a description that fits the listing', () => {
    for (const skill of SKILLS) {
      const description = fields(skill).find(([key]) => key === 'description')?.[1] ?? ''
      expect(description.length, `${skill.file}: no description`).toBeGreaterThan(20)
      // 1,024 is the Agent Skills limit; Claude Code's listing cuts at 1,536.
      expect(description.length, `${skill.file}: description`).toBeLessThanOrEqual(1024)
    }
  })

  it('keeps a typed-only skill’s description to a menu line — it is never loaded into context', () => {
    for (const skill of SKILLS) {
      if (!/^disable-model-invocation: true$/m.test(skill.front)) continue
      const description = fields(skill).find(([key]) => key === 'description')?.[1] ?? ''
      expect(description.length, `${skill.file}: description`).toBeLessThanOrEqual(260)
    }
  })
})

describe('a skill’s body survives argument substitution', () => {
  it('holds no bare $N — Claude Code replaces it with the Nth argument (write the helper another way, or \\$N)', () => {
    const hits = SKILLS.flatMap((skill) =>
      skill.body
        .split('\n')
        .map((line, i) => ({ line, at: `${skill.file}:${i + 1 + skill.front.split('\n').length + 1}` }))
        .filter(({ line }) => /(?<!\\)\$(\d|ARGUMENTS\[\d)/.test(line))
        .map(({ at, line }) => `${at}: ${line.trim().slice(0, 80)}`),
    )
    expect(hits).toEqual([])
  })

  it('uses $ARGUMENTS and ${CLAUDE_…} only where the skill is really expanded', () => {
    const hits = SKILLS.filter((skill) => !EXPANDED.has(skill.name) && /\$ARGUMENTS|\$\{CLAUDE_[A-Z_]+\}/.test(skill.body)).map(
      (skill) => skill.file,
    )
    expect(hits).toEqual([])
  })

  it('declares no named arguments — `$title`, `$repo` and the like in the jq samples would be blanked', () => {
    for (const skill of SKILLS) expect(skill.front, skill.file).not.toMatch(/^arguments:/m)
  })
})

describe('a skill stays small enough to load', () => {
  it('keeps SKILL.md under 500 lines', () => {
    for (const skill of SKILLS) expect(skill.text.split('\n').length, skill.file).toBeLessThan(500)
  })

  it('keeps SKILL.md under 36 KB — a file can stay under 500 lines by growing its lines (jsuite had reached 58 KB)', () => {
    for (const skill of SKILLS) expect(Buffer.byteLength(skill.text), skill.file).toBeLessThan(36 * 1024)
  })

  it('opens a reference file of over 100 lines with its contents', () => {
    const missing: string[] = []
    for (const skill of SKILLS) {
      for (const path of markdownUnder(skill.dir)) {
        if (path.endsWith('SKILL.md')) continue
        const lines = readFileSync(path, 'utf8').split('\n')
        if (lines.length <= 100) continue
        const head = lines.slice(0, 40).join('\n')
        if (!/^(#+ )?Contents\b|^Steps, in order:/m.test(head)) missing.push(relative(ROOT, path))
      }
    }
    expect(missing).toEqual([])
  })
})

describe('a skill points only at files that exist', () => {
  const owned = new Map(SKILLS.map((skill) => [skill.name, skill.dir]))

  it('every ~/.claude/skills path names a file of a skill this repo installs', () => {
    const missing: string[] = []
    for (const skill of SKILLS) {
      for (const path of markdownUnder(skill.dir)) {
        for (const m of readFileSync(path, 'utf8').matchAll(/~\/\.claude\/skills\/([a-z0-9-]+)(\/[A-Za-z0-9_./-]*)?/g)) {
          const dir = owned.get(m[1]!)
          const rest = (m[2] ?? '').replace(/[.,]+$/, '')
          if (!dir || !existsSync(join(dir, rest))) missing.push(`${relative(ROOT, path)}: ${m[0]}`)
        }
      }
    }
    expect(missing).toEqual([])
  })

  it('every relative markdown link resolves', () => {
    const missing: string[] = []
    for (const skill of SKILLS) {
      for (const path of markdownUnder(skill.dir)) {
        for (const m of readFileSync(path, 'utf8').matchAll(/\]\((\.{0,2}\/?[A-Za-z0-9_./-]+\.(?:md|py|ts|mjs))\)/g)) {
          if (!existsSync(join(dirname(path), m[1]!))) missing.push(`${relative(ROOT, path)}: ${m[1]}`)
        }
      }
    }
    expect(missing).toEqual([])
  })

  it('is in the manifest `./jsuite setup` installs, and the manifest names nothing else', () => {
    const manifest = readFileSync(join(ROOT, 'jsuite'), 'utf8').match(/SKILLS_MANIFEST=\(([\s\S]*?)\n\)/)![1]!
    const listed = [...manifest.matchAll(/"[^|"]*\|([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/).filter(Boolean))
    expect([...listed].sort()).toEqual(SKILLS.map((skill) => skill.name).sort())
  })
})
