#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-merged <base> [<branch>] [--remove]` lists the worktrees of
 * the app's repo whose branch `<base>` already contains, by a merge commit or
 * a squash, one directory a line. It runs from anywhere in the app: the main
 * checkout, a slot, a sandbox or any other worktree. It never lists the main
 * checkout, a slot, the worktree holding `<base>`'s branch, a detached
 * worktree (a review checkout, a pool between tickets) or a pooled sandbox on
 * a branch. A branch with no commits of its own looks
 * merged, so it is listed only when `<branch>` names it.
 *
 * `--remove` removes each one it lists with its branch: a sandbox with its
 * compose project, volumes and image (`slot destroy-sandbox`'s teardown),
 * any other worktree with `git worktree remove`; its uncommitted leftovers
 * go with it. A merge sweep runs `wt-merged <integration> <head> --remove`
 * right after merging `<head>`, and `wt-merged <integration> --remove` to
 * sweep every leftover (bin/lib/sandbox.ts, `findMergedWorktrees`).
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { findMergedWorktrees, removeMergedWorktrees, repoMainRoot } from './lib/sandbox.js'
import { Refusal } from './lib/stack-commands.js'
import { info, success } from './lib/ui.js'

try {
  const args = process.argv.slice(2)
  const remove = args.includes('--remove')
  const positional = args.filter(a => a !== '--remove')
  if (!positional.length || positional.length > 2 || positional.some(a => a.startsWith('-')))
    throw new Refusal('usage: wt-merged <base> [<branch>] [--remove]', 2)
  const [base, only] = positional as [string, string | undefined]
  const mainRoot = repoMainRoot(fileURLToPath(new URL('..', import.meta.url)))
  const found = findMergedWorktrees(mainRoot, base, only)
  if (!remove) {
    for (const wt of found)
      console.log(wt.dir)
    process.exit(0)
  }
  if (!found.length) {
    info(`No worktree's branch is merged into ${base}: nothing to remove.`)
    process.exit(0)
  }
  const failed = await removeMergedWorktrees(mainRoot, found)
  if (failed.length)
    throw new Refusal(`${failed.length} of ${found.length} could not be removed: ${failed.map(f => f.dir).join(', ')}.`)
  success(`Removed ${found.length} worktree(s) merged into ${base}, with their branches.`)
  process.exit(0)
}
catch (error) {
  console.error(`wt-merged: ${(error as Error).message.split('\n')[0]}`)
  process.exit(error instanceof Refusal ? error.code : 1)
}
