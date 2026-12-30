// `pnpm typecheck`: vue-tsc over each TypeScript project of jTicket, side by
// side. One project can't hold them all: Nuxt generates the app's and the
// server's apart, since their auto-imports differ, and none for the specs.
// Every project is checked and its errors printed, also after a red one;
// exits 1 when any is red.
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// The workspace root's, so it resolves in any worktree that has its node_modules.
const VUE_TSC = path.join(APP, '../../node_modules/vue-tsc/bin/vue-tsc.js')

/** From apps/jticket. tests/typecheckProjects.test.ts holds them to covering every server file and spec. */
export const PROJECTS = ['.nuxt/tsconfig.json', '.nuxt/tsconfig.server.json', 'tsconfig.specs.json']

function check(project) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [VUE_TSC, '--noEmit', '-p', project], { cwd: APP })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.on('error', (err) => resolve({ project, green: false, output: `${output}${err.message}\n` }))
    child.on('close', (code) => resolve({ project, green: code === 0, output }))
  })
}

// Resolved, or a run through a symlinked path would check nothing and exit 0.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await Promise.all(PROJECTS.map(check))
  for (const { project, green, output } of results) {
    if (output) process.stdout.write(output)
    console.log(`typecheck ${project}: ${green ? 'green' : 'RED'}`)
  }
  process.exitCode = results.every((r) => r.green) ? 0 : 1
}
