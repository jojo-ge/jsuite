import type { DockerRun } from '../stack.js'
import fs from 'node:fs'
import os from 'node:os'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { environmentEnv } from '../app.js'
import { slotUpstreams } from '../slot.js'
import { REAL_PROBES } from '../slot-status.js'
import { capture, composeArgs, containerTestDatabaseUrl, labelListArgs, orbstackProblem, runDockerAsync, stackEnv } from '../stack.js'

const app = { name: 'brain', portBase: 21000 }

function dockerSaying(status: number, stdout: string, stderr = ''): DockerRun {
  return () => ({ status, stdout, stderr })
}

describe('orbstackProblem', () => {
  it('passes OrbStack', () => {
    expect(orbstackProblem(dockerSaying(0, 'OrbStack\n'), '/')).toBeNull()
  })

  it('refuses any other Docker in one line that names it', () => {
    const problem = orbstackProblem(dockerSaying(0, 'Docker Desktop\n'), '/')
    expect(problem).toMatch(/"Docker Desktop", not OrbStack/)
    expect(problem).not.toContain('\n')
  })

  it('refuses a Docker that does not answer, in one line', () => {
    const problem = orbstackProblem(dockerSaying(1, '', 'Cannot connect to the Docker daemon\nIs it running?\n'), '/')
    expect(problem).toMatch(/not answering \(Cannot connect to the Docker daemon\).*OrbStack/)
    expect(problem).not.toContain('\n')
  })

  it('asks docker for the operating system it runs on', () => {
    const asked: string[][] = []
    orbstackProblem((args) => {
      asked.push(args)
      return { status: 0, stdout: 'OrbStack', stderr: '' }
    }, '/')
    expect(asked).toEqual([['info', '--format', '{{.OperatingSystem}}']])
  })
})

describe('capture', () => {
  it('answers a command\'s exit status and its output, run from the directory given, without blocking', async () => {
    const run = capture(process.execPath, ['-e', 'console.log(process.cwd()); console.error("why"); process.exit(3)'], os.tmpdir())
    expect(run).toBeInstanceOf(Promise)
    expect(await run).toEqual({ status: 3, stdout: `${fs.realpathSync(os.tmpdir())}\n`, stderr: 'why\n' })
    expect(await capture(process.execPath, ['-e', 'console.log("ok")'])).toEqual({ status: 0, stdout: 'ok\n', stderr: '' })
  })

  it('answers a null status for a command that could not start', async () => {
    expect(await capture('no-such-command-on-this-machine', [])).toEqual({ status: null, stdout: '', stderr: '' })
  })
})

describe('runDockerAsync', () => {
  // Docker is run in this module alone: the reader of the environments brings no runner of its own.
  it('is the docker probe the environments\' reader asks', () => {
    expect(REAL_PROBES.docker).toBe(runDockerAsync)
  })
})

describe('composeArgs', () => {
  it('names the app\'s project and its compose file, whatever folder it is in', () => {
    expect(composeArgs('/x/brain-app/', 'brain')).toEqual(['compose', '-p', 'brain', '-f', '/x/brain-app/docker-compose.yml', '--project-directory', '/x/brain-app'])
  })
})

describe('labelListArgs', () => {
  it('matches the project label whole, so no other project is listed', () => {
    expect(labelListArgs('container', 'brain')).toEqual(['ps', '-aq', '--filter', 'label=com.docker.compose.project=brain'])
    expect(labelListArgs('volume', 'brain')).toEqual(['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=brain'])
    expect(labelListArgs('network', 'brain')).toEqual(['network', 'ls', '-q', '--filter', 'label=com.docker.compose.project=brain'])
    expect(labelListArgs('image', 'brain-wt-tick-1')).toEqual(['images', '-q', '--filter', 'label=com.docker.compose.project=brain-wt-tick-1'])
  })
})

describe('stackEnv', () => {
  it('hands the main stack\'s Caddy every slot\'s upstream: its host dev server on the slot\'s app port', () => {
    expect(Object.entries(stackEnv(app, 0, '')).filter(([k]) => k.startsWith('SLOT_'))).toEqual([
      ['SLOT_1_UPSTREAM', 'host.docker.internal:21010'],
      ['SLOT_2_UPSTREAM', 'host.docker.internal:21020'],
      ['SLOT_3_UPSTREAM', 'host.docker.internal:21030'],
      ['SLOT_4_UPSTREAM', 'host.docker.internal:21040'],
    ])
  })

  it('is the given environment\'s values, with the passwords .env holds', () => {
    const env = stackEnv(app, 0, 'POSTGRES_PASSWORD=p1\nPORT_APP=99999\n')
    expect(env).toEqual({ ...environmentEnv(app, 0, { POSTGRES_PASSWORD: 'p1' }), ...slotUpstreams(app.portBase) })
    expect(env.PORT_APP).toBe('21000')
    expect(env.POSTGRES_PASSWORD).toBe('p1')
  })

  // The environment is the caller's StackContext's: nothing here pins 0.
  it('follows the environment it is given', () => {
    expect(stackEnv(app, 2, '')).toEqual({ ...environmentEnv(app, 2), ...slotUpstreams(app.portBase) })
    expect(stackEnv(app, 2, '').PORT_APP).toBe('21020')
  })
})

describe('containerTestDatabaseUrl', () => {
  // What `./brain env` writes into .env for the main stack: the test database on its published port.
  const envText = `DATABASE_URL_TEST=${environmentEnv(app, 0, { POSTGRES_TEST_PASSWORD: 'p2' }).DATABASE_URL_TEST}\n`

  it('reads it from .env when the shell has none, as the container reaches that database', () => {
    expect(envText).toContain('@localhost:21002/')
    expect(containerTestDatabaseUrl(app, 0, {}, envText)).toBe('postgresql://brain_test:p2@db-test:5432/brain_test')
  })

  it('takes the shell\'s value over .env\'s', () => {
    expect(containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: 'postgresql://ci:ci@pg.internal:5432/ci_test' }, envText))
      .toBe('postgresql://ci:ci@pg.internal:5432/ci_test')
    expect(containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: 'postgresql://brain_test:shell@localhost:21002/brain_test' }, envText))
      .toBe('postgresql://brain_test:shell@db-test:5432/brain_test')
  })

  it('with neither, refuses in one line that names the key', () => {
    const refusal = () => containerTestDatabaseUrl(app, 0, {}, 'POSTGRES_TEST_PASSWORD=p2\n')
    expect(refusal).toThrow(/^DATABASE_URL_TEST is set in neither the shell nor \.env: run `\.\/brain env`/)
    expect(refusal).toThrow(/^[^\n]*$/)
    expect(() => containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: '' }, '')).toThrow(/^DATABASE_URL_TEST is set in neither/)
  })

  it('refuses a value that is not a URL, saying where it came from', () => {
    expect(() => containerTestDatabaseUrl(app, 0, {}, 'DATABASE_URL_TEST=brain_test\n')).toThrow('DATABASE_URL_TEST in .env is not a URL.')
  })

  it('never hands the container a localhost URL it cannot reach', () => {
    expect(() => containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: 'postgresql://u:p@127.0.0.1:5433/t' }, envText))
      .toThrow('DATABASE_URL_TEST in the shell names 127.0.0.1:5433, which the app container cannot reach: this stack publishes its test database on localhost:21002.')
    for (const host of ['LOCALHOST', '0.0.0.0', '[::1]'])
      expect(() => containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: `postgresql://u:p@${host}:5433/t` }, '')).toThrow(/cannot reach/)
    expect(() => containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: 'postgresql:///t' }, '')).toThrow(/cannot reach/)
    expect(containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: 'postgresql://u:p@[::1]:21002/t?sslmode=disable' }, ''))
      .toBe('postgresql://u:p@db-test:5432/t?sslmode=disable')
    // A .env written for an older port base.
    expect(() => containerTestDatabaseUrl(app, 0, {}, 'DATABASE_URL_TEST=postgresql://u:p@localhost:5433/t\n')).toThrow(/in \.env names localhost:5433/)
  })

  it('follows the environment it is given', () => {
    const slot2 = environmentEnv(app, 2).DATABASE_URL_TEST!
    expect(containerTestDatabaseUrl(app, 2, { DATABASE_URL_TEST: slot2 }, '')).toBe('postgresql://brain_test:brain_test@db-test:5432/brain_test')
    expect(() => containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: slot2 }, '')).toThrow(/cannot reach/)
  })

  it('keeps a password that needed encoding', () => {
    expect(containerTestDatabaseUrl(app, 0, { DATABASE_URL_TEST: 'postgresql://u:p%40ss@localhost:21002/t' }, '')).toBe('postgresql://u:p%40ss@db-test:5432/t')
  })
})
