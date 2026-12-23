import { setTimeout as sleep } from 'node:timers/promises'
import { environmentUrl, portsFor } from './app.js'
import { stackContext } from './docker.js'
import { compose, confirmRemoval, Refusal, refuseUnlessOrbStack, run } from './stack-commands.js'
import { labelListArgs, runDocker } from './stack.js'
import { banner, info, step, success } from './ui.js'

/**
 * Starting, stopping and removing the main stack, for `up`, `slot up 0`,
 * `slot down 0` and `nuke`, each given the main checkout; and removing a
 * project's leftovers, which `slot destroy` uses too. They run and refuse the
 * way the other stack commands do (stack-commands.ts): a refusal or a failed
 * step throws a `Refusal`, which the command prints as `<command>: <why>` and
 * exits with. A bad app.json throws docker.ts's own one line.
 */

/** How long `up` waits for the app to answer on its port once compose is done. */
const APP_READY_MS = 180_000

/**
 * The status the app answers `url` with, or null when nothing answers. The dev
 * server answers 503 while it builds, so `up` waits for less than 500.
 */
export async function statusAt(url: string): Promise<number | null> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).status
  }
  catch {
    return null
  }
}

/**
 * `up`: refuses unless Docker is OrbStack, then starts the main stack's four
 * services, waits for the databases' health checks, and waits for the page to
 * answer on its `localhost` port with less than a 500.
 */
export async function upMainStack(root: string): Promise<void> {
  const s = stackContext(root)
  refuseUnlessOrbStack(root)

  const project = s.projectName
  const port = portsFor(s.app.portBase, s.environment).app
  banner(`Start ${project}`)
  step(`Starting compose project ${project}: the app, its database, its test database and Caddy...`)
  compose(s, ['up', '-d', '--wait'])

  const local = `http://localhost:${port}`
  step(`Waiting for the app at ${local}...`)
  const deadline = Date.now() + APP_READY_MS
  for (let answered = await statusAt(local); answered === null || answered >= 500; answered = await statusAt(local)) {
    if (Date.now() > deadline)
      throw new Refusal(`the app did not answer at ${local} within ${APP_READY_MS / 1000}s (${answered === null ? 'nothing listens' : `last answer ${answered}`}). Its log: docker compose -p ${project} logs app`)
    await sleep(1000)
  }
  success(`Ready: ${environmentUrl(s.app.name, s.environment)}`)
  info(`From a shell: ${local}`)
}

/** `slot down 0`: stops the main stack's containers. Their data is kept. */
export function downMainStack(root: string): void {
  const s = stackContext(root)
  step(`Stopping compose project ${s.projectName}...`)
  compose(s, ['stop'])
}

/**
 * Removes the containers, networks and volumes of one compose project that
 * compose could not reach, found by the project's label matched whole, so
 * another project is never touched. Returns the last failed removal's exit
 * code, or 0.
 */
export function removeLeftovers(project: string, cwd: string, env: NodeJS.ProcessEnv): number {
  let failed = 0
  for (const kind of ['container', 'network', 'volume'] as const) {
    const found = runDocker(labelListArgs(kind, project), cwd)
    const ids = found.status === 0 ? found.stdout.trim().split('\n').filter(Boolean) : []
    if (!ids.length)
      continue
    step(`Removing ${ids.length} leftover ${kind}(s) of ${project}`)
    const rm = kind === 'container' ? ['rm', '-f'] : [kind, 'rm']
    failed = run('docker', [...rm, ...ids], { cwd, env, allowFail: true }) || failed
  }
  return failed
}

/**
 * `nuke`: removes the main stack's containers, networks and volumes, the
 * databases' data with them. Only the app's own project goes: compose is
 * called with its name, and anything compose could not reach is found by the
 * project's label, matched whole, so `<app>-slot-1` or another app's project
 * is never touched. The image is kept, so the next `up` starts quickly.
 */
export async function nukeMainStack(root: string, args: string[]): Promise<void> {
  const s = stackContext(root)
  const unknown = args.filter(a => a !== '--yes')
  if (unknown.length)
    throw new Refusal(`takes no arguments but --yes; got ${unknown.join(' ')}.`, 2)
  const project = s.projectName
  await confirmRemoval(args.includes('--yes'), {
    what: `removing ${project}'s containers and volumes`,
    title: `Nuke ${project}`,
    warnings: [`This removes compose project ${project}: its containers, its network and its volumes, the databases' data with them.`],
    question: `Nuke ${project}?`,
  })

  step(`Removing compose project ${project} with its volumes...`)
  let leftovers = 0
  try {
    compose(s, ['down', '-v', '--remove-orphans'])
  }
  finally {
    // Whatever compose could not reach, even when compose itself failed.
    leftovers = removeLeftovers(project, root, s.env)
  }
  if (leftovers !== 0)
    throw new Refusal(`some of ${project}'s leftovers could not be removed; see above.`, leftovers)
  success(`${project} is gone: containers, network and volumes.`)
}
