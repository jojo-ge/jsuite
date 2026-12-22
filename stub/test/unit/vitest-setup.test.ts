// The shared vitest setup under test/setup/: what the nuxt project runs before
// every file. It holds the environment accommodations every app needs —
// same-origin fetch, the api-fetch restore, unmounting, the heap ceiling — and
// nothing that served a feature the stub does not have: no sign-in session, no
// uploads, no native shell. An app that adds one adds its setup with it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import config from '~~/vitest.config'

const root = fileURLToPath(new URL('../..', import.meta.url))
const SETUP_DIR = path.join(root, 'test', 'setup')

interface ProjectTest {
  name?: string
  setupFiles?: string | string[]
}

/** The repo's own setup files a project names; `@nuxt/test-utils` adds its entry beside them. */
function projectSetupFiles(): string[] {
  const projects = (config.test?.projects ?? []) as Array<{ test?: ProjectTest }>
  return projects
    .flatMap(project => [project.test?.setupFiles ?? []].flat())
    .filter(file => !file.includes('node_modules'))
}

const setupDirFiles = () => fs.readdirSync(SETUP_DIR).filter(file => file.endsWith('.ts')).sort()

describe('test/setup', () => {
  it('holds every setup file a project names', () => {
    const named = projectSetupFiles()
    expect(named.map(file => path.relative(root, path.resolve(root, file))).sort()).toEqual([
      'test/setup/auto-unmount.ts',
      'test/setup/heap-ceiling.ts',
      'test/setup/restore-api-fetch.ts',
      'test/setup/same-origin-fetch.ts',
    ])
    for (const file of named)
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
