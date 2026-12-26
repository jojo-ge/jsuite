// The runner at the repo root: `./<app> <command>` runs `bin/<command>.ts`,
// and with no command it lists the commands that exist. Each case copies the
// runner into a scratch folder of its own with a few commands beside it, so
// what it lists is known.
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const appName: string = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).name

const scratch: string[] = []

function repoWith(commands: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'runner-'))
  scratch.push(dir)
  copyFileSync(join(root, appName), join(dir, appName))
  chmodSync(join(dir, appName), 0o755)
  mkdirSync(join(dir, 'bin', 'lib'), { recursive: true })
  // A module of the commands' library is not a command.
  writeFileSync(join(dir, 'bin', 'lib', 'helper.ts'), 'export {}\n')
  for (const [name, body] of Object.entries(commands)) {
    const file = join(dir, 'bin', name)
    writeFileSync(file, `#!/bin/sh\n${body}\n`)
    chmodSync(file, 0o755)
  }
  return dir
}

function run(dir: string, ...args: string[]) {
  return spawnSync(join(dir, appName), args, { cwd: dir, encoding: 'utf8' })
}

afterEach(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

describe('the runner', () => {
  it('is named after the app, and executable', () => {
    expect(statSync(join(root, appName)).mode & 0o111).not.toBe(0)
  })

  it('runs bin/<command>.ts with the arguments after the command', () => {
    const dir = repoWith({ 'greet.ts': 'echo "greet:$*"' })
    const result = run(dir, 'greet', 'a', 'b c')
    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe('greet:a b c')
  })

  it('passes the command\'s exit code through', () => {
    const dir = repoWith({ 'fail.ts': 'exit 7' })
    expect(run(dir, 'fail').status).toBe(7)
  })

  it('lists the commands that exist when given none', () => {
    const dir = repoWith({ 'up.ts': 'true', 'db-seed.ts': 'true' })
    for (const args of [[], ['help']]) {
      const result = run(dir, ...args)
      expect(result.status).toBe(0)
      const listed = result.stdout.split('\n').filter(line => line.startsWith('  ')).map(line => line.trim())
      expect(listed).toEqual(['db-seed', 'up'])
    }
  })

  it('refuses a command that does not exist, and a path', () => {
    const dir = repoWith({ 'up.ts': 'true' })
    const missing = run(dir, 'down')
    expect(missing.status).toBe(2)
    expect(missing.stderr).toContain('no command "down"')
    expect(run(dir, 'lib/helper').status).toBe(2)
  })
})
