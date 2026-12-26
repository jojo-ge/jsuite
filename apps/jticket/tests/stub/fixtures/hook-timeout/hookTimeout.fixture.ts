// The stub suite's hooks in miniature (TICK-1724), run by stubTest.test.ts
// under a config of its own with a short hook timeout: beforeAll takes the
// lock, names the app and starts a wizard that never finishes, so the timeout
// fires; afterAll ends the run the way jstub.stub.test.ts does. A fake Docker
// holds one compose project named after the app, a container and a volume, and
// notes what was still alive, and whether the lock was still held, when the
// removal first reached it. The report lands in <root>/report.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, it } from 'vitest'
import { acquireLock, appDir, type Docker, endRun, lockPath, pidAlive, startWizard, type StubRun, writeRecord } from '../../stubTest'

const root = process.env.JSTUB_FIXTURE_ROOT!
const NAME = 'jstfixture'
const pidFile = join(root, 'install.pid')
const run: StubRun = { name: null, wizard: null }

const objects = new Map([['c1', 'container'], ['v1', 'volume']])
let atRemoval: { wizard: boolean, install: boolean, locked: boolean } | null = null
const docker: Docker = (args) => {
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' })
  const [cmd, sub, ...rest] = args
  if (cmd === 'version') return ok('27.0')
  atRemoval ??= {
    wizard: pidAlive(run.wizard!.pid),
    install: existsSync(pidFile) && pidAlive(Number(readFileSync(pidFile, 'utf8'))),
    locked: existsSync(lockPath(root)),
  }
  const kind = cmd === 'ps' || cmd === 'rm' ? 'container' : cmd
  const ids = [...objects].filter(([, k]) => k === kind).map(([id]) => id)
  if (cmd === 'rm' || sub === 'rm') {
    for (const id of args.filter((a) => objects.has(a))) objects.delete(id)
    return ok()
  }
  // `--format <label>` lists the project's name; `-q`/`-aq` its ids.
  return ok(ids.map((id) => ([sub, ...rest].some((a) => a === '-q' || a === '-aq') ? id : NAME)).join('\n'))
}

beforeAll(async () => {
  if (!acquireLock(root).ok) throw new Error('the fixture could not take the lock')
  run.name = NAME
  writeRecord(root, { name: NAME, madeAt: new Date().toISOString() })
  mkdirSync(appDir(root, NAME), { recursive: true })
  run.wizard = startWizard(process.execPath, [join(__dirname, '..', 'fake-wizard.mjs'), pidFile, join(root, 'up.ran')], {
    cwd: root,
    log: join(root, 'wizard.log'),
  })
  await run.wizard.done
})

afterAll(async () => {
  const end = await endRun(root, run, { docker, graceMs: 2_000, settleMs: 0 })
  writeFileSync(join(root, 'report.json'), JSON.stringify({ atRemoval, left: [...objects.keys()], cutShort: end.cutShort, tree: end.wizard?.tree }))
  // Its own timeout: the config's short hook timeout is for beforeAll.
}, 30_000)

it('never gets here: beforeAll times out', () => {})
