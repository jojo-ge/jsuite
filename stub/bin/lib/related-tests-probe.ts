// Prints the spec files related to the files named as arguments, by vitest
// project, as one `RELATED_TESTS=<json>` line on stdout: `{"server":["test/…"]}`.
//
// `bin/verification-sweep --light` runs this in the `app` container, from the
// checkout the suites run in, so the answer is the one vitest itself would give
// there: its config, its projects and its transform, auto-imports included.
// Nothing runs: the specs are globbed and their imports walked.
//
// `forceRerunTriggers` is emptied. With vitest's default, a changed
// `package.json` or vitest config makes every spec related, and a light sweep
// never runs a whole suite: the full gate is the check for those.
import path from 'node:path'
import process from 'node:process'
import { createVitest } from 'vitest/node'
import { RELATED_PREFIX } from './related-tests.js'

const root = process.cwd()
const related = process.argv.slice(2).map(file => path.resolve(root, file))
// vitest's own lines go to stderr, so stdout carries the answer alone.
const vitest = await createVitest('test', { watch: false, run: true, related, forceRerunTriggers: [] }, {}, { stdout: process.stderr })
try {
  const byProject: Record<string, string[]> = {}
  for (const spec of await vitest.getRelevantTestSpecifications())
    (byProject[spec.project.name] ??= []).push(path.relative(root, spec.moduleId))
  process.stdout.write(`${RELATED_PREFIX}${JSON.stringify(byProject)}\n`)
}
finally {
  await vitest.close()
}
