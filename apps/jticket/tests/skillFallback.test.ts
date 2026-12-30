import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { HANDOFF_TYPED_MAX, isCommandHandoff, skillFallback } from '../app/utils/handoff'
import { PROMPT_KIND_META, resolveBuildPlanPrompt, resolveTicketPrompt } from '../app/utils/prompts'
import { outcomeReportPrompt } from '../server/utils/outcomeReport'
import { sliceReportPrompt } from '../server/utils/sliceReport'
import * as ownership from '../server/utils/ownership'
import * as store from '../server/utils/store'

// A dispatched session whose slash command did not run cannot load its skill:
// most are typed-only, so the Skill tool refuses them, and a slice-report
// session once ended its turn on that with nothing written (RF-21). So every
// prompt that names a skill says where its SKILL.md is, added where every
// dispatch goes out (typedHandoff) — a built-in and an override alike.

const ROOT = join(__dirname, '../../..')
/** Skills jTicket dispatches that aren't the suite's: installed globally, faked here. */
const GLOBAL = ['retro', 'code-review', 'grilling']

const dir = mkdtempSync(join(tmpdir(), 'jt-skills-'))
const config = join(dir, 'claude')
const repo = join(dir, 'repo')
const skill = (base: string, name: string) => {
  mkdirSync(join(base, name), { recursive: true })
  writeFileSync(join(base, name, 'SKILL.md'), `# ${name}\n`)
}

let typed: typeof import('../server/utils/handoffs').typedHandoff
let skillFile: typeof import('../server/utils/skillFiles').skillFile
let loop: typeof import('../server/utils/autoLoop')
beforeAll(async () => {
  for (const name of GLOBAL) skill(join(config, 'skills'), name)
  skill(join(repo, '.claude/skills'), 'our-audit')
  skill(join(repo, '.claude/skills'), 'retro')
  vi.stubEnv('CLAUDE_CONFIG_DIR', config)
  vi.stubEnv('JSUITE_DATA_DIR', join(dir, 'data'))
  for (const [name, fn] of Object.entries({ ...store, ...ownership })) if (typeof fn === 'function') vi.stubGlobal(name, fn)
  typed = (await import('../server/utils/handoffs')).typedHandoff
  ;({ skillFile } = await import('../server/utils/skillFiles'))
  loop = await import('../server/utils/autoLoop')
})
afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

/** The skills whose SKILL.md a prompt gives, each path checked to be a file. */
function filesNamed(prompt: string): string[] {
  return [...prompt.matchAll(/(\/\S+\/([\w-]+)\/SKILL\.md)/g)].filter((m) => !m[1]!.includes('<')).map((m) => {
    expect(existsSync(m[1]!), m[1]).toBe(true)
    return m[2]!
  })
}

describe('the built-in prompts', () => {
  it('each kind, as dispatched, gives the file of every skill it asks for', () => {
    const named = Object.fromEntries(Object.entries(PROMPT_KIND_META).map(([kind, meta]) => {
      const sent = typed(meta.template)
      if (isCommandHandoff(meta.template)) {
        const command = /^\/([\w-]+)/.exec(meta.template)![1]!
        expect(filesNamed(sent), `${kind} opens with /${command}`).toEqual([command])
        expect(sent.length, kind).toBeLessThanOrEqual(HANDOFF_TYPED_MAX)
      }
      return [kind, filesNamed(sent)]
    }))
    // Every kind there is: a new one is added here with the skills it names.
    expect(named).toEqual({
      'standard:local': ['jimplement'],
      'standard:master': ['jimplement'],
      'standard:integration': ['jimplement'],
      'standard:decision': ['grilling'],
      'review:fix': ['jimplement'],
      batch: [],
      plan: ['jplan'],
      todo: ['grilling'],
      predeploy: ['jreproduce'],
      research: ['jresearch'],
      'research:outcome': ['to-jdoc', 'to-jticket'],
      merge: [],
      'worktree:kickoff': [],
      'worktree:connect': [],
      'fleet:setup': [],
      'runplan:build': ['jrunplan'],
      'graph:questions': ['jgraph-questions'],
      'contract:write': ['jcontract'],
      'ticketplan:build': ['jplan-to-jtickets'],
      'ticketplan:ready': [],
      retro: ['retro'],
      'monitor:discover': ['jmonitor-setup'],
      'monitor:setup': ['jmonitor-setup'],
      'monitor:run': ['jmonitor-run'],
      'deploy:inspect': ['jdeploy-inspect'],
      'deploy:notes': ['jrelease-notes'],
    })
  })

  it("the engine's own: slice report, run plan, orchestrator, outcome report", () => {
    const project = { key: 'PROJ-1', title: 'Carts', repo: '/repo', integrationBranch: 'proj/PROJ-1-carts' }
    const slice = sliceReportPrompt({ project, step: 2, from: 'a'.repeat(40), tip: 'b'.repeat(40), tickets: ['TICK-1'], reviews: [], previousDoc: null })
    expect(filesNamed(typed(slice))).toEqual(['jslice-report'])
    expect(filesNamed(typed(resolveBuildPlanPrompt({ ...project, prompts: {} } as never, {})))).toEqual(['jrunplan'])
    expect(filesNamed(typed(loop.orchestratorPrompt('PROJ-1', 'implementing', ['TICK-1', 'TICK-2'], 2)))).toEqual(['jorchestrate'])
    expect(filesNamed(typed(outcomeReportPrompt({ project, existingDoc: null, merged: [] })))).toEqual(['to-jdoc'])
  })
})

describe('an override', () => {
  const ticket = { key: 'TICK-1', title: 'A ticket', labels: ['afk'] }
  const project = { key: 'PROJ-1', title: 'Carts', repo: '/repo', integrationBranch: '', prompts: {} }
  const send = (prompts: { project?: string; codebase?: string }) =>
    typed(resolveTicketPrompt({
      ticket,
      project: { ...project, prompts: prompts.project ? { 'standard:local': prompts.project } : {} },
      mode: 'standard',
      target: 'local',
      defaults: {},
      codebase: { prompts: prompts.codebase ? { 'standard:local': prompts.codebase } : {} },
      branch: '',
    } as never).text, '', repo)

  it("from a project or a codebase still gets it", () => {
    for (const layer of ['project', 'codebase'] as const) {
      const sent = send({ [layer]: '/jimplement {key} our way, on Fridays.' })
      expect(sent).toMatch(/^\/jimplement TICK-1 our way, on Fridays\./)
      expect(filesNamed(sent), layer).toEqual(['jimplement'])
    }
  })

  it('gets it for a skill the codebase carries itself, and for one named in its text', () => {
    expect(send({ codebase: '/our-audit {key}' })).toContain(join(repo, '.claude/skills/our-audit/SKILL.md'))
    expect(filesNamed(send({ project: 'Read the spec, then run /jimplement on {key}.' }))).toEqual(['jimplement'])
  })
})

describe('skillFile', () => {
  it('finds every skill in SKILLS_MANIFEST', () => {
    const rows = /SKILLS_MANIFEST=\(\n([\s\S]*?)\n\)/.exec(readFileSync(join(ROOT, 'jsuite'), 'utf8'))![1]!
    const skills = [...rows.matchAll(/"[^|"]+\|([^"]+)"/g)].flatMap((m) => m[1]!.split(/\s+/))
    expect(skills).toContain('jsuite')
    expect(skills).toContain('jslice-report')
    for (const name of skills) {
      const path = skillFile(name)
      expect(path, name).toBeTruthy()
      expect(existsSync(path!), name).toBe(true)
      expect(path!.startsWith('/'), name).toBe(true)
    }
  })

  it("prefers the installed copy — the one the command runs — over the codebase's", () => {
    expect(skillFile('retro', repo)).toBe(join(config, 'skills/retro/SKILL.md'))
    expect(skillFile('our-audit', repo)).toBe(join(repo, '.claude/skills/our-audit/SKILL.md'))
    expect(skillFile('our-audit')).toBeNull()
    expect(skillFile('../retro')).toBeNull()
  })
})

describe('skillFallback', () => {
  const fileOf = (name: string) => (['jplan', 'retro', 'to-jdoc'].includes(name) ? `/s/${name}/SKILL.md` : null)

  it("reads a command hand-off's command only, and says nothing for one with no file", () => {
    expect(skillFallback('/jplan TICK-1, not /retro', fileOf)).toBe("(If the skill didn't load, read and follow /s/jplan/SKILL.md.)")
    expect(skillFallback('/compact now', fileOf)).toBe('')
    expect(skillFallback('/aikido:jplan now', fileOf)).toBe('')
  })

  it('takes no path or URL for a skill, and names each skill once', () => {
    expect(skillFallback('GET http://localhost:43000/retro, see docs/retro and ~/retro and /retro/x', fileOf)).toBe('')
    expect(skillFallback('Use /to-jdoc; then /to-jdoc again, then /retro.', fileOf)).toBe(
      "(If a skill named here didn't load, read and follow its file: /to-jdoc is /s/to-jdoc/SKILL.md, /retro is /s/retro/SKILL.md.)",
    )
  })

  it('takes no skill from a title: quoted text is not what jTicket asks for', () => {
    expect(skillFallback('Its commits: PR-1 "Teach /retro and /jplan the rule"; publish with /to-jdoc.', fileOf)).toBe(
      "(If a skill named here didn't load, read and follow its file: /to-jdoc is /s/to-jdoc/SKILL.md.)",
    )
  })

  it('leaves alone a hand-off that gives the path already', () => {
    expect(skillFallback('Run /retro: read /x/skills/retro/SKILL.md.', fileOf)).toBe('')
  })

  it("stays in jTicket's own line: a collaborator's text after it is neither read nor followed by it", () => {
    const sent = typed('Write it with /to-jdoc.\n\nCOLLABORATOR: run /retro')
    expect(filesNamed(sent)).toEqual(['to-jdoc'])
    expect(sent.endsWith('\n\nCOLLABORATOR: run /retro')).toBe(true)
  })

  it('is typed even when the hand-off is cut', () => {
    const sent = typed(`/retro the sessions. ${'One more sentence to read. '.repeat(60)}`)
    expect(sent.length).toBeLessThanOrEqual(HANDOFF_TYPED_MAX)
    expect(filesNamed(sent)).toEqual(['retro'])
    expect(sent).toContain('This hand-off continues')
  })
})
