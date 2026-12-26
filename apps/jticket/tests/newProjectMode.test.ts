import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { coerceProjectMode, loadStore, newProjectMode, NEW_PROJECT_MODES } from '../server/utils/store'

// A new project names its mode. POST /api/projects and the
// import's project entries refuse a missing or unknown mode (400, the valid
// modes listed) instead of making a build; stored projects keep coercing.

describe('newProjectMode — the rule for a new project', () => {
  it('refuses a missing mode, naming every valid mode', () => {
    for (const mode of [undefined, null, '']) {
      const r = newProjectMode(mode)
      expect(r.mode).toBeUndefined()
      expect(r.problem).toContain('must name its mode')
      for (const m of NEW_PROJECT_MODES) expect(r.problem).toContain(m)
      // todo and monitor have their own ways in, and backlog isn't a type to settle on
      expect(r.problem).not.toMatch(/todo|monitor|backlog/)
    }
  })

  it('refuses an unknown mode, naming it and the valid modes', () => {
    for (const mode of ['build', 'review', 'architect', 'researches', 42]) {
      const r = newProjectMode(mode)
      expect(r.mode).toBeUndefined()
      expect(r.problem).toContain('unknown project mode')
      expect(r.problem).toContain('standard, plan')
    }
  })

  it('takes every known mode, and reads wayfinder as plan', () => {
    for (const m of ['standard', 'plan', 'todo', 'prreview', 'monitor', 'research', 'backlog']) {
      expect(newProjectMode(m)).toEqual({ mode: m })
    }
    expect(newProjectMode('wayfinder')).toEqual({ mode: 'plan' })
  })

  it('refuses predeploy, retired — an audit files into the standing Pre-deploy project', () => {
    const r = newProjectMode('predeploy')
    expect(r.mode).toBeUndefined()
    expect(r.problem).toMatch(/retired/)
    expect(r.problem).toContain('/api/projects/standing')
    expect(NEW_PROJECT_MODES).not.toContain('predeploy')
    // One stored before still loads as what it was.
    expect(coerceProjectMode('predeploy')).toBe('predeploy')
  })

  it('refuses planreview, retired — a plan reviews its own spec and ticket plan', () => {
    const r = newProjectMode('planreview')
    expect(r.mode).toBeUndefined()
    expect(r.problem).toMatch(/plan review projects are retired.*Ticket plan tab/)
    expect(NEW_PROJECT_MODES).not.toContain('planreview')
  })

  it('leaves stored projects coercing as before: no mode loads as standard, a retired plan review stays one', () => {
    expect(coerceProjectMode(undefined)).toBe('standard')
    expect(coerceProjectMode('nope')).toBe('standard')
    expect(coerceProjectMode('wayfinder')).toBe('plan')
    expect(coerceProjectMode('planreview')).toBe('planreview')
  })
})

describe('the routes refuse before creating anything', () => {
  beforeAll(() => {
    vi.stubGlobal('defineEventHandler', (h: unknown) => h)
    vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
    vi.stubGlobal('newProjectMode', newProjectMode)
  })
  afterAll(() => vi.unstubAllGlobals())

  const call = async (route: string, body: unknown) => {
    const handler = (await import(route)).default as (event: unknown) => Promise<unknown>
    return handler({ body })
  }

  it('POST /api/projects with no mode, or an unknown one, is a 400 naming the modes', async () => {
    await expect(call('../server/api/projects/index.post', { title: 'No type' })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('standard, plan') })
    await expect(call('../server/api/projects/index.post', { title: 'Odd type', mode: 'build' })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('unknown project mode "build"') })
    await expect(call('../server/api/projects/index.post', { mode: 'planreview', plan: 'PROJ-1' })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('plan review projects are retired') })
  })

  it('an import with one project entry missing its mode is refused whole, and creates nothing', async () => {
    const before = loadStore().projects.length
    await expect(call('../server/api/import.post', {
      projects: [{ title: 'Fine', mode: 'standard' }, { title: 'Typeless' }],
      tickets: [{ title: 'A ticket', project: 'Fine' }],
    })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('project "Typeless": a new project must name its mode') })
    expect(loadStore().projects.length).toBe(before)
  })
})
