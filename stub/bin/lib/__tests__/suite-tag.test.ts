import type { StackContext } from '../docker.js'
import type { DockerRun } from '../stack.js'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { appExecArgs, suiteTagVarFor } from '../docker.js'
import { KILL_TAGGED_SCRIPT, killTaggedInApp } from '../suite-tag.js'

/**
 * Killing a hung suite's process group on the host leaves what it started in the
 * `app` container: the process outlives its docker client. The runner tags each
 * watched run, `appExecArgs` hands the tag to the container, and
 * `killTaggedInApp` ends the processes that carry it.
 */

const ctx = {
  app: { name: 'brain', portBase: 21000 },
  compose: ['compose', '-p', 'brain', '-f', '/code/brain/docker-compose.yml'],
  projectDir: '/code/brain',
} as Pick<StackContext, 'app' | 'compose' | 'projectDir'>

const EXEC = ['compose', '-p', 'brain', '-f', '/code/brain/docker-compose.yml', 'exec']
const TAG_VAR = 'BRAIN_SUITE_TAG'

describe('suiteTagVarFor', () => {
  it('carries the app\'s name in capitals, so two apps\' tags never meet', () => {
    expect(suiteTagVarFor('brain')).toBe(TAG_VAR)
    expect(suiteTagVarFor('brain')).not.toBe(suiteTagVarFor('brain2'))
  })
})

describe('appExecArgs', () => {
  it('runs the command in the app container, with the options as docker flags', () => {
    expect(appExecArgs(ctx, 'pnpm', ['exec', 'vitest'], { env: { A: '1' }, workdir: '/app/x' }, {}))
      .toEqual([...EXEC, '-w', '/app/x', '-e', 'A=1', 'app', 'pnpm', 'exec', 'vitest'])
    expect(appExecArgs(ctx, 'node', [], {}, {})).toEqual([...EXEC, 'app', 'node'])
  })

  it('asks for no TTY when the caller reads the output through a pipe', () => {
    expect(appExecArgs(ctx, 'node', [], { noTty: true }, {})).toEqual([...EXEC, '-T', 'app', 'node'])
  })

  it('hands a suite tag in the host environment on to the container', () => {
    expect(appExecArgs(ctx, 'pnpm', ['exec', 'vitest'], { env: { A: '1' } }, { [TAG_VAR]: 'tag-1' }))
      .toEqual([...EXEC, '-e', 'A=1', '-e', `${TAG_VAR}=tag-1`, 'app', 'pnpm', 'exec', 'vitest'])
  })

  it('adds nothing for an empty tag, or another app\'s', () => {
    expect(appExecArgs(ctx, 'node', [], {}, { [TAG_VAR]: '' })).toEqual([...EXEC, 'app', 'node'])
    expect(appExecArgs(ctx, 'node', [], {}, { OTHER_SUITE_TAG: 'tag-1' })).toEqual([...EXEC, 'app', 'node'])
  })
})

describe('killTaggedInApp', () => {
  it('runs the scan in the app container with the variable and the tag as its arguments, and returns the count', () => {
    const calls: Array<{ args: string[], cwd: string }> = []
    const run: DockerRun = (args, cwd) => {
      calls.push({ args, cwd })
      return { status: 0, stdout: '7\n', stderr: '' }
    }

    expect(killTaggedInApp(ctx, 'tag-1', run)).toBe(7)
    expect(calls).toEqual([{ args: [...EXEC, '-T', 'app', 'sh', '-c', KILL_TAGGED_SCRIPT, 'sh', TAG_VAR, 'tag-1'], cwd: ctx.projectDir }])
  })

  it('returns null when docker fails or prints no count', () => {
    expect(killTaggedInApp(ctx, 'tag-1', () => ({ status: 1, stdout: '', stderr: 'service "app" is not running' }))).toBeNull()
    expect(killTaggedInApp(ctx, 'tag-1', () => ({ status: 0, stdout: 'what\n', stderr: '' }))).toBeNull()
  })
})

// The scan reads `/proc`, which the app container has and a macOS host does not.
describe.skipIf(!fs.existsSync('/proc/self/environ'))('kILL_TAGGED_SCRIPT', () => {
  const start = (tag: string) => {
    const child = spawn('sleep', ['300'], { env: { ...process.env, [TAG_VAR]: tag }, stdio: 'ignore' })
    const ended = new Promise<NodeJS.Signals | null>(resolve => child.once('exit', (_code, signal) => resolve(signal)))
    return { child, ended }
  }
  const scan = (tag: string) => spawnSync('sh', ['-c', KILL_TAGGED_SCRIPT, 'sh', TAG_VAR, tag], { encoding: 'utf8' })

  it('kills every process that carries the tag, and no other', async () => {
    const tag = `spec-${process.pid}-${Date.now()}`
    const mine = [start(tag), start(tag)]
    // The same tag with more after it is another run's.
    const other = start(`${tag}-other`)
    try {
      const result = scan(tag)

      expect(result.status).toBe(0)
      expect(result.stdout.trim()).toBe('2')
      expect(await Promise.all(mine.map(p => p.ended))).toEqual(['SIGKILL', 'SIGKILL'])
      expect(other.child.exitCode).toBeNull()
      expect(other.child.signalCode).toBeNull()
    }
    finally {
      for (const p of [...mine, other])
        p.child.kill('SIGKILL')
    }
  })

  it('prints 0 when nothing carries the tag', () => {
    const result = scan(`spec-none-${process.pid}-${Date.now()}`)
    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe('0')
  })
})
