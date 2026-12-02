// Actions `inbox` and `track`: open one of this plugin's popup panes. A popup
// gets no HERDR_PANE_ID, so the pane the action was invoked on is handed over
// as JTICKET_PANE (and its workspace as JTICKET_WORKSPACE).
import { herdrBin, run } from '../lib/jticket.mjs'
import { execFile } from 'node:child_process'

const PANES = ['inbox', 'track']
const entrypoint = process.argv[2]

process.exitCode = await run(async (_api, where) => {
  if (!PANES.includes(entrypoint)) throw new Error(`open-pane: unknown pane '${entrypoint}' (one of ${PANES.join(', ')})`)
  const args = ['plugin', 'pane', 'open', '--plugin', process.env.HERDR_PLUGIN_ID || 'jticket', '--entrypoint', entrypoint]
  if (where.pane) args.push('--env', `JTICKET_PANE=${where.pane}`)
  if (where.workspace) args.push('--env', `JTICKET_WORKSPACE=${where.workspace}`)
  await new Promise((resolve, reject) => {
    execFile(herdrBin(), args, { timeout: 10_000 }, (err, _out, stderr) =>
      err ? reject(new Error(`herdr: ${String(stderr || err.message).trim().slice(0, 300)}`)) : resolve(),
    )
  })
})
