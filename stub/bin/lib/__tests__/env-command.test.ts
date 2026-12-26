// `./<app> env [n]` writes environment n's `.env` from app.json. Each case
// copies the command and its library into a scratch repo of its own, with an
// app.json of the case's choosing, and runs it with the stub's tsx.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parseEnv } from '../env-text.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const scratch: string[] = []

function repoWith(appFile: unknown, files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-command-'))
  scratch.push(dir)
  fs.cpSync(path.join(root, 'bin'), path.join(dir, 'bin'), { recursive: true, filter: src => !src.includes('__tests__') })
  fs.copyFileSync(path.join(root, '.env.example'), path.join(dir, '.env.example'))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify(appFile))
  for (const [name, body] of Object.entries(files))
    fs.writeFileSync(path.join(dir, name), body)
  return dir
}

function run(dir: string, ...args: string[]) {
  return spawnSync(tsx, [path.join(dir, 'bin', 'env.ts'), ...args], { cwd: dir, encoding: 'utf8' })
}

afterEach(() => {
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

describe('env', () => {
  it('writes the main stack\'s .env from the example, with URLs on the derived ports', () => {
    const dir = repoWith({ name: 'brain', portBase: 25600 })
    const result = run(dir)
    expect(result.status, result.stderr).toBe(0)
    const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
    expect(env.APP_URL).toBe('https://brain.local')
    expect(env.DATABASE_URL).toBe('postgresql://brain:brain@localhost:25601/brain')
    expect(env.PORT_APP).toBe('25600')
  })

  it('writes a slot\'s values over the .env already there, keeping its other lines', () => {
    const dir = repoWith({ name: 'brain', portBase: 21000 }, { '.env': 'POSTGRES_PASSWORD=s3cret\nOTHER=kept\n' })
    expect(run(dir, '2').status).toBe(0)
    const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
    expect(env.DATABASE_URL).toBe('postgresql://brain:s3cret@localhost:21021/brain')
    expect(env.OTHER).toBe('kept')
  })

  it('refuses a base off the block grid with one line, and writes nothing', () => {
    const dir = repoWith({ name: 'brain', portBase: 21050 })
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr.trimEnd().split('\n')).toHaveLength(1)
    expect(result.stderr).toMatch(/multiple of 100 from 21000 to 42900/)
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false)
  })

  it('refuses a number that is not an environment', () => {
    const dir = repoWith({ name: 'brain', portBase: 21000 })
    expect(run(dir, '5').stderr).toMatch(/no environment 5/)
    for (const arg of ['', '1.0', 'x']) {
      const result = run(dir, arg)
      expect(result.status, arg).toBe(1)
      expect(result.stderr).toMatch(/not an environment number/)
    }
  })
})
