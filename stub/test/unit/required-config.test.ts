import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ALWAYS_REQUIRED,
  assertRequiredConfig,
  collectConfigFailures,
  PRODUCTION_REQUIRED,
} from '../../server/utils/required-config'

/**
 * Two halves of one guarantee, so they live in one file.
 *
 * The first is the assertion itself: what counts as an unbootable configuration.
 * The second is `ENV NODE_ENV=production` in the prod stage of the Dockerfile.
 * Without it every library guard that keys off
 * `process.env.NODE_ENV === 'production'` is disarmed *in production*.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

const IN_PRODUCTION = { isProduction: true }
const OUTSIDE_PRODUCTION = { isProduction: false }

/** Enough to satisfy every requirement in both tiers. */
function validConfig(): Record<string, unknown> {
  return Object.fromEntries(
    [...ALWAYS_REQUIRED, ...PRODUCTION_REQUIRED].map(({ key }) => [key, `set-${key}`]),
  )
}

describe('collectConfigFailures', () => {
  it('finds nothing wrong with a fully configured production environment', () => {
    expect(collectConfigFailures(validConfig(), IN_PRODUCTION)).toEqual([])
  })

  it('finds nothing wrong outside production when only the always-required values are set', () => {
    const config = Object.fromEntries(ALWAYS_REQUIRED.map(({ key }) => [key, 'set']))

    expect(collectConfigFailures(config, OUTSIDE_PRODUCTION)).toEqual([])
  })

  it.each(ALWAYS_REQUIRED)('reports $env missing outside production', (requirement) => {
    const failures = collectConfigFailures(
      { ...validConfig(), [requirement.key]: '' },
      OUTSIDE_PRODUCTION,
    )

    expect(failures).toEqual([`${requirement.env} (runtimeConfig.${requirement.key}) is not set — ${requirement.why}`])
  })

  it.each(PRODUCTION_REQUIRED)('reports $env missing in production', (requirement) => {
    const failures = collectConfigFailures(
      { ...validConfig(), [requirement.key]: '' },
      IN_PRODUCTION,
    )

    expect(failures).toEqual([`${requirement.env} (runtimeConfig.${requirement.key}) is not set — ${requirement.why}`])
  })

  it.each(PRODUCTION_REQUIRED)('tolerates $env missing outside production', (requirement) => {
    const failures = collectConfigFailures(
      { ...validConfig(), [requirement.key]: '' },
      OUTSIDE_PRODUCTION,
    )

    expect(failures).toEqual([])
  })

  it('reports every missing value at once rather than only the first', () => {
    const config = { ...validConfig(), databaseUrl: '', appUrl: '' }

    expect(collectConfigFailures(config, IN_PRODUCTION)).toHaveLength(2)
  })

  it('reports a whitespace-only value as missing', () => {
    const failures = collectConfigFailures({ ...validConfig(), databaseUrl: '   ' }, IN_PRODUCTION)

    expect(failures).toEqual([expect.stringContaining('NUXT_DATABASE_URL')])
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a number', 0],
    ['a boolean', false],
  ])('reports a non-string value (%s) as missing', (_label, value) => {
    const failures = collectConfigFailures({ ...validConfig(), databaseUrl: value }, IN_PRODUCTION)

    expect(failures).toEqual([expect.stringContaining('NUXT_DATABASE_URL')])
  })
})

describe('the requirement lists', () => {
  it('names only keys that exist in nuxt.config.ts\'s runtimeConfig', () => {
    // A typo'd key reads `undefined`, which this module calls missing — so a
    // misspelled requirement would fail *every* boot rather than fail silently.
    // Either way it is wrong, and only reading the config file catches it.
    const nuxtConfig = fs.readFileSync(`${repoRoot}/nuxt.config.ts`, 'utf8')

    for (const { key } of [...ALWAYS_REQUIRED, ...PRODUCTION_REQUIRED])
      expect(nuxtConfig).toContain(`\n    ${key}: `)
  })

  it('names each runtimeConfig key exactly once across both tiers', () => {
    const keys = [...ALWAYS_REQUIRED, ...PRODUCTION_REQUIRED].map(({ key }) => key)

    expect(new Set(keys).size).toBe(keys.length)
  })

  it('derives every env name the way Nuxt does — NUXT_ plus the key, underscored at each capital', () => {
    // An env name written by hand that disagrees would send an operator to set
    // a variable Nuxt never reads.
    for (const { key, env } of [...ALWAYS_REQUIRED, ...PRODUCTION_REQUIRED])
      expect(env).toBe(`NUXT_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`)
  })
})

describe('assertRequiredConfig', () => {
  it('returns without throwing on a valid configuration', () => {
    expect(() => assertRequiredConfig(validConfig(), IN_PRODUCTION)).not.toThrow()
  })

  it('throws with every failure listed, so one deploy fixes them all', () => {
    const config = { ...validConfig(), databaseUrl: '', appUrl: '' }

    expect(() => assertRequiredConfig(config, IN_PRODUCTION))
      .toThrow(/NUXT_DATABASE_URL[\s\S]*NUXT_APP_URL/)
  })

  it('leads with a refusal to start, not a warning', () => {
    expect(() => assertRequiredConfig({}, OUTSIDE_PRODUCTION))
      .toThrow(/^Refusing to start/)
  })
})

describe('the boot gate plugin', () => {
  const plugin = fs.readFileSync(`${repoRoot}/server/plugins/assert-required-config.ts`, 'utf8')

  it('exempts the prerender pass', () => {
    // Asserted against the source rather than by calling the plugin: nothing
    // in-process can set another module's `import.meta.prerender`, so this is
    // the only place the branch can be held down.
    expect(plugin).toMatch(/if \(import\.meta\.prerender\)[ \t]*\n\s*return/)
  })

  it('still asserts outside the prerender pass', () => {
    expect(plugin).toContain('assertRequiredConfig(useRuntimeConfig()')
  })
})

describe('the production image', () => {
  const dockerfile = fs.readFileSync(`${repoRoot}/Dockerfile`, 'utf8')

  it('sets NODE_ENV=production in its last stage', () => {
    const lastStage = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '))

    expect(lastStage).toMatch(/^ENV NODE_ENV=production$/m)
  })
})
