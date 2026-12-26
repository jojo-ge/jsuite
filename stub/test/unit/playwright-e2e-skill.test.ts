import type { PlaywrightTestConfig } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

/**
 * The `playwright-e2e` skill is what the next spec author reads to decide
 * which project and directory a spec belongs to. A project or a spec
 * directory added to `playwright.config.ts` without the skill following
 * leaves it naming a layout the suite no longer has.
 *
 * Pinned against the real config both ways: every configured project, and
 * the directory its specs live in, is named in the skill; and every project
 * the skill names is one the config has.
 */

// Each case imports playwright.config.ts, which loads @playwright/test cold:
// about 1 s on an idle host, and past the 5 s default under load. Nothing here
// races, so it gets a longer allowance.
vi.setConfig({ testTimeout: 30_000 })

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const skill = fs.readFileSync(path.join(repoRoot, '.claude/skills/playwright-e2e/SKILL.md'), 'utf8')

/** A project name as the skill writes one, in backticks: `chromium`, `webkit-mobile`. */
const PROJECT_NAME_RE = /`((?:chromium|firefox|webkit)(?:-[a-z]+)*)`/g
/** The spec directory a project's `testMatch` regex opens with, e.g. `webkit` in /webkit\/.*\.spec\.ts/. */
const TEST_MATCH_DIR_RE = /^\^?([\w-]+)\\\//

async function loadConfig(): Promise<PlaywrightTestConfig> {
  const env = { ...process.env }
  try {
    // The config refuses to load without the dev server's port.
    process.env.PW_PORT = '4000'
    return (await import('../../playwright.config')).default
  }
  finally {
    // Loading the config writes PW_* defaults into the environment.
    for (const key of Object.keys(process.env)) {
      if (!(key in env))
        delete process.env[key]
    }
    Object.assign(process.env, env)
  }
}

/** Where a project's specs live: its own `testDir`, else the directory its `testMatch` opens with under the config's. */
function specDirectory(config: PlaywrightTestConfig, project: NonNullable<PlaywrightTestConfig['projects']>[number]): string {
  const testDir = project.testDir ?? config.testDir
  expect(testDir, `${project.name} has a testDir`).toBeDefined()
  const match = project.testMatch
  if (match === undefined)
    return testDir!
  expect(match, `${project.name} testMatch`).toBeInstanceOf(RegExp)
  const dir = TEST_MATCH_DIR_RE.exec((match as RegExp).source)?.[1]
  expect(dir, `${project.name} testMatch ${String(match)} opens with a directory`).toBeDefined()
  return `${testDir}/${dir}`
}

describe('the playwright-e2e skill matches playwright.config.ts', () => {
  it('names every configured project and the directory its specs live in', async () => {
    const config = await loadConfig()
    const projects = config.projects ?? []
    expect(projects.length).toBeGreaterThan(0)

    for (const project of projects) {
      expect(skill.includes(`\`${project.name}\``), `the skill names project ${project.name}`).toBe(true)
      const dir = specDirectory(config, project)
      expect(skill.includes(`\`${dir}/\``) || skill.includes(`\`${dir}\``), `the skill names ${dir}/, where ${project.name} specs live`).toBe(true)
    }
  })

  it('names no project the config does not have', async () => {
    const configured = new Set(((await loadConfig()).projects ?? []).map(p => p.name))
    const named = new Set(Array.from(skill.matchAll(PROJECT_NAME_RE), match => match[1]!))

    expect(named.size).toBeGreaterThan(0)
    expect([...named].filter(name => !configured.has(name!))).toEqual([])
  })
})
