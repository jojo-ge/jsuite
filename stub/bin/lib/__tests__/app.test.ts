import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { allowedHostsFor, appNames, baseProblem, environmentEnv, environmentHost, environmentProject, environmentUrl, ENVIRONMENTS, nameProblem, portsFor, portVar, portVars, readAppFile, renderEnv, SERVICES, servicesProblem } from '../app.js'
import { parseEnv } from '../env-text.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const app = { name: 'brain', portBase: 21000 }

describe('portsFor', () => {
  it('gives environment n base + 10n + each service\'s offset', () => {
    for (const n of ENVIRONMENTS) {
      for (const { name, offset } of SERVICES)
        expect(portsFor(23400, n, SERVICES)[name]).toBe(23400 + 10 * n + offset)
    }
  })

  it('gives base 21000 the worked example of the decisions', () => {
    const rows = ENVIRONMENTS.map(n => portsFor(21000, n))
    expect(rows).toEqual([
      { app: 21000, db: 21001, dbTest: 21002 },
      { app: 21010, db: 21011, dbTest: 21012 },
      { app: 21020, db: 21021, dbTest: 21022 },
      { app: 21030, db: 21031, dbTest: 21032 },
      { app: 21040, db: 21041, dbTest: 21042 },
    ])
  })

  it('gives no two environments or services of one block the same port, and keeps them in the block', () => {
    const all = ENVIRONMENTS.flatMap(n => Object.values(portsFor(21000, n)))
    expect(new Set(all).size).toBe(all.length)
    expect(all.every(p => p >= 21000 && p < 21090)).toBe(true)
  })

  it('refuses an environment that is not 0 to 4', () => {
    expect(() => portsFor(21000, 5)).toThrow(/no environment 5/)
  })
})

describe('the service table', () => {
  it('names app, db and dbTest at offsets 0, 1 and 2', () => {
    expect(SERVICES.slice(0, 3)).toEqual([{ name: 'app', offset: 0 }, { name: 'db', offset: 1 }, { name: 'dbTest', offset: 2 }])
  })

  it('has unique offsets, each under ten, and unique names', () => {
    expect(servicesProblem(SERVICES)).toBeNull()
    const offsets = SERVICES.map(s => s.offset)
    expect(new Set(offsets).size).toBe(offsets.length)
    expect(offsets.every(o => Number.isInteger(o) && o >= 0 && o < 10)).toBe(true)
    expect(new Set(SERVICES.map(s => s.name)).size).toBe(SERVICES.length)
  })

  it('refuses a table with a shared offset, an offset of ten or more, or a name twice', () => {
    expect(servicesProblem([...SERVICES, { name: 'mocks', offset: 1 }])).toMatch(/offset 1/)
    expect(servicesProblem([...SERVICES, { name: 'mocks', offset: 10 }])).toMatch(/offset 10/)
    expect(servicesProblem([...SERVICES, { name: 'db', offset: 3 }])).toMatch(/twice/)
    expect(() => portsFor(21000, 0, [...SERVICES, { name: 'mocks', offset: 2 }])).toThrow(/offset 2/)
  })

  it('gives a row added to it a PORT_<NAME> in every environment, with no other change', () => {
    const withMocks = [...SERVICES, { name: 'mocks', offset: 3 }]
    for (const n of ENVIRONMENTS) {
      const before = portVars(21000, n)
      const after = portVars(21000, n, withMocks)
      expect(after).toEqual({ ...before, PORT_MOCKS: String(21000 + 10 * n + 3) })
      expect(environmentEnv(app, n, {}, withMocks)).toEqual({ ...environmentEnv(app, n), PORT_MOCKS: String(21000 + 10 * n + 3) })
    }
  })

  it('names each compose variable after its service', () => {
    expect(portVars(21000, 1)).toEqual({ PORT_APP: '21010', PORT_DB: '21011', PORT_DB_TEST: '21012' })
    expect(portVar('mockServer')).toBe('PORT_MOCK_SERVER')
  })
})

describe('baseProblem', () => {
  it('takes a multiple of 100 from 21000 to 42900', () => {
    for (const base of [21000, 21100, 30000, 42900])
      expect(baseProblem(base)).toBeNull()
  })

  it('refuses any other base with one line', () => {
    for (const base of [20900, 21050, 21001, 43000, 0, -21000, 21000.5, '21000', null, undefined]) {
      const problem = baseProblem(base)
      expect(problem, String(base)).toMatch(/multiple of 100 from 21000 to 42900/)
      expect(problem).not.toContain('\n')
    }
  })
})

describe('nameProblem', () => {
  it('takes lowercase letters and digits starting with a letter', () => {
    expect(nameProblem('brain')).toBeNull()
    expect(nameProblem('app2')).toBeNull()
  })

  it('refuses a hyphen, a capital, a leading digit and an empty name', () => {
    for (const name of ['brain-app', 'Brain', '2app', '', 42])
      expect(nameProblem(name), String(name)).not.toBeNull()
  })
})

describe('readAppFile', () => {
  const scratch: string[] = []
  afterEach(() => {
    for (const dir of scratch.splice(0))
      fs.rmSync(dir, { recursive: true, force: true })
  })
  function repoWith(appFile: unknown): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-file-'))
    scratch.push(dir)
    fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify(appFile))
    return dir
  }

  it('reads the stub\'s own app.json', () => {
    const appFile = readAppFile(root)
    expect(nameProblem(appFile.name)).toBeNull()
    expect(baseProblem(appFile.portBase)).toBeNull()
  })

  it('refuses a base outside the range with one line', () => {
    for (const portBase of [21050, 43000]) {
      let message = ''
      try {
        readAppFile(repoWith({ name: 'brain', portBase }))
      }
      catch (error) {
        message = (error as Error).message
      }
      expect(message).toMatch(/multiple of 100 from 21000 to 42900/)
      expect(message).not.toContain('\n')
    }
  })

  it('refuses a bad name', () => {
    expect(() => readAppFile(repoWith({ name: 'brain-app', portBase: 21000 }))).toThrow(/lowercase letters and digits/)
  })
})

describe('names derived from the app\'s name', () => {
  it('names the compose projects, databases and .local hosts after the app', () => {
    const names = appNames('brain')
    expect(names.project).toBe('brain')
    expect(names.slotProject(2)).toBe('brain-slot-2')
    expect(names.sandboxProject('tick-12')).toBe('brain-wt-tick-12')
    expect(names.sandboxPrefix).toBe('brain-wt-')
    expect([names.database, names.databaseUser, names.testDatabase, names.testDatabaseUser]).toEqual(['brain', 'brain', 'brain_test', 'brain_test'])
    expect(names.host).toBe('brain.local')
    expect(names.hostLabel).toBe('brain.local,*.brain.local')
  })

  it('names each environment\'s project and host', () => {
    expect(ENVIRONMENTS.map(n => environmentProject('brain', n))).toEqual(['brain', 'brain-slot-1', 'brain-slot-2', 'brain-slot-3', 'brain-slot-4'])
    expect(ENVIRONMENTS.map(n => environmentHost('brain', n))).toEqual(['brain.local', 'wt1.brain.local', 'wt2.brain.local', 'wt3.brain.local', 'wt4.brain.local'])
    expect(ENVIRONMENTS.map(n => environmentUrl('brain', n))).toEqual(['https://brain.local', 'https://wt1.brain.local', 'https://wt2.brain.local', 'https://wt3.brain.local', 'https://wt4.brain.local'])
  })

  it('keeps one app\'s sandbox prefix from matching another app\'s projects', () => {
    expect(appNames('brain2').sandboxProject('x').startsWith(appNames('brain').sandboxPrefix)).toBe(false)
  })

  it('refuses a name the rule refuses', () => {
    expect(() => appNames('brain-app')).toThrow(/lowercase/)
  })
})

describe('allowedHostsFor', () => {
  // Vite reads a leading dot as the host and every name under it.
  it('lets the dev server accept the host of the URL .env names as APP_URL, and every name under it', () => {
    expect(allowedHostsFor('https://brain.local')).toEqual(['.brain.local'])
    expect(allowedHostsFor('https://wt3.brain.local/')).toEqual(['.wt3.brain.local'])
    expect(allowedHostsFor(environmentEnv({ name: 'brain', portBase: 21000 }, 2).APP_URL)).toEqual(['.wt2.brain.local'])
  })

  it('reads a bare host, as an older .env holds it, as that hostname', () => {
    expect(allowedHostsFor('brain.local')).toEqual(['.brain.local'])
  })

  it('adds no host when APP_URL is unset, empty or names none', () => {
    expect(allowedHostsFor(undefined)).toEqual([])
    expect(allowedHostsFor('')).toEqual([])
    expect(allowedHostsFor('https://')).toEqual([])
  })
})

describe('the .env values', () => {
  it('writes the URLs from the environment\'s derived ports', () => {
    expect(environmentEnv(app, 0)).toMatchObject({
      APP_URL: 'https://brain.local',
      DATABASE_URL: 'postgresql://brain:brain@localhost:21001/brain',
      DATABASE_URL_TEST: 'postgresql://brain_test:brain_test@localhost:21002/brain_test',
      PORT_APP: '21000',
    })
    const slot = environmentEnv({ name: 'brain', portBase: 30500 }, 3)
    expect(slot.APP_URL).toBe('https://wt3.brain.local')
    expect(slot.DATABASE_URL).toBe('postgresql://brain:brain@localhost:30531/brain')
    expect(slot.DATABASE_URL_TEST).toBe('postgresql://brain_test:brain_test@localhost:30532/brain_test')
  })

  it('keeps the passwords the .env already holds', () => {
    const env = environmentEnv(app, 0, { POSTGRES_PASSWORD: 'p1', POSTGRES_TEST_PASSWORD: 'p2' })
    expect(env.DATABASE_URL).toBe('postgresql://brain:p1@localhost:21001/brain')
    expect(env.DATABASE_URL_TEST).toBe('postgresql://brain_test:p2@localhost:21002/brain_test')
  })

  it('fills the example in place and keeps every other line', () => {
    const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8')
    const out = renderEnv(`${example}SECRET=kept\n`, app, 1)
    const env = parseEnv(out)
    expect(env).toMatchObject({ ...environmentEnv(app, 1), SECRET: 'kept' })
    expect(out).toContain('# App\n')
    const keys = out.split('\n').filter(l => l && !l.startsWith('#')).map(l => l.slice(0, l.indexOf('=')))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('refuses a table with no database rows', () => {
    expect(() => environmentEnv(app, 0, {}, SERVICES.filter(s => s.name !== 'dbTest'))).toThrow(/db and dbTest rows/)
  })

  it('writes every value of an empty file', () => {
    expect(parseEnv(renderEnv('', app, 0))).toEqual(environmentEnv(app, 0))
  })
})

describe('the env examples', () => {
  const examples = fs.readdirSync(root).filter(f => /^\.env(?:\..+)?\.example$/.test(f))

  it('exist', () => {
    expect(examples).toContain('.env.example')
  })

  it('hold no port literal', () => {
    for (const file of examples) {
      const text = fs.readFileSync(path.join(root, file), 'utf8')
      expect(text, file).not.toMatch(/:\d{2,5}\b|\b\d{4,5}\b/)
    }
  })
})
