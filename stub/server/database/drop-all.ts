/* eslint-disable no-console */

import pg from 'pg'
import 'dotenv/config'

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}

async function dropAll() {
  const client = new pg.Client({ connectionString: DATABASE_URL })
  await client.connect()

  const { rows } = await client.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  )

  if (rows.length === 0) {
    console.log('No tables to drop.')
  }
  else {
    const names = rows.map(r => `"${r.tablename}"`).join(', ')
    console.log(`Dropping: ${names}`)
    await client.query(`DROP TABLE IF EXISTS ${names} CASCADE`)
    console.log('Done.')
  }

  console.log('Dropping drizzle migration tracker schema...')
  await client.query(`DROP SCHEMA IF EXISTS drizzle CASCADE`)

  await client.end()
}

dropAll()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Drop failed:', err)
    process.exit(1)
  })
