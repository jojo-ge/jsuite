#!/usr/bin/env -S pnpm exec tsx
// `./stubapp lint-fix [path…]`: eslint --fix in the app container on the branch's
// changed files, or on the paths given. No lock, no guard, no typecheck: the
// why is in bin/lib/lint-fix.ts.
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { hostChanges } from './lib/changed-files.js'
import { runInApp } from './lib/docker.js'
import { lintFixReport, lintTargets, parseLintFixArgs } from './lib/lint-fix.js'
import { hostGit, rewrittenFiles, snapshotDirtyFiles } from './lib/lint-rewrites.js'
import { assertInstallMatchesLockfile } from './lib/install-freshness.js'
import { banner, fail, info, success } from './lib/ui.js'

// This checkout, not the main one: run from a worktree, it lints that branch.
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

const argv = process.argv.slice(2)
if (argv.includes('-h') || argv.includes('--help')) {
  console.log([
    'Usage: ./stubapp lint-fix [--since <ref>] [path…]',
    '',
    '  eslint --fix in the app container on the paths given, else on the files the branch changed:',
    '  the diff from the merge base with the default branch (or <ref>) to the working tree, plus untracked files.',
    '  Takes no lock and runs no guard or typecheck. Exits non-zero when errors remain.',
  ].join('\n'))
  process.exit(0)
}

banner('Lint fix')
const args = parseLintFixArgs(argv)
if (!args.ok) {
  fail(args.error)
  process.exit(2)
}
const since = args.since
const targets = lintTargets(args.paths, { cwd: process.cwd(), repoRoot, scan: () => hostChanges(repoRoot, since === undefined ? {} : { since }) })
if (!targets.ok) {
  fail(targets.error)
  process.exit(2)
}
info(targets.note)
if (targets.files.length === 0) {
  success('Nothing to lint.')
  process.exit(0)
}

// A stale container install lints with other plugin versions than bin/check will.
assertInstallMatchesLockfile()

const git = hostGit(repoRoot)
const before = snapshotDirtyFiles(repoRoot, git)
const status = runInApp('pnpm', ['exec', 'tsx', 'bin/lib/eslint-run.ts', '--', ...targets.files], { noexit: true })
const rewritten = rewrittenFiles(before, snapshotDirtyFiles(repoRoot, git))

console.log()
const report = lintFixReport(rewritten, status)
if (status === 0)
  success(report)
else
  fail(report)
process.exit(status)
