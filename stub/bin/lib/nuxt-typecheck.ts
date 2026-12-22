// What `nuxi typecheck` does, minus the bug that lets an OOM pass bin/check.
// Runs inside the `app` container — `bin/check` execs it there with
// `pnpm exec tsx` — and is not a `./stubapp` command.
//
// `nuxi typecheck` runs vue-tsc through tinyexec, which reports a child killed
// by a signal as `exitCode: undefined` and so never throws: a vue-tsc that died
// of a heap OOM left nuxi exiting 0. Here the child is spawned directly and its
// signal becomes a non-zero exit (`runChecker`).
//
// Type generation copies nuxi's: load Nuxt in prepare mode, write the types,
// build the templates, close — the close in a `finally` (`generateTypes`).
// Not `nuxi prepare`, which first clears `.nuxt/` — the build dir a running
// `nuxt dev` serves from in the main checkout.
//
// Diagnostics in files git ignores are dropped, with one line that counts them:
// a gitignored scratch page in the main checkout would otherwise fail its check
// with errors no branch tip carries.
// `bin/check` lists those paths on the host and passes them in
// `IGNORED_PATHS_ENV`; `bin/lib/ignored-diagnostics.ts` says why and how.
import { createRequire } from 'node:module'
import process from 'node:process'
import { buildNuxt, loadNuxt, writeTypes } from 'nuxt/kit'
import { decodeIgnoredPaths, filterCheckerRun, IGNORED_PATHS_ENV } from './ignored-diagnostics.js'
import { generateTypes, runCheckerCaptured } from './typecheck.js'

process.env.NODE_ENV ||= 'production'
const cwd = process.cwd()

const nuxt = await loadNuxt({ cwd, overrides: { _prepare: true } })
await generateTypes(nuxt, [writeTypes, buildNuxt])

// The root tsconfig.json is a solution file of project references into
// `.nuxt/`, so vue-tsc runs in build mode — the args nuxi picks for it.
// `--pretty false` keeps one diagnostic per header line, which the filter reads.
const vueTsc = createRequire(import.meta.url).resolve('vue-tsc/bin/vue-tsc.js')
const run = runCheckerCaptured(process.execPath, [vueTsc, '-b', '--noEmit', '--pretty', 'false'])
const filtered = filterCheckerRun(run, decodeIgnoredPaths(process.env[IGNORED_PATHS_ENV]))
process.stdout.write(filtered.stdout)
process.stderr.write(run.stderr)
if (filtered.note)
  console.log(filtered.note)
process.exit(filtered.exitCode)
