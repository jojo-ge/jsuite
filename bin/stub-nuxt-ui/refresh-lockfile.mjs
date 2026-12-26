#!/usr/bin/env node
// Refreshes the Nuxt UI option's lockfile (bin/stub-nuxt-ui/pnpm-lock.yaml)
// from the stub as it is now: run it after any dependency change to stub/ —
// once stub/pnpm-lock.yaml is refreshed — and after a change to the option's
// `dependencies` in option.json. Commit the lockfile it writes with that
// change: jStub's test installs the Nuxt UI shape frozen from it, and fails at
// that install while the two are out of step.
//
//   node bin/stub-nuxt-ui/refresh-lockfile.mjs
//
// It makes, in a temporary folder, the package file a Nuxt UI app gets (the
// wizard's own withDependencies, as nuxtUiFiles uses it), beside the stub's
// pnpm-workspace.yaml (its overrides and its release-age window) and the
// stub's own lockfile as the start, so every package both shapes hold keeps
// the version the stub has where the option allows; then `pnpm install
// --lockfile-only`, which resolves without installing, and copies the
// lockfile back. Plain node, no dependencies.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { LOCKFILE, NUXT_UI_DIR, readNuxtUiOption, withDependencies } from '../lib/stub.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const STUB = path.join(ROOT, 'stub')

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'jstub-nuxt-ui-lock-'))
try {
  const { dependencies } = readNuxtUiOption()
  fs.writeFileSync(path.join(work, 'package.json'), withDependencies(fs.readFileSync(path.join(STUB, 'package.json'), 'utf8'), dependencies))
  fs.copyFileSync(path.join(STUB, 'pnpm-workspace.yaml'), path.join(work, 'pnpm-workspace.yaml'))
  fs.copyFileSync(path.join(STUB, LOCKFILE), path.join(work, LOCKFILE))
  if (fs.existsSync(path.join(STUB, 'patches'))) fs.cpSync(path.join(STUB, 'patches'), path.join(work, 'patches'), { recursive: true })
  const res = spawnSync('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], { cwd: work, stdio: 'inherit' })
  if (res.error || res.status !== 0) {
    process.stderr.write(`refresh-lockfile: \`pnpm install --lockfile-only\` ${res.error ? `could not run (${res.error.message})` : `exited ${res.status}`}; the option's lockfile is unchanged.\n`)
    process.exitCode = 1
  } else {
    fs.copyFileSync(path.join(work, LOCKFILE), path.join(NUXT_UI_DIR, LOCKFILE))
    process.stdout.write(`refresh-lockfile: wrote ${path.relative(ROOT, path.join(NUXT_UI_DIR, LOCKFILE))}; commit it with the change it follows.\n`)
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
