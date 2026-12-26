import type { DockerRun } from '../stack.js'
import { describe, expect, it } from 'vitest'
import { environmentEnv } from '../app.js'
import { composeArgs, containerTestDatabaseUrl, labelListArgs, orbstackProblem, stackEnv } from '../stack.js'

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
  })
})

describe('stackEnv', () => {
  it('is the given environment\'s values, with the passwords .env holds', () => {
    const env = stackEnv(app, 0, 'POSTGRES_PASSWORD=p1\nPORT_APP=99999\n')
    expect(env).toEqual(environmentEnv(app, 0, { POSTGRES_PASSWORD: 'p1' }))
    expect(env.PORT_APP).toBe('21000')
    expect(env.POSTGRES_PASSWORD).toBe('p1')
  })

  // The environment is the caller's StackContext's: nothing here pins 0.
  it('follows the environment it is given', () => {
    expect(stackEnv(app, 2, '')).toEqual(environmentEnv(app, 2))
    expect(stackEnv(app, 2, '').PORT_APP).toBe('21020')
  })
})

describe('containerTestDatabaseUrl', () => {
  it('reaches the test database inside the compose network, as the stack names it', () => {
    expect(containerTestDatabaseUrl(stackEnv(app, 0, 'POSTGRES_TEST_PASSWORD=p2\n')))
      .toBe('postgresql://brain_test:p2@db-test:5432/brain_test')
  })

  it('never hands the container .env\'s localhost URL', () => {
    const env = stackEnv(app, 0, '')
    expect(env.DATABASE_URL_TEST).toContain('@localhost:')
    expect(containerTestDatabaseUrl(env)).not.toContain('localhost')
  })

  it('refuses a stack that names no test database', () => {
    expect(() => containerTestDatabaseUrl({ POSTGRES_TEST_USER: 'u', POSTGRES_TEST_DB: 'd' })).toThrow(/POSTGRES_TEST_PASSWORD/)
  })
})
