#!/usr/bin/env -S pnpm exec tsx
import { activeStack, runInApp } from './lib/docker.js'
import { closePrompt, confirm } from './lib/prompt.js'
import { banner, fail, info, step, success, warn } from './lib/ui.js'

banner('Reset Database')
const ctx = activeStack()
warn(`This will DROP all tables and re-run migrations in stack: ${ctx.projectName}\n`)

const ok = await confirm(`Reset the database in ${ctx.projectName}?`)
closePrompt()
if (!ok) {
  fail('Aborted.')
  process.exit(1)
}

step('Dropping all tables...')
runInApp('pnpm', ['exec', 'tsx', 'server/database/drop-all.ts'])
step('Generating any pending migrations...')
runInApp('pnpm', ['exec', 'tsx', 'bin/db-generate.ts'])
step('Running migrations...')
runInApp('pnpm', ['exec', 'tsx', 'server/database/migrate-cli.ts'])

info('')
success('Database reset complete — empty tables, fresh schema.')
