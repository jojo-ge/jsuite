// `app.json` at the repo root holds the app's name and the base of its port
// block, and nothing else: every other per-app value is worked out from them.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const appFile = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'))

describe('app.json', () => {
  it('holds the name and the port base, and nothing else', () => {
    expect(Object.keys(appFile).sort()).toEqual(['name', 'portBase'])
  })

  it('names the app in letters and digits', () => {
    expect(appFile.name).toMatch(/^[a-z][a-z0-9]*$/)
  })

  it('holds the port base as a whole number', () => {
    expect(Number.isInteger(appFile.portBase)).toBe(true)
  })
})
