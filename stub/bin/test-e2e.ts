#!/usr/bin/env -S pnpm exec tsx
import type { AddressInfo } from 'node:net'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { activeStack } from './lib/docker.js'
import { missingBrowsers, missingBrowsersMessage, parseDryRunLocations, parseProbeOutput, parseRunSelection, preflightVerdict, requiredBrowsers, selectProjects } from './lib/e2e-browsers.js'
import { runPlaywrightSuite } from './lib/e2e-rerun.js'
import { givenDatabase, hostE2eDatabase, prepareE2eDatabase } from './lib/e2e.js'
import { banner, fail, info, step, success, warn } from './lib/ui.js'

banner('E2E Tests')

// Extra arguments go to Playwright, so a run can be scoped:
//   ./stubapp test-e2e test/playwright/notes.spec.ts
//   ./stubapp test-e2e --grep "deletes a note"
//
// E2E runs on the HOST, not in a container: Playwright drives a real browser —
// its own Chromium build, which `checkBrowsers` below finds on disk before
// anything else runs — and the app under test is a host `pnpm dev` that
// Playwright's webServer boots (playwright.config.ts). Only the database is in
// a container: the main stack's test database server, on the block's port.
//
// It takes no lock. One browser on one worker against a database of its own
// queues behind nothing, and nothing queues behind it (bin/lib/host-lock.ts).
const args = process.argv.slice(2)
const ctx = activeStack()
// A sandbox publishes no port, so a dev server on the host reaches no database of its own.
if (ctx.sandbox) {
  fail(`This checkout is the sandbox ${ctx.sandbox.slug}, which publishes no port: E2E runs on the host against a published test database. Run it in its home, ${ctx.sandbox.home}, or a slot.`)
  process.exit(2)
}
const runDir = ctx.projectDir

// Boot our dev server on a port that is free now. Playwright's webServer reuses
// whatever already answers on PW_PORT — another app's dev server among them —
// so a fixed port would silently drive the wrong app.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.on('error', reject)
    srv.listen(0, () => {
      const { port } = srv.address() as AddressInfo
      srv.close(() => resolve(port))
    })
  })
}

// Playwright's browsers live outside node_modules (its per-host cache), so a
// lockfile-clean install can still be missing one. Unchecked, that run gets
// through the database reset and a dev-server boot only to fail every spec
// with "Executable doesn't exist". So ask, before any of that, which
// executables the selected projects launch and whether each is on disk. Both
// questions go to this checkout, so the config, the Playwright version and
// therefore the browser revisions are the run's own.
//
// The check never blocks a run that would have worked: it fails only when it
// is sure a missing browser launches (`preflightVerdict`), warns when the run
// is narrowed by a spec filter or `--grep`, and skips itself whenever its own
// machinery — the probe, its output, the dry run — does not answer.
function checkBrowsers(): void {
  const selection = parseRunSelection(args)
  if (selection.launchesNothing)
    return

  const probe = spawnSync(
    'pnpm',
    ['exec', 'tsx', path.join(runDir, 'bin', 'lib', 'e2e-browsers-probe.ts'), ...(selection.config ? [selection.config] : [])],
    // The config refuses to load without PW_PORT.
    { cwd: runDir, encoding: 'utf8', env: { ...process.env, PW_PORT } },
  )
  const projects = probe.status === 0 ? parseProbeOutput(probe.stdout ?? '') : null
  if (!projects) {
    warn(`Could not read the Playwright projects, so the browser check is skipped.${probe.stderr ? `\n${probe.stderr.trim()}` : ''}`)
    return
  }
  const headed = selection.headed || Boolean(process.env.PWDEBUG)
  const requirements = requiredBrowsers(selectProjects(projects, selection), headed)

  const targets = requirements.flatMap(r => r.kind === 'registry' ? [r.target] : [])
  let locations = new Map<string, string>()
  if (targets.length) {
    const dryRun = spawnSync('pnpm', ['exec', 'playwright', 'install', '--dry-run', ...targets], { cwd: runDir, encoding: 'utf8' })
    if (dryRun.status === 0)
      locations = parseDryRunLocations(dryRun.stdout ?? '')
    else
      warn('`playwright install --dry-run` failed, so only pinned browser paths are checked.')
  }

  const missing = missingBrowsers(requirements, locations, fs.existsSync)
  switch (preflightVerdict(selection, missing)) {
    case 'fail':
      for (const message of missingBrowsersMessage(missing, runDir))
        fail(message)
      process.exit(1)
      break
    case 'warn':
      for (const message of missingBrowsersMessage(missing, runDir))
        warn(message)
      warn('This run is narrowed (a spec filter, --grep, --last-failed or a shard), so it continues: Playwright fails only if a test reaches a missing browser.')
      break
    case 'pass':
      info(`Browsers: ${requirements.map(r => r.kind === 'registry' ? r.target : r.path).join(', ') || 'none launched'}`)
  }
}

const PW_PORT = process.env.PW_PORT ?? String(await freePort())

step('Checking the Playwright browsers this run launches...')
try {
  checkBrowsers()
}
catch (error) {
  warn(`The browser check could not run, so it is skipped: ${error instanceof Error ? error.message : String(error)}`)
}

// The run's own database in the stack's test database server: `<app>_test_e2e`,
// on the dbTest port of the environment `ctx` is (bin/lib/e2e.ts). A caller's
// own PW_DATABASE_URL is used as given, and its database must exist.
const own = process.env.PW_DATABASE_URL ? givenDatabase(process.env.PW_DATABASE_URL) : hostE2eDatabase(ctx)
// Named by its database and port alone: the URL carries the test password.
info(`Test DB: ${own.name} on ${new URL(own.url).host}`)

// A pristine schema before the run guards against drift. The Playwright global
// setup pushes the schema again, so a raw `PW_PORT=<port> pnpm test:e2e` works; the
// fixture's truncateDb keeps the specs apart.
step('Resetting the E2E database schema...')
try {
  await prepareE2eDatabase(own)
}
catch (error) {
  fail(`Could not reset the E2E database "${own.name}": ${error instanceof Error ? error.message : String(error)}`)
  fail(`Is the test database up? \`./${ctx.app.name} up\` starts it, on localhost:${new URL(own.url).port}.`)
  process.exit(2)
}

if (args.length)
  info(`Playwright args: ${args.join(' ')}`)

// Run Playwright on the host. It boots its own dev server on PW_PORT against the
// E2E database and reuses it across specs. A run of every test judges its own
// failures (bin/lib/e2e-rerun.ts): the failed spec files rerun once, one at a
// time, and only a file that failed alone fails the run. A narrowed run (a spec
// filter, --grep, --project, …) runs once, as given.
step(`Running Playwright on the host (port ${PW_PORT})...`)
const run = await runPlaywrightSuite({
  runDir,
  reportRoot: runDir,
  args,
  env: { ...process.env, DATABASE_URL_TEST: own.url, PW_DATABASE_URL: own.url, PW_PORT },
})

console.log()
if (run.code === 0) {
  success('All E2E tests passed!')
}
else {
  fail(`Playwright exited with code ${run.code}`)
  process.exit(run.code)
}
