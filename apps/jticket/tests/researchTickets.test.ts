import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appDataDir } from '@jsuite/data'
import { writeDoc } from '@jsuite/documents/store'
import {
  PROMPT_KIND_META,
  PROMPT_KINDS,
  TICKET_PROMPT_KINDS,
  promptKindFor,
  resolveBatchPrompt,
  resolveTicketPrompt,
} from '../app/utils/prompts'
import {
  FOLLOW_UP_LABEL,
  coerceFindingsDoc,
  coerceFollowUpOf,
  findingsDocProblem,
  findingsUrl,
  followUpPatchKind,
  followUpProblem,
  withFollowUpLabel,
  withoutFollowUpLabel,
} from '../app/utils/researchTickets'
import { resolveFindingsDoc, resolveFollowUpOf } from '../server/utils/research'
import { researchHandoffError } from '../server/utils/herdrDispatch'
import { autoModeBlocker } from '../server/utils/autoLoop'
import { loadSessions, recordSession, saveSessions, sessionRow } from '../server/utils/sessions'
import { matchPrompt } from '../server/utils/analyticsBackfill'
import type { Store } from '../server/utils/store'

// A research project's tickets are researched, never built: the hand-off is
// /jresearch (read-only, one findings document, no branch, no PR), the
// findings document is recorded on the ticket, and a follow-up stays on its
// parent's research project.

const research = { id: 'p-r', key: 'PROJ-9', title: 'Rate limits', mode: 'research' as const, repo: '/code/shop', integrationBranch: '', prompts: {} }
const build = { id: 'p-b', key: 'PROJ-2', title: 'Cart', mode: 'standard' as const, repo: '/code/shop', integrationBranch: 'proj-2', prompts: {} }
const ticket = { key: 'TICK-42', title: 'How do the vendor limits work?', labels: ['afk'], type: 'research' as const }
const statusOf = (err: unknown) => (err as { statusCode?: number }).statusCode

function resolve(over: Partial<Parameters<typeof resolveTicketPrompt>[0]> = {}) {
  return resolveTicketPrompt({ ticket, project: research as never, mode: 'research', target: 'local', defaults: {}, ...over })
}

describe('the research hand-off', () => {
  it('is its own ticket-level prompt kind, on both lists', async () => {
    const { PROMPT_KINDS: SERVER } = await import('../server/utils/prompts')
    expect(PROMPT_KINDS).toContain('research')
    expect(SERVER).toContain('research')
    expect(TICKET_PROMPT_KINDS).toContain('research')
    expect(PROMPT_KIND_META.research).toMatchObject({ command: '/jresearch', level: 'ticket', group: 'Research' })
  })

  it('is what every research ticket fires, whatever the picker, type or agency says', () => {
    for (const target of ['local', 'master', 'integration'] as const) {
      expect(promptKindFor('research', { labels: ['afk'] }, target)).toBe('research')
      // A HITL decision ticket on a research board is still researched, not grilled.
      expect(promptKindFor('research', { labels: ['hitl'], type: 'decision' }, target)).toBe('research')
    }
  })

  it('starts with /jresearch, names the ticket, and asks for no branch and no PR', () => {
    const { text, kind, layer } = resolve()
    expect(kind).toBe('research')
    expect(layer).toBe('built-in')
    expect(text.startsWith('/jresearch TICK-42 ')).toBe(true)
    expect(text).toMatch(/read-only in the main checkout/)
    expect(text).not.toMatch(/worktree|\bPR\b/)
    expect(text).not.toMatch(/jimplement/)
    // No branch was cut, and none is named even when the ticket somehow has one.
    expect(resolve({ ticket: { ...ticket, branch: 'tick-42' } }).text).not.toMatch(/tick-42/)
  })

  it('resolves through ticket, project, codebase, global and built-in like every other kind', () => {
    expect(resolve({ defaults: { research: '/jresearch {key} global' } })).toMatchObject({ text: '/jresearch TICK-42 global', layer: 'default' })
    expect(resolve({ defaults: { research: 'x' }, codebase: { prompts: { research: '/jresearch {key} codebase' } } })).toMatchObject({ text: '/jresearch TICK-42 codebase', layer: 'codebase' })
    expect(
      resolve({ project: { ...research, prompts: { research: '/jresearch {key} for {projectKey}' } } as never, codebase: { prompts: { research: 'x' } } }),
    ).toMatchObject({ text: '/jresearch TICK-42 for PROJ-9', layer: 'project' })
    expect(resolve({ ticket: { ...ticket, prompt: 'Only vendor docs.', promptMode: 'append' } }).text).toMatch(/^\/jresearch TICK-42 .*\n\nOnly vendor docs\.$/s)
    expect(resolve({ ticket: { ...ticket, prompt: '/jresearch {key} briefly', promptMode: 'replace' } }).text).toBe('/jresearch TICK-42 briefly')
  })

  it('rides inside a One session batch as each ticket’s own hand-off', () => {
    const text = resolveBatchPrompt(research as never, [{ key: 'TICK-42', text: resolve().text }], {})
    expect(text).toMatch(/\/jresearch TICK-42/)
    expect(text).not.toMatch(/jimplement/)
  })
})

describe('no dispatch path sends /jimplement for a research ticket', () => {
  it('refuses a /jimplement prompt on a research project, and nothing else', () => {
    expect(researchHandoffError(research, '/jimplement TICK-42 in a worktree.')).toMatch(/PROJ-9 is a research project/)
    expect(researchHandoffError(research, 'Work these PROJ-9 tickets… 1. /jimplement TICK-42')).toMatch(/never \/jimplement/)
    expect(researchHandoffError(research, resolve().text)).toBeNull()
    expect(researchHandoffError(build, '/jimplement TICK-7 in a worktree.')).toBeNull()
  })

  it('refuses auto mode on a research project with the reason', () => {
    expect(autoModeBlocker({ projects: [], tickets: [] } as never, research as never)).toMatch(/PROJ-9 is a research project/)
  })
})

describe('a findings document', () => {
  const doc = { id: 'd1', key: 'DOC-5', documentKey: 'tick-42-findings', projectId: 'p-r' }
  const t = { id: 't1', key: 'TICK-42', projectId: 'p-r' }

  it('is a doc on the ticket’s research project, tagged research', () => {
    expect(findingsDocProblem(t, research, doc, ['research'])).toBeNull()
    expect(findingsDocProblem(t, research, doc, ['explainer'])).toMatch(/not tagged "research"/)
    expect(findingsDocProblem(t, research, doc, null)).toMatch(/missing from the pool/)
    expect(findingsDocProblem(t, research, { ...doc, projectId: 'p-b' }, ['research'])).toMatch(/DOC-5 is not a doc on PROJ-9/)
    expect(findingsDocProblem({ ...t, projectId: 'p-b' }, build, { ...doc, projectId: 'p-b' }, ['research'])).toMatch(/not in a research project/)
  })

  it('is recorded on the ticket with a link the API answers with', async () => {
    mkdirSync(appDataDir('jexplain'), { recursive: true })
    await writeDoc('tick-42-findings', { format: 'j-explain', version: 1, key: 'tick-42-findings', title: 'F', createdAt: '', updatedAt: '', blocks: [], glossary: {}, tags: ['research'] } as never)
    await writeDoc('a-spec', { format: 'j-explain', version: 1, key: 'a-spec', title: 'S', createdAt: '', updatedAt: '', blocks: [], glossary: {}, tags: ['spec'] } as never)
    const store = {
      projects: [research, build],
      tickets: [t],
      docs: [doc, { id: 'd2', key: 'DOC-6', documentKey: 'a-spec', projectId: 'p-r' }],
    } as unknown as Store
    const recorded = await resolveFindingsDoc(store, store.tickets[0]!, 'DOC-5')
    expect(recorded).toMatchObject({ docId: 'd1', docKey: 'DOC-5', documentKey: 'tick-42-findings', url: 'https://jticket.local/e/tick-42-findings' })
    expect(await resolveFindingsDoc(store, store.tickets[0]!, null)).toBeNull()
    await expect(resolveFindingsDoc(store, store.tickets[0]!, 'DOC-6')).rejects.toMatchObject({ statusCode: 400 })
    await expect(resolveFindingsDoc(store, store.tickets[0]!, 'DOC-99')).rejects.toMatchObject({ statusCode: 400 })
  })

  it('reads back from the store as stored, anything malformed as none', () => {
    expect(coerceFindingsDoc({ docId: 'd1', docKey: 'DOC-5', documentKey: 'k', at: 't' })).toEqual({ docId: 'd1', docKey: 'DOC-5', documentKey: 'k', url: findingsUrl('k'), at: 't' })
    expect(coerceFindingsDoc(undefined)).toBeNull()
    // A sandbox links to its own reader, never the live one.
    expect(findingsUrl('k', 'http://localhost:43100/')).toBe('http://localhost:43100/e/k')
    expect(findingsUrl('k')).toBe('https://jticket.local/e/k')
    expect(coerceFindingsDoc({ docKey: 'DOC-5' })).toBeNull()
  })
})

describe('a follow-up research ticket', () => {
  const parent = { id: 't1', key: 'TICK-42', projectId: 'p-r' }
  const store = { projects: [research, build], tickets: [parent, { id: 't2', key: 'TICK-7', projectId: 'p-b' }], docs: [] } as unknown as Store

  it('is filed on its parent’s research project, recording the parent', () => {
    expect(resolveFollowUpOf(store, 'p-r', 'TICK-42')).toEqual({ ticketId: 't1', ticketKey: 'TICK-42' })
    expect(resolveFollowUpOf(store, 'p-r', '')).toBeNull()
    for (const [projectId, ref] of [['p-b', 'TICK-42'], ['p-b', 'TICK-7'], ['p-r', 'TICK-404'], [null, 'TICK-42']] as const) {
      try {
        resolveFollowUpOf(store, projectId, ref)
        throw new Error(`expected ${ref} in ${projectId} to be refused`)
      } catch (err) {
        expect(statusOf(err)).toBe(400)
      }
    }
    expect(followUpProblem('p-r', research, parent, 't1')).toMatch(/itself/)
    expect(followUpProblem('p-r', research, { ...parent, projectId: 'p-b' })).toMatch(/same research project/)
  })

  it('is labelled a follow-up once', () => {
    expect(withFollowUpLabel(['afk'])).toEqual(['afk', FOLLOW_UP_LABEL])
    expect(withFollowUpLabel(['afk', FOLLOW_UP_LABEL])).toEqual(['afk', FOLLOW_UP_LABEL])
    expect(withoutFollowUpLabel(['afk', FOLLOW_UP_LABEL])).toEqual(['afk'])
    expect(coerceFollowUpOf({ ticketId: 't1', ticketKey: 'TICK-42' })).toEqual({ ticketId: 't1', ticketKey: 'TICK-42' })
    expect(coerceFollowUpOf('TICK-42')).toBeNull()
  })

  describe('on PATCH', () => {
    const of = { ticketId: 't1', ticketKey: 'TICK-42' }

    it('keeps a type or labels edit that leaves followUpOf alone', () => {
      // PATCH TICK-B {type: "decision"} — the follow-up stays one, the type sticks.
      expect(followUpPatchKind({ type: 'decision', labels: ['afk', FOLLOW_UP_LABEL] }, of, of, false)).toEqual({ type: 'decision', labels: ['afk', FOLLOW_UP_LABEL] })
      // PATCH TICK-B {labels: ["afk"]} — the label's removal sticks.
      expect(followUpPatchKind({ type: 'research', labels: ['afk'] }, of, of, false)).toEqual({ type: 'research', labels: ['afk'] })
    })

    it('makes the ticket research and labels it when followUpOf is sent', () => {
      expect(followUpPatchKind({ type: 'task', labels: ['afk'] }, null, of, true)).toEqual({ type: 'research', labels: ['afk', FOLLOW_UP_LABEL] })
      expect(followUpPatchKind({ type: 'decision', labels: ['afk'] }, of, of, true)).toEqual({ type: 'research', labels: ['afk', FOLLOW_UP_LABEL] })
    })

    it('drops the label once it is no longer a follow-up', () => {
      expect(followUpPatchKind({ type: 'research', labels: ['afk', FOLLOW_UP_LABEL] }, of, null, true)).toEqual({ type: 'research', labels: ['afk'] })
      // Moved out of its project: followUpOf goes without being sent.
      expect(followUpPatchKind({ type: 'research', labels: ['afk', FOLLOW_UP_LABEL] }, of, null, false)).toEqual({ type: 'research', labels: ['afk'] })
      expect(followUpPatchKind({ type: 'task', labels: ['afk'] }, null, null, false)).toEqual({ type: 'task', labels: ['afk'] })
    })
  })
})

describe('the research session in the ledger', () => {
  it('keeps the research role', () => {
    saveSessions([])
    recordSession(sessionRow({ id: 's-research', role: 'research', ticketKey: 'TICK-42', projectId: 'p-r', projectKey: 'PROJ-9', repo: '/code/shop', cwd: '/code/shop' }))
    expect(loadSessions().find((s) => s.id === 's-research')?.role).toBe('research')
  })

  it('is matched by its hand-off on a backfill', () => {
    expect(matchPrompt(resolve().text, [{ id: 'p-r', key: 'PROJ-9', tickets: ['TICK-42'] }])).toMatchObject({ role: 'research', ticketKey: 'TICK-42', projectKey: 'PROJ-9' })
  })
})

describe('the jresearch skill', () => {
  const root = join(__dirname, '..', '..', '..')
  const skill = readFileSync(join(root, 'apps/jticket/.claude/skills/jresearch/SKILL.md'), 'utf8')

  it('forbids confirm-or-verify tickets and publishes findings even when incomplete', () => {
    expect(skill).toMatch(/^name: jresearch$/m)
    expect(skill).toMatch(/\*\*Never\*\* file a ticket asking someone to confirm, verify or double-check/)
    expect(skill).toMatch(/\*\*Publish even when it is incomplete\.\*\*/)
    expect(skill).toMatch(/"tags": \["research"\]/)
    expect(skill).toMatch(/"sources":/)
    expect(skill).toMatch(/"followUpOf": "TICK-7"/)
    expect(skill).toMatch(/\{"findingsDoc": "DOC-31"\}/)
  })

  it('is in the skills manifest', () => {
    const manifest = /SKILLS_MANIFEST=\(([\s\S]*?)\n\)/.exec(readFileSync(join(root, 'jsuite'), 'utf8'))?.[1] ?? ''
    expect(manifest).toMatch(/apps\/jticket\|[^"]*\bjresearch\b/)
  })
})

