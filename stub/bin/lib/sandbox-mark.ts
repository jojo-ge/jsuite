import fs from 'node:fs'
import path from 'node:path'
import { checkoutEnvironment, parseSlotDirName, WORKTREES_DIR } from './slot.js'
import { isSandboxEnvText } from './wt.js'

/**
 * What makes a directory under a checkout's `.worktrees/` a sandbox:
 * `wt-create` made it. Its mark is the first line of the `.env` `wt-create`
 * writes there (wt.ts, `SANDBOX_ENV_MARK`), which no other tool writes. The
 * path alone does not say so: a worktree put there by hand, or by a tool that
 * does not go through `wt-create`, sits at the same kind of path, and its
 * work is not a sandbox's to lose.
 *
 * Who honours the mark:
 * - the listing (slot-status.ts, `listSandboxDirs`), so `wt-list`,
 *   `slot list`, `wt-nuke` and `slot destroy <n>` take only marked
 *   directories as sandboxes;
 * - the one teardown (sandbox.ts, `destroySandbox`), which leaves a directory
 *   without it alone unless the command named it and passed `--force`;
 * - `slot destroy <n>`, which refuses while the slot holds one (`foreignDirs`),
 *   since removing the slot's checkout would take it too;
 * - `wt-merged --remove`, which removes one as any other worktree, never as a
 *   sandbox.
 *
 * The runners stay with the path (slot.ts, `checkoutEnvironment`): they only
 * aim at a stack, and remove nothing.
 */

/** Whether `wt-create` made the directory `dir`: its `.env` starts with the sandbox mark. */
export function isSandboxDir(dir: string): boolean {
  try {
    return isSandboxEnvText(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
  }
  catch {
    return false
  }
}

/**
 * The directories under `home`'s `.worktrees/` that `wt-create` did not make
 * and no command here owns, by name, sorted: every directory but a dot-name
 * (`.slots/`, the tooling's own), a slot's checkout (in the main checkout
 * only) and a marked sandbox. A worktree made by hand is one; so is a sandbox
 * whose `.env` is gone, or one `wt-create` had not got to writing.
 */
export function foreignDirs(home: string): string[] {
  const root = path.join(path.resolve(home), WORKTREES_DIR)
  if (!fs.existsSync(root))
    return []
  const holdsSlots = checkoutEnvironment(home).environment === 0
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .filter(d => !(holdsSlots && parseSlotDirName(d.name) !== null))
    .filter(d => !isSandboxDir(path.join(root, d.name)))
    .map(d => d.name)
    .sort()
}

/** One line a foreign directory of `home`, for the commands that list or remove sandboxes: what it is, and that it is left. */
export function foreignDirLines(home: string): string[] {
  return foreignDirs(home).map(name => `${path.join(WORKTREES_DIR, name)} is not a sandbox: wt-create did not make it (its .env does not start with a sandbox's line). It is left alone.`)
}
