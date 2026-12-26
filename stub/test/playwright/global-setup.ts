import { execSync } from 'node:child_process'

/**
 * Once per run, before the first spec: the schema onto the E2E database.
 * `bin/test-e2e` has emptied it, so a run starts from the schema in
 * `server/database/schema.ts` and nothing older. `playwright.config.ts` names
 * the database in `DATABASE_URL_TEST`.
 */
export default async function globalSetup() {
  const url = process.env.DATABASE_URL_TEST
  if (!url)
    throw new Error('DATABASE_URL_TEST is unset: playwright.config.ts sets it, so this ran outside a Playwright run.')

  // `--force`: there is no TTY to answer a prompt on, and the schema is the run's own.
  execSync('pnpm exec drizzle-kit push --force', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url },
  })
}
