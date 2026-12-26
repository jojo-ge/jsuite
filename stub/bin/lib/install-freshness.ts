import type { StackContext } from './docker.js'
import type { DockerRun } from './stack.js'
import process from 'node:process'
import { activeStack, composePrefix, MAIN_ENVIRONMENT } from './docker.js'
import { runDocker } from './stack.js'
import { fail, gray, info, success } from './ui.js'

/**
 * Whether the `app` container's install is the one `pnpm-lock.yaml` describes.
 *
 * pnpm writes the lockfile it installed from to `node_modules/.pnpm/lock.yaml`,
 * and after an install that copy is byte-identical to `pnpm-lock.yaml`. A
 * lockfile move that reaches a checkout without a sync leaves the two apart,
 * and every in-container runner then tests the old install: a false red under
 * a lockfile that named a newer `@vue/test-utils` than the one installed.
 *
 * The runner stops; it does not sync. A sync reinstalls the tree another run
 * in the same container may be using, and in the main checkout the dev server
 * needs a restart after it. So the message names the command, and the
 * operator or agent runs it once.
 */

export const LOCKFILE = 'pnpm-lock.yaml'
export const INSTALLED_LOCKFILE = 'node_modules/.pnpm/lock.yaml'

/**
 * Runs in the container under `node -e`, from `/app`: prints one JSON line with
 * the sha256 of each file, or null for a file that is not there. Hashes, so the
 * two lockfiles do not cross the exec pipe.
 */
export const PROBE_SCRIPT = [
  `const fs=require('node:fs'),c=require('node:crypto');`,
  `const h=f=>{try{return c.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}catch(e){if(e.code==='ENOENT')return null;throw e}};`,
  `process.stdout.write(JSON.stringify({lockfile:h(${JSON.stringify(LOCKFILE)}),installed:h(${JSON.stringify(INSTALLED_LOCKFILE)})}))`,
].join('')

export interface InstallProbe {
  lockfile: string | null
  installed: string | null
}

export type InstallVerdict = 'match' | 'mismatch' | 'no-install' | 'no-lockfile'

/** The probe's output, or null when it is not the one JSON line `PROBE_SCRIPT` prints. */
export function parseProbe(stdout: string): InstallProbe | null {
  try {
    const value: unknown = JSON.parse(stdout.trim())
    if (typeof value !== 'object' || value === null)
      return null
    const { lockfile, installed } = value as Record<string, unknown>
    const hashOrNull = (v: unknown) => typeof v === 'string' || v === null
    return hashOrNull(lockfile) && hashOrNull(installed)
      ? { lockfile: lockfile as string | null, installed: installed as string | null }
      : null
  }
  catch {
    return null
  }
}

export function judgeInstall(probe: InstallProbe): InstallVerdict {
  if (probe.lockfile === null)
    return 'no-lockfile'
  if (probe.installed === null)
    return 'no-install'
  return probe.lockfile === probe.installed ? 'match' : 'mismatch'
}

/**
 * The command that brings this checkout's container install up to its
 * lockfile. In a sandbox, `wt-sync`, run inside it: it reinstalls the `app`
 * container, unattended, and the sandbox has no host install. In a slot, `slot sync <n>`, which installs on the host and
 * rebuilds the slot's `app` container. In the main stack the reinstall runs
 * in its `app` container, then the container restarts so `nuxt dev` loads the
 * new install. The image installs from the store under /root, and in the
 * container pnpm picks /app/.pnpm-store, on the bind mount's filesystem; a
 * store change makes pnpm purge node_modules first, and without a TTY it asks
 * and aborts, so the purge is confirmed in the command.
 */
export function syncCommand(ctx: Pick<StackContext, 'projectName' | 'environment' | 'app' | 'sandbox'>): string {
  if (ctx.sandbox)
    return `\`./${ctx.app.name} wt-sync\`, from inside the sandbox`
  if (ctx.environment !== MAIN_ENVIRONMENT)
    return `\`./${ctx.app.name} slot sync ${ctx.environment}\``
  const compose = `docker compose -p ${ctx.projectName}`
  return `\`${compose} exec app pnpm install --frozen-lockfile --config.confirm-modules-purge=false\`, then \`${compose} restart app\` so \`nuxt dev\` loads the new install`
}

/** Null on a match; otherwise why the runner stops, and what to run. */
export function installVerdictMessage(verdict: InstallVerdict, ctx: Pick<StackContext, 'projectName' | 'environment' | 'app' | 'sandbox'>): string | null {
  switch (verdict) {
    case 'match':
      return null
    case 'no-lockfile':
      return `The app container has no ${LOCKFILE} at /app, so its install cannot be checked. Is the checkout mounted?`
    case 'no-install':
      return `The app container has no ${INSTALLED_LOCKFILE}: nothing is installed there. Run ${syncCommand(ctx)}.`
    case 'mismatch':
      return `The app container's install is not the one ${LOCKFILE} describes (${INSTALLED_LOCKFILE} differs), `
        + `so this run would test the old dependencies. Stopped before the run; nothing was synced. Run ${syncCommand(ctx)}, then run this again.`
  }
}

/** Why a run must not start on this install: the message, and docker's stderr when the probe failed. */
export interface InstallRefusal {
  message: string
  detail: string | null
}

/**
 * Probe the stack's `app` container: null when its install matches the
 * lockfile, otherwise the refusal. An unreadable probe refuses too, because a
 * run that cannot prove its install would test whatever is there.
 */
export function installRefusal(
  ctx: StackContext,
  run: DockerRun = runDocker,
): InstallRefusal | null {
  const result = run([...composePrefix(ctx), 'exec', '-T', 'app', 'node', '-e', PROBE_SCRIPT], ctx.projectDir)
  const probe = result.status === 0 ? parseProbe(result.stdout) : null
  if (!probe) {
    return {
      message: `Could not read the app container's install (docker exited ${result.status ?? 'unknown'}). Is the stack up?`,
      detail: result.stderr.trim() || null,
    }
  }
  const message = installVerdictMessage(judgeInstall(probe), ctx)
  return message ? { message, detail: null } : null
}

/** What a call site may add to the shared refusal. */
export interface InstallAssertOptions {
  /** The stack to probe; the active one when omitted. */
  ctx?: StackContext
  /** One line printed after the refusal, before the exit: the sweep's `No suite ran.` */
  trailer?: string
  /** How the probe reaches docker; a stub in the specs. */
  run?: DockerRun
}

/**
 * Probe the stack's `app` container and exit 2 unless its install matches the
 * lockfile.
 *
 * Every in-container runner (`bin/test-unit` so far) calls it once, before its
 * first container step and, where it takes the host lock, before it queues for
 * that lock. A container install older than `pnpm-lock.yaml` fabricates reds,
 * so the runner stops there and names the sync, rather than wait its turn in
 * the queue only to test the old dependencies. Each call site carries a
 * one-line pointer here; this is the one place the reason lives, and the one
 * place the refusal is printed.
 */
export function assertInstallMatchesLockfile(options: InstallAssertOptions = {}): void {
  const refusal = installRefusal(options.ctx ?? activeStack(), options.run)
  if (refusal) {
    fail(refusal.message)
    if (refusal.detail)
      info(gray(refusal.detail))
    if (options.trailer)
      info(options.trailer)
    process.exit(2)
  }
  success(`The app container's install matches ${LOCKFILE}.`)
}
