import fs from 'node:fs'
import path from 'node:path'

export const WORKSPACE_FILE = 'pnpm-workspace.yaml'

/**
 * The arguments of a host `pnpm install` in a nested checkout: a slot, below
 * the main checkout.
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
 */
export function hostInstallArgs(dir: string): string[] {
  const args = ['install', '--frozen-lockfile']
  return fs.existsSync(path.join(dir, WORKSPACE_FILE)) ? args : [...args, '--ignore-workspace']
}
