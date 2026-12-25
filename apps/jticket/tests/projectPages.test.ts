import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEPLOYS_PAGE, TYPE_PAGES, isListedMode, projectHome, runCardId, typePageFor } from '../app/utils/projectPages'

describe('a page per project type', () => {
  it('lists Research, Plans and Builds, in the sidebar\'s order', () => {
    expect(TYPE_PAGES.map((p) => [p.label, p.to, p.mode])).toEqual([
      ['Research', '/research', 'research'],
      ['Plans', '/plans', 'plan'],
      ['Builds', '/builds', 'standard'],
    ])
  })

  it('keeps the standing two and the old audit boards off the type pages: their home is Deploys', () => {
    for (const standing of ['predeploy', 'postdeploy'] as const) {
      const project = { mode: 'standard', standing }
      expect(isListedMode(project)).toBe(false)
      expect(typePageFor(project)).toBeNull()
      expect(projectHome(project)).toEqual({ to: DEPLOYS_PAGE.to, label: DEPLOYS_PAGE.home })
    }
    // A build with no standing mark is a build as before.
    expect(typePageFor({ mode: 'standard', standing: null })?.to).toBe('/builds')
    expect(isListedMode('predeploy')).toBe(false)
    expect(projectHome('predeploy').to).toBe('/deploys')
    expect(projectHome({ mode: 'predeploy' }).to).toBe('/deploys')
  })

  it('finds the page of a listed mode — wayfinder reading as plan — and none for the rest', () => {
    expect(typePageFor('standard')?.to).toBe('/builds')
    expect(typePageFor('wayfinder')?.to).toBe('/plans')
    for (const mode of ['prreview', 'planreview', 'monitor', 'todo', 'backlog', '', null, undefined]) {
      expect(typePageFor(mode)).toBeNull()
      expect(isListedMode(mode)).toBe(false)
    }
  })

  it('sends a project\'s back link to its type\'s page, and the rest to their own homes', () => {
    expect(projectHome('standard')).toEqual({ to: '/builds', label: 'All builds' })
    expect(projectHome('plan')).toEqual({ to: '/plans', label: 'All plans' })
    expect(projectHome('research')).toEqual({ to: '/research', label: 'All research' })
    expect(projectHome('prreview').to).toBe('/reviews')
    expect(projectHome('planreview').to).toBe('/reviews')
    expect(projectHome('monitor').to).toBe('/monitors')
    expect(projectHome('backlog')).toEqual({ to: '/backlog', label: 'Backlog' })
    expect(projectHome('todo')).toEqual({ to: '/', label: 'All projects' })
    expect(projectHome(undefined).to).toBe('/running')
    // Nothing leads to the retired Projects page.
    for (const mode of ['standard', 'plan', 'predeploy', 'research', 'prreview', 'planreview', 'monitor', 'todo', 'backlog', undefined]) {
      expect(projectHome(mode).to).not.toBe('/projects')
    }
  })

  it('anchors a project\'s card on Running by its key', () => {
    expect(runCardId('PROJ-7')).toBe('run-PROJ-7')
  })
})

describe('the retired Projects page', () => {
  const appDir = join(__dirname, '..', 'app')
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : /\.(vue|ts)$/.test(e.name) ? [join(dir, e.name)] : [],
    )

  it('redirects /projects to the homepage, All projects', () => {
    expect(readFileSync(join(appDir, 'pages/projects/index.vue'), 'utf8')).toMatch(/definePageMeta\(\{ redirect: '\/' \}\)/)
  })

  it('has no link pointing at it anywhere in the app', () => {
    // A quoted "/projects" on its own — not /projects/KEY, not /api/projects.
    const bare = /["'`]\/projects(?:[?#][^"'`]*)?["'`]/
    const offenders = files(appDir)
      .filter((f) => !f.endsWith(join('pages', 'projects', 'index.vue')))
      .filter((f) => bare.test(readFileSync(f, 'utf8')))
      .map((f) => relative(appDir, f))
    expect(offenders).toEqual([])
  })
})
