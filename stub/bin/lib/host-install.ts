import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

export const WORKSPACE_FILE = 'pnpm-workspace.yaml'

/** How a host `pnpm install` runs: its arguments, and whether stdin is kept from it. */
export interface HostInstallCommand {
  args: string[]
  /** stack-commands.ts's `unattended`: no terminal is handed on. */
  unattended: boolean
}

/**
 * A host `pnpm install` in a nested checkout: a slot, below the main checkout.
 *
 * pnpm walks up to the nearest `pnpm-workspace.yaml`. A slot sits below the
 * main checkout, which holds one. In a nested checkout whose branch holds
 * none, a plain install therefore takes the main checkout as its workspace
 * root: it prints `Done`, exits 0 and writes no `node_modules`.
 * `--ignore-workspace` makes pnpm install the directory it is in.
 *
 * The flag goes only to a checkout with no file of its own, because it also
 * drops the settings of the checkout's own file (measured on pnpm 10.34.9:
 * `publicHoistPattern` and `minimumReleaseAge` both read as unset).
 *
 * pnpm asks before it purges `node_modules`, after a store change for
 * example. With a `terminal` it is handed on and pnpm asks there. With none
 * (Fleet runs `slot` with stdin closed) pnpm would abort
 * (ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY) or wait on the question for
 * good, so the purge is confirmed in the arguments and stdin is kept from it.
 *
 * Whether there is a terminal is this function's to find, from its own stdin:
 * a caller asks and passes nothing. `terminal` is for a spec, and for an
 * install that hands none on whatever the shell has.
 */
export function hostInstallCommand(dir: string, { terminal = !!process.stdin.isTTY }: { terminal?: boolean } = {}): HostInstallCommand {
  const args = ['install', '--frozen-lockfile']
  if (!terminal)
    args.push('--config.confirm-modules-purge=false')
  if (!fs.existsSync(path.join(dir, WORKSPACE_FILE)))
    args.push('--ignore-workspace')
  return { args, unattended: !terminal }
}
