// The main stack's files as they are committed: docker-compose.yml and the
// Caddyfile. No host port is a literal in either, the project and the
// OrbStack claim are named after the app, and only the four services are in.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appNames, readAppFile, SERVICES } from '../app.js'
import { CADDYFILE, caddyfilePortProblems, COMPOSE_FILE, composePortProblems, composeProjectName } from '../stack.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const app = readAppFile(root)
const composeFiles = fs.readdirSync(root).filter(f => /^docker-compose(?:\..+)?\.ya?ml$/.test(f))
const compose = fs.readFileSync(path.join(root, COMPOSE_FILE), 'utf8')
const caddyfile = fs.readFileSync(path.join(root, CADDYFILE), 'utf8')

/** Each service's block of docker-compose.yml, by name: the lines under `services:` indented below its key. */
function serviceBlocks(text: string): Record<string, string> {
  const blocks: Record<string, string[]> = {}
  let inServices = false
  let current: string | null = null
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      inServices = /^services:\s*$/.test(line)
      current = null
      continue
    }
    const key = inServices ? line.match(/^ {2}([\w-]+):\s*$/) : null
    if (key)
      blocks[current = key[1]!] = []
    else if (current)
      blocks[current]!.push(line)
  }
  return Object.fromEntries(Object.entries(blocks).map(([k, v]) => [k, v.join('\n')]))
}

const services = serviceBlocks(compose)

describe('docker-compose.yml', () => {
  it('names its project after the app, in the file', () => {
    expect(composeProjectName(compose)).toBe(appNames(app.name).project)
  })

  it('holds the app, its database, its test database and Caddy, and nothing else', () => {
    expect(Object.keys(services).sort()).toEqual(['app', 'caddy', 'db', 'db-test'])
  })

  it('has no MinIO, transcoder, backup, worker or dashboard', () => {
    expect(compose).not.toMatch(/minio|transcoder|backup|worker|dashboard/i)
  })

  it('publishes the app and both databases on the variables the service table names', () => {
    expect(services.app).toMatch(/- '\$\{PORT_APP\}:3000'/)
    expect(services.db).toMatch(/- '\$\{PORT_DB\}:5432'/)
    expect(services['db-test']).toMatch(/- '\$\{PORT_DB_TEST\}:5432'/)
  })

  it('gives Caddy one OrbStack label, the app\'s host and every name under it, and no host port', () => {
    const labels = (services.caddy!.match(/^\s*dev\.orbstack\.[\w.-]+:.*$/gm) ?? []).map(l => l.trim())
    expect(labels).toEqual([`dev.orbstack.domains: ${appNames(app.name).hostLabel}`])
    for (const [name, block] of Object.entries(services).filter(([name]) => name !== 'caddy'))
      expect(block, name).not.toMatch(/^\s*dev\.orbstack\./m)
    expect(services.caddy).not.toMatch(/^\s*ports:/m)
  })
})

describe('every compose file\'s ports', () => {
  it('are each a variable the service table names', () => {
    expect(composeFiles).toContain(COMPOSE_FILE)
    for (const file of composeFiles)
      expect(composePortProblems(fs.readFileSync(path.join(root, file), 'utf8')), file).toEqual([])
  })
})

describe('composePortProblems', () => {
  const service = (ports: string) => `services:\n  app:\n    image: x\n    ports:\n${ports}\n    volumes:\n      - a:/b\n`

  it('passes a table variable, quoted or not, at the key\'s indent or below it', () => {
    expect(composePortProblems(service(`      - '\${PORT_APP}:3000'\n      - "\${PORT_DB}:5432"\n      - \${PORT_DB_TEST}:5432/tcp`))).toEqual([])
    expect(composePortProblems(service(`    - '\${PORT_APP}:3000'`))).toEqual([])
  })

  it('fails a literal host port', () => {
    expect(composePortProblems(service(`      - '3000:3000'`))).toEqual([`line 5: "3000:3000" publishes a host port that is not '\${PORT_<NAME>}:<port>'`])
    expect(composePortProblems(service(`      - '24678:24678'`))).toHaveLength(1)
  })

  it('fails a variable the table does not name, and one with a host address', () => {
    expect(composePortProblems(service(`      - '\${PORT_MOCKS}:4000'`))).toEqual([`line 5: PORT_MOCKS is not a variable of the service table (PORT_APP, PORT_DB, PORT_DB_TEST)`])
    expect(composePortProblems(service(`      - '127.0.0.1:\${PORT_APP}:3000'`))).toHaveLength(1)
    expect(composePortProblems(service(`      - '\${APP_PORT}:3000'`))).toHaveLength(1)
  })

  it('passes a row added to the table', () => {
    expect(composePortProblems(service(`      - '\${PORT_MOCKS}:4000'`), [...SERVICES, { name: 'mocks', offset: 3 }])).toEqual([])
  })

  it('fails ports written inline or in the long syntax', () => {
    expect(composePortProblems(`services:\n  app:\n    ports: ['\${PORT_APP}:3000']\n`)).toHaveLength(1)
    expect(composePortProblems(service(`      - target: 3000\n        published: 21000`))).toHaveLength(2)
  })

  it('reads nothing outside a ports list', () => {
    expect(composePortProblems(`services:\n  app:\n    expose:\n      - '3000'\n    environment:\n      URL: http://db:5432\n`)).toEqual([])
  })
})

describe('the Caddyfile', () => {
  it('holds no literal port', () => {
    expect(caddyfilePortProblems(caddyfile)).toEqual([])
  })

  it('serves the app\'s host', () => {
    expect(caddyfile).toMatch(new RegExp(`^http://${appNames(app.name).host.replace('.', '\\.')} \\{$`, 'm'))
  })

  it('has a marked place for the app\'s own site blocks, with no site in it yet', () => {
    const start = caddyfile.indexOf('# ── The app\'s own site blocks')
    const end = caddyfile.indexOf('# ── End of the app\'s own site blocks')
    expect(start).toBeGreaterThan(caddyfile.indexOf(`http://${appNames(app.name).host}`))
    expect(end).toBeGreaterThan(start)
    const place = caddyfile.slice(start, end).split('\n').filter(l => l.trim() && !l.trim().startsWith('#'))
    expect(place).toEqual([])
  })
})

describe('caddyfilePortProblems', () => {
  it('fails a literal port in an upstream or a site address', () => {
    expect(caddyfilePortProblems('http://x.local {\n\treverse_proxy app:3000\n}\n')).toEqual(['line 2: "reverse_proxy app:3000" holds the literal port :3000'])
    expect(caddyfilePortProblems('http://x.local:80 {\n}\n')).toHaveLength(1)
    expect(caddyfilePortProblems('wt1.x.local {\n\treverse_proxy host.docker.internal:21010\n}\n')).toHaveLength(1)
  })

  it('passes placeholders, and reads past comments', () => {
    expect(caddyfilePortProblems('# was app:3000\nhttp://x.local {\n\treverse_proxy {$APP_UPSTREAM} # not :80\n\treverse_proxy host.docker.internal:{$PORT_APP}\n}\n')).toEqual([])
  })
})

describe('the commands', () => {
  it('include no dashboard', () => {
    expect(fs.readdirSync(path.join(root, 'bin')).filter(f => /dashboard/i.test(f))).toEqual([])
  })
})
