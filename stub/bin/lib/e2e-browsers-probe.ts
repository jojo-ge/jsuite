// Prints the browser facts of every project in the Playwright config found in
// the working directory, as one `E2E_PROJECTS=<json>` line on stdout.
//
// `bin/test-e2e` runs this as a child, from the checkout Playwright will run in,
// so the config resolves `@playwright/test` from the same install the run does
// — and whatever the config writes to `process.env` while loading stays in this
// process.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describeProjects, PROBE_PREFIX } from './e2e-browsers.js'

const configFile = path.resolve(process.argv[2] ?? 'playwright.config.ts')
const mod = await import(pathToFileURL(configFile).href) as { default: Parameters<typeof describeProjects>[0] }
process.stdout.write(`${PROBE_PREFIX}${JSON.stringify(describeProjects(mod.default))}\n`)
