#!/usr/bin/env -S pnpm exec tsx
import { spawn } from 'node:child_process'
import process from 'node:process'
import { activeStack, composePrefix } from './lib/docker.js'
import { banner, info } from './lib/ui.js'

const ctx = activeStack()
banner('Database Shell')
info(`Connecting to the \`db\` container in ${ctx.projectName} via psql. Ctrl-D or \\q to exit.\n`)

// A terminal gets psql's prompt. Anything else — `echo 'select 1' | ./stubapp
// db-shell` from a script or an agent's shell — is read as SQL on stdin, since
// docker refuses `-t` when stdin is not a terminal.
const args = [
  ...composePrefix(ctx),
  'exec',
  process.stdin.isTTY ? '-it' : '-i',
  'db',
  'sh',
  '-c',
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
]
const child = spawn('docker', args, { stdio: 'inherit', cwd: ctx.projectDir, env: ctx.env })
child.on('exit', code => process.exit(code ?? 0))
