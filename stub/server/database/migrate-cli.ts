import { runMigrations } from './migrate'

import 'dotenv/config'

runMigrations()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Migration failed:', err)
    process.exit(1)
  })
