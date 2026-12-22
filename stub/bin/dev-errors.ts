#!/usr/bin/env -S pnpm exec tsx
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { banner, dim, fail, gray, info, success } from './lib/ui.js'

// The dev server (inside Docker) writes here (server/utils/devErrorSink.ts);
// `.:/app` bind-mounts it back to the checkout, so we read the same file from
// the host.
const LOG_PATH = resolve(fileURLToPath(new URL('..', import.meta.url)), 'tmp/dev-errors.log')
const cmd = process.argv[2]

if (cmd === 'clear') {
  writeFileSync(LOG_PATH, '')
  success(`Cleared ${LOG_PATH}`)
  process.exit(0)
}

if (cmd && cmd !== 'show') {
  fail(`Unknown command: ${cmd}`)
  info('Usage: ./stubapp dev-errors [show|clear]')
  process.exit(1)
}

if (!existsSync(LOG_PATH)) {
  info('No dev error log yet — nothing captured.')
  process.exit(0)
}

const raw = readFileSync(LOG_PATH, 'utf8').trim()
if (!raw) {
  info('Dev error log is empty.')
  process.exit(0)
}

const lines = raw.split('\n')
banner(`Dev Errors (${lines.length})`)

interface LoggedError {
  ts?: string
  source?: string
  kind?: string
  message?: string
  stack?: string
  url?: string
  method?: string
  statusCode?: number
  meta?: unknown
}

for (const line of lines) {
  let e: LoggedError
  try {
    e = JSON.parse(line) as LoggedError
  }
  catch {
    console.log(line)
    continue
  }

  const status = e.statusCode ? ` ${e.statusCode}` : ''
  const where = e.url ? gray(`  (${e.method ? `${e.method} ` : ''}${e.url})`) : ''
  console.log(`${gray(e.ts ?? '')}  [${e.source}/${e.kind}]${status} ${e.message ?? ''}${where}`)
  if (e.stack)
    console.log(dim(e.stack.split('\n').map(l => `    ${l.trim()}`).join('\n')))
}
