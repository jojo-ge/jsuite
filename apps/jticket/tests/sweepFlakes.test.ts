// A merge sweep and Gate health (TICK-1695): every form of the tip check
// states the reruns, the structured `verify.flakes` list and that the sweep
// fixes nothing; the report's flakes become sightings with the sweep as their
// source, once per sweep, without touching the tip's colour; the journal's
// merge-reported event carries the count.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { coerceTipVerify, newAutoLoop, type AutoLoop } from '../app/utils/autoLoop'
import { sweepFlakeRule } from '../app/utils/gateIssues'
import { resolveMergePrompt } from '../app/utils/prompts'
import { journalEvents } from '../app/utils/runJournal'
import type { Project, Store } from '../server/utils/store'

const AT = '2026-12-20T10:00:00.000Z'
const REPO = '/repo/tnt'

let mod: typeof import('../server/utils/autoLoop')
beforeAll(async () => {
  vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  vi.stubGlobal('now', () => AT)
  mod = await import('../server/utils/autoLoop')
})

const sweeping = (patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, phase: 'merging', prs: ['PR-1'], mergeDispatchedAt: 'sweep-1', ...patch })

function world(auto: AutoLoop) {
  const project = { id: 'p1', key: 'PROJ-1', title: 'Build', mode: 'standard', repo: REPO, share: null, prompts: {}, auto } as unknown as Project
  const store = {
    projects: [project],
    tickets: [],
    docs: [],
    prs: [],
    repos: [{ path: REPO, slug: '', defaultBranch: 'main', prompts: {}, verificationRules: [] }],
    counters: { project: 1, ticket: 0 },
  } as unknown as Store
  return { store, project }
}

const FLAKE = { file: 'apps/web/tests/cart.test.ts', test: 'cart > adds an item', kind: 'flake', reruns: 1, error: 'expected 2 to be 1' }

describe('the tip check', () => {
  it('states the reruns, the flakes list and that the sweep fixes nothing — in every form', () => {
    const forms = [
      mod.mergeReportInstruction('PROJ-1'),
      mod.mergeReportInstruction('PROJ-1', { level: 'light' }),
      mod.mergeReportInstruction('PROJ-1', { level: 'failed', failed: ['backend'] }),
      mod.mergeReportInstruction('PROJ-1', { level: 'full', gateSweep: true }),
      // A graph's merge-down sends the gate sweep at the codebase's ceiling.
      mod.mergeReportInstruction('PROJ-1', { level: 'light', gateSweep: true, sweep: AT }),
    ]
    for (const text of forms) {
      expect(text).toContain(sweepFlakeRule())
      expect(text).toContain('up to three times')
      expect(text).toContain('"flakes": [{"file"')
      expect(text).toContain('The sweep fixes nothing itself')
      expect(text).toContain('a green tip with flakes is still green')
      expect(text).not.toContain('load flake')
      // How to wait for it: no poll loop (RF-39).
      expect(text).toContain('To wait for it, start it in the background and end your turn: its task notification wakes you when it finishes. Arm no Monitor, and run no sleep or placeholder command to wait.')
      expect(text).not.toContain('\n')
    }
  })

  it('says how to wait after an override of the merge prompt too', () => {
    const { project } = world(sweeping())
    const sweep = resolveMergePrompt(project, ['PR-1'], {}, { prompts: { merge: 'Land {prs} our own way.' } } as never)
    expect(sweep).toMatch(/^Land PR-1 our own way\./)
    expect(`${sweep} ${mod.mergeReportInstruction(project.key)}`).toContain('Arm no Monitor')
  })

  it("names the codebase's known flakes when it has some", () => {
    const flakes = [{ key: 'GI-3', file: 'apps/web/tests/cart.test.ts', test: 'cart > adds an item', seen: 4 }]
    const text = mod.mergeReportInstruction('PROJ-1', { repo: REPO, knownFlakes: flakes })
    expect(text).toContain('Known flakes here, most seen first: GI-3 apps/web/tests/cart.test.ts › cart > adds an item')
    expect(text).toContain('GET http://localhost:43000/api/gate-health?repo=%2Frepo%2Ftnt')
    expect(mod.mergeReportInstruction('PROJ-1')).not.toContain('Known flakes')
  })
})

describe("the sweep's report", () => {
  it('turns its flakes into sightings with the sweep as source and the project named; a green tip stays green', () => {
    const { store, project } = world(sweeping())
    const res = mod.applyMergeReport(store, project, { sweep: 'sweep-1', unmerged: [], verify: { status: 'green', summary: 'all green after a rerun', flakes: [FLAKE] } }, { tip: 'sha', ceiling: 'full', now: AT })
    expect(res.error).toBeNull()
    expect(res.auto!.mergeReport!.verify).toMatchObject({ status: 'green', flakes: 1 })
    expect(res.auto!.tipGate).toMatchObject({ status: 'green' })
    expect(store.gateIssues).toHaveLength(1)
    expect(store.gateIssues![0]!.sightings[0]).toMatchObject({ source: 'sweep', projectKey: 'PROJ-1', reruns: 1, sourceRef: 'sweep:PROJ-1:sweep-1' })
  })

  it('drops and names a malformed flake, never refusing the report', () => {
    const { store, project } = world(sweeping())
    const res = mod.applyMergeReport(store, project, { verify: { status: 'green', flakes: [FLAKE, { test: 'no file' }, 7] } }, { tip: 'sha', ceiling: 'full', now: AT })
    expect(res.error).toBeNull()
    expect(res.auto!.mergeReportedAt).toBe(AT)
    expect(res.flakes.recorded).toHaveLength(1)
    expect(res.flakes.dropped.map((d) => d.index)).toEqual([1, 2])
    expect(res.flakes.dropped[0]!.why).toMatch(/file/)
    // Not a list at all: the report still lands.
    const other = world(sweeping())
    const bad = mod.applyMergeReport(other.store, other.project, { verify: { status: 'red', flakes: 'cart.test.ts' } }, { tip: 'sha', ceiling: 'full', now: AT })
    expect(bad.error).toBeNull()
    expect(bad.auto!.mergeReport!.verify!.status).toBe('red')
    expect(bad.flakes.dropped).toHaveLength(1)
  })

  it('adds its sightings once, however often the same report is applied', () => {
    const { store, project } = world(sweeping())
    const body = { sweep: 'sweep-1', verify: { status: 'green', flakes: [FLAKE] } }
    mod.applyMergeReport(store, project, body, { tip: 'sha', ceiling: 'full', now: AT })
    const again = mod.applyMergeReport(store, project, body, { tip: 'sha', ceiling: 'full', now: AT })
    expect(again.error).toBeNull()
    expect(store.gateIssues![0]!.sightings).toHaveLength(1)
  })

  it('records the flakes of a report nobody waits on, and still refuses it', () => {
    const { store, project } = world(sweeping({ phase: 'implementing', mergeDispatchedAt: '' }))
    const res = mod.applyMergeReport(store, project, { sweep: 'sweep-old', verify: { status: 'green', flakes: [FLAKE] } }, { tip: 'sha', ceiling: 'full', now: AT })
    expect(res.error).toMatchObject({ statusCode: 409 })
    expect(store.gateIssues![0]!.sightings).toHaveLength(1)
  })

  it('keeps the count off the wire unless the server stamps it', () => {
    expect(coerceTipVerify({ status: 'green', flakes: [FLAKE] })).not.toHaveProperty('flakes')
    expect(coerceTipVerify({ status: 'green', flakes: 2 })).toMatchObject({ flakes: 2 })
  })

  it("puts the count on the journal's merge-reported event", () => {
    const before = sweeping()
    const after: AutoLoop = { ...before, mergeReportedAt: AT, mergeReport: { unmerged: [], verify: { status: 'green', scope: 'full', summary: 'ok', tickets: [], failed: [], flakes: 2 } } }
    const ev = journalEvents(before, after, AT).find((e) => e.kind === 'merge-reported')
    expect(ev?.data).toMatchObject({ flakes: 2 })
    expect(ev?.detail).toContain('tip green with 2 flakes')
    const none = journalEvents(before, { ...after, mergeReport: { unmerged: [], verify: { status: 'green', scope: 'full', summary: '', tickets: [], failed: [] } } }, AT).find((e) => e.kind === 'merge-reported')
    expect(none?.data).toMatchObject({ flakes: 0 })
  })
})
