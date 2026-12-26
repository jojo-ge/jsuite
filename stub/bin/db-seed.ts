#!/usr/bin/env -S pnpm exec tsx
import { runInApp } from './lib/docker.js'
import { banner, step, success, warn } from './lib/ui.js'

banner('Seed Database')
warn('This will DROP all tables, re-run migrations, and insert dev data.\n')

step('Dropping all tables...')
runInApp('pnpm', ['exec', 'tsx', 'server/database/drop-all.ts'])

step('Generating any pending migrations...')
runInApp('pnpm', ['exec', 'tsx', 'bin/db-generate.ts'])

step('Running migrations...')
runInApp('pnpm', ['exec', 'tsx', 'server/database/migrate-cli.ts'])

step('Inserting seed data...')
runInApp('pnpm', ['exec', 'tsx', 'server/database/seed.ts'])

console.log()
success('Database wiped, schema pushed, and seed data inserted!')
