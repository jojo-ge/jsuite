import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ESLINT_CACHE_DIR, eslintCacheArgs, eslintCacheFileName, pruneEslintCaches } from '../eslint-cache.js'

describe('eslintCacheFileName', () => {
  it('is the same for the same lockfile', () => {
    expect(eslintCacheFileName('lockfileVersion: 9.0\n')).toBe(eslintCacheFileName('lockfileVersion: 9.0\n'))
  })

  it('changes when the lockfile changes', () => {
    expect(eslintCacheFileName('a: 1.0.0\n')).not.toBe(eslintCacheFileName('a: 1.0.1\n'))
  })

  it('reads a Buffer as its bytes', () => {
    expect(eslintCacheFileName(Buffer.from('x'))).toBe(eslintCacheFileName('x'))
  })
})

describe('pruneEslintCaches', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eslint-cache-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('removes the cache files of another lockfile and keeps the current one', () => {
    const keep = eslintCacheFileName('new')
    const stale = eslintCacheFileName('old')
    writeFileSync(join(dir, keep), '{}')
    writeFileSync(join(dir, stale), '{}')

    expect(pruneEslintCaches(dir, keep)).toEqual([stale])
    expect(readdirSync(dir)).toEqual([keep])
  })

  it('leaves files that are not ESLint caches alone', () => {
    writeFileSync(join(dir, 'README'), '')
    expect(pruneEslintCaches(dir, eslintCacheFileName('x'))).toEqual([])
    expect(readdirSync(dir)).toEqual(['README'])
  })

  it('creates a missing directory', () => {
    const nested = join(dir, 'a', 'b')
    expect(pruneEslintCaches(nested, eslintCacheFileName('x'))).toEqual([])
    expect(existsSync(nested)).toBe(true)
  })
})

describe('eslintCacheArgs', () => {
  it('caches by content at the given file', () => {
    expect(eslintCacheArgs('/c/f')).toEqual(['--cache', '--cache-strategy', 'content', '--cache-location', '/c/f'])
  })

  it('keeps the cache under node_modules, outside the working tree', () => {
    expect(ESLINT_CACHE_DIR.startsWith('node_modules/')).toBe(true)
  })
})
