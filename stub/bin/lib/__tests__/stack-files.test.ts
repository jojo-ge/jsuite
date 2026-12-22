// The stacks' files as they are committed: docker-compose.yml, the slot's
// docker-compose.slot.yml, the sandbox's docker-compose.wt.yml and the
// Caddyfile. No host port is a literal in any of them, and a sandbox publishes
// none at all; the project and the OrbStack claim are named after the app,
// only the four services are in the main stack, and each slot's name is routed
// by the main stack's Caddy.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appNames, environmentHost, readAppFile, SERVICES } from '../app.js'
import { SLOT_COMPOSE_FILE, SLOT_NUMBERS, slotUpstreams, slotUpstreamVar } from '../slot.js'
import { CADDYFILE, caddyfilePortProblems, COMPOSE_FILE, composePortProblems, composeProjectName } from '../stack.js'
import { WT_COMPOSE_FILE } from '../wt.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const app = readAppFile(root)
const composeFiles = fs.readdirSync(root).filter(f => /^docker-compose(?:\..+)?\.ya?ml$/.test(f))
const compose = fs.readFileSync(path.join(root, COMPOSE_FILE), 'utf8')
const slotCompose = fs.readFileSync(path.join(root, SLOT_COMPOSE_FILE), 'utf8')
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
const slotServices = serviceBlocks(slotCompose)
const wtCompose = fs.readFileSync(path.join(root, WT_COMPOSE_FILE), 'utf8')
const wtServices = serviceBlocks(wtCompose)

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

  it('hands Caddy each slot\'s upstream from the variables the runner works out, and nothing else of the slots', () => {
    for (const n of SLOT_NUMBERS)
      expect(services.caddy).toContain(`${slotUpstreamVar(n)}: \${${slotUpstreamVar(n)}}`)
    expect(compose.match(/SLOT_\d+_UPSTREAM: /g)).toHaveLength(SLOT_NUMBERS.length)
  })
})

describe('docker-compose.slot.yml', () => {
  it('holds a slot\'s databases and the runners\' container, and no Caddy, dev server or dashboard', () => {
    expect(Object.keys(slotServices).sort()).toEqual(['app', 'db', 'db-test'])
    expect(slotCompose).not.toMatch(/dashboard|minio|transcoder/i)
    expect(slotServices.app).toMatch(/^\s*command: sleep infinity$/m)
  })

  it('names no project of its own: the runner names it <app>-slot-<n>', () => {
    expect(composeProjectName(slotCompose)).toBeNull()
  })

  it('publishes both databases on the service table\'s variables, and the runners\' container nothing', () => {
    expect(slotServices.db).toMatch(/- '\$\{PORT_DB\}:5432'/)
    expect(slotServices['db-test']).toMatch(/- '\$\{PORT_DB_TEST\}:5432'/)
    expect(slotServices.app).not.toMatch(/^\s*ports:/m)
    expect(composePortProblems(slotCompose)).toEqual([])
  })

  // The names come from the runner, worked out from the app's name (app.ts,
  // `environmentEnv`), into the same variables the main stack reads.
  it('names its databases after the app, as the main stack does', () => {
    for (const [service, prefix] of [['db', 'POSTGRES_'], ['db-test', 'POSTGRES_TEST_']] as const) {
      for (const key of ['USER', 'PASSWORD', 'DB']) {
        const line = `      POSTGRES_${key}: \${${prefix}${key}}`
        expect(slotServices[service]!.split('\n'), `${service} ${key}`).toContain(line)
        expect(services[service]!.split('\n'), `${service} ${key}`).toContain(line)
      }
    }
  })

  it('carries no OrbStack label: the main stack\'s Caddy claims every slot\'s name', () => {
    expect(slotCompose).not.toMatch(/dev\.orbstack\./)
  })
})

describe('docker-compose.wt.yml', () => {
  it('holds a sandbox\'s test database and the runners\' sleeping container, and nothing else', () => {
    expect(Object.keys(wtServices).sort()).toEqual(['app', 'db-test'])
    expect(wtServices.app).toMatch(/^\s*command: sleep infinity$/m)
  })

  it('publishes no host port at all', () => {
    expect(wtCompose).not.toMatch(/^\s*(?:ports|expose):/m)
  })

  it('names no project of its own, and carries no OrbStack label: the runner names it <app>-wt-<slug>', () => {
    expect(composeProjectName(wtCompose)).toBeNull()
    expect(wtCompose).not.toMatch(/dev\.orbstack\./)
  })

  it('names its test database after the app, as the main stack does, and hands the runners it inside the network', () => {
    for (const key of ['USER', 'PASSWORD', 'DB'])
      expect(wtServices['db-test']!.split('\n')).toContain(`      POSTGRES_${key}: \${POSTGRES_TEST_${key}}`)
    expect(wtServices.app).toContain('DATABASE_URL_TEST: postgresql://${POSTGRES_TEST_USER}:${POSTGRES_TEST_PASSWORD}@db-test:5432/${POSTGRES_TEST_DB}')
  })
})

describe('every compose file\'s ports', () => {
  it('are each a variable the service table names, the slot\'s file among them', () => {
    expect(composeFiles).toEqual(expect.arrayContaining([COMPOSE_FILE, SLOT_COMPOSE_FILE, WT_COMPOSE_FILE]))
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

describe('the Caddyfile\'s slots', () => {
  /** Each `http://<host> {` site and the upstream its block proxies to. */
  const sites = Object.fromEntries([...caddyfile.matchAll(/^http:\/\/(\S+) \{\n\treverse_proxy (\S+)\n\}$/gm)].map(m => [m[1]!, m[2]!]))

  it('routes each slot\'s wt<n> name to its upstream, before the app\'s own site blocks', () => {
    for (const n of SLOT_NUMBERS) {
      expect(sites[environmentHost(app.name, n)], `slot ${n}`).toBe(`{$${slotUpstreamVar(n)}}`)
      expect(caddyfile.indexOf(`http://${environmentHost(app.name, n)} {`)).toBeLessThan(caddyfile.indexOf('# ── The app\'s own site blocks'))
    }
    expect(Object.keys(sites).sort()).toEqual([appNames(app.name).host, ...SLOT_NUMBERS.map(n => environmentHost(app.name, n))].sort())
  })

  it('sends each upstream to the slot\'s host dev server, on the slot\'s app port', () => {
    const upstreams = slotUpstreams(app.portBase)
    expect(upstreams[slotUpstreamVar(1)]).toBe(`host.docker.internal:${app.portBase + 10}`)
    expect(upstreams[slotUpstreamVar(4)]).toBe(`host.docker.internal:${app.portBase + 40}`)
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

  it('copy no slot dashboard: no command, page or daemon file, and slot starts none', () => {
    const lib = fs.readdirSync(path.join(root, 'bin', 'lib'))
    expect(lib.filter(f => /dashboard|slot-logs|\.html$|daemon/i.test(f))).toEqual([])
    for (const file of ['bin/slot.ts', 'bin/up.ts', 'bin/lib/slot.ts', 'bin/lib/slot-status.ts', 'bin/lib/main-stack.ts'])
      expect(fs.readFileSync(path.join(root, file), 'utf8'), file).not.toMatch(/dashboard/i)
  })
})
