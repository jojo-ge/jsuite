// The shared vitest setup under test/setup/: what the nuxt project runs before
// every file. It holds the environment accommodations every app needs —
// same-origin fetch, the api-fetch restore, unmounting, the heap ceiling — and
// nothing that served a feature the stub does not have: no sign-in session, no
// uploads, no native shell. An app that adds one adds its setup with it.
//
// The server project's setup under test/server/ is the database's: the test
// database, the clean before each test, the runtime-config stub. It carries no
// sign-in helper and no gate matrix or census, which left with the source's
// accounts: an app that adds accounts builds them again.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import config from '~~/vitest.config'

const root = fileURLToPath(new URL('../..', import.meta.url))
const SETUP_DIR = path.join(root, 'test', 'setup')
const SERVER_TEST_DIR = path.join(root, 'test', 'server')

interface ProjectTest {
  name?: string
  setupFiles?: string | string[]
}

/** The repo's own setup files each project names; `@nuxt/test-utils` adds its entry beside them. */
function projectSetupFiles(): Record<string, string[]> {
  const projects = (config.test?.projects ?? []) as Array<{ test?: ProjectTest }>
  return Object.fromEntries(projects.map(project => [
    project.test?.name ?? '?',
    [project.test?.setupFiles ?? []]
      .flat()
      .filter(file => !file.includes('node_modules'))
      .map(file => path.relative(root, path.resolve(root, file)))
      .sort(),
  ]))
}

/** Every file under `dir`, as paths from the root. */
function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort()
}

const setupDirFiles = () => fs.readdirSync(SETUP_DIR).filter(file => file.endsWith('.ts')).sort()

describe('test/setup', () => {
  it('holds every setup file a project names', () => {
    const named = projectSetupFiles()
    expect(named).toEqual({
      unit: [],
      nuxt: [
        'test/setup/auto-unmount.ts',
        'test/setup/heap-ceiling.ts',
        'test/setup/restore-api-fetch.ts',
        'test/setup/same-origin-fetch.ts',
      ],
      server: ['test/server/global-setup.ts'],
    })
    for (const file of Object.values(named).flat())
      expect(fs.existsSync(path.resolve(root, file)), file).toBe(true)
  })

  it('holds the accommodations every app needs, and no other', () => {
    expect(setupDirFiles()).toEqual([
      'auto-unmount.ts',
      'heap-ceiling.ts',
      'restore-api-fetch.ts',
      'same-origin-fetch.ts',
      'same-origin-url.ts',
    ])
  })

  // The words the source's setup used for the features left behind: its auth
  // client and session reads, its upload and media pieces, its native shell.
  it.each([
    /better-auth|\bauth\b|session/i,
    /upload|\bs3\b|minio|video|photo/i,
    /capacitor|native|\bios\b|android/i,
  ])('mentions nothing that served a feature the stub lacks: %s', (word) => {
    for (const file of setupDirFiles())
      expect(fs.readFileSync(path.join(SETUP_DIR, file), 'utf8'), file).not.toMatch(word)
  })
})

describe('test/server', () => {
  // The words of what left with the source's accounts: its sign-in helpers and
  // stand-ins for the session, and the gate matrix with its census of who may
  // call each service method.
  it.each([
    /\bsignIn\b|setupAuthenticatedUser|setupAdminUser|useAuth|getSession|sign[- ]?in/i,
    /gate[- ]?matrix|census/i,
  ])('carries no helper for a feature the stub lacks: %s', (word) => {
    for (const file of filesUnder(SERVER_TEST_DIR))
      expect(fs.readFileSync(path.join(root, file), 'utf8'), file).not.toMatch(word)
  })
})
