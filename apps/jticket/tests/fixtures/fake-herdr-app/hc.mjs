#!/usr/bin/env node
// A scripted stand-in for `hc` (herdr-core's CLI), for tests/herdrApp.test.ts:
// `hc connect` answering one JSON-RPC request per line on stdin, for the
// methods @jsuite/herdr's app backend uses. What a claude launch or a prompt
// does comes from the scenario in the shared state (lib.mjs).
import { createInterface } from 'node:readline'
import { load, log, save, screenOf, TRUST_DIALOG } from './lib.mjs'

const [cmd] = process.argv.slice(2)
if (cmd === '--version') { process.stdout.write('hc 0.1.23'); process.exit(0) }
if (cmd !== 'connect') { process.stderr.write(`fake hc: ${cmd}\n`); process.exit(2) }

const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
const fail = (id, kind, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message, data: { kind } } }) + '\n')

/** A terminal as the API gives it: the facts, without the fake's own fields. */
const facts = ({ screen, dialog, input, transcript, typed, ...t }) => t

function handle({ id, method, params = {} }) {
  const s = load()
  log(['hc', method, params])
  const t = params.terminal ? s.terminals[params.terminal] : null
  if (method !== 'terminal.list' && !t) return fail(id, 'not_found', `no terminal "${params.terminal}"`)

  if (method === 'terminal.list') {
    const terminals = Object.values(s.terminals).filter((x) => params.all || x.state === 'live').map(facts)
    return reply(id, { hidden_finished: 0, machines: [], terminals })
  }
  if (method === 'terminal.get') return reply(id, facts(t))
  if (method === 'terminal.read') return reply(id, { complete: true, how: 'screen', text: screenOf(t) })

  if (method === 'terminal.label') {
    for (const [k, v] of Object.entries(params.labels ?? {})) {
      if (v === '') delete t.labels[k]
      else t.labels[k] = v
    }
    save(s)
    return reply(id, facts(t))
  }

  if (method === 'terminal.send') {
    if (t.state !== 'live') return fail(id, 'finished', `${t.address} has finished`)
    if (t.status?.state === 'blocked' && !params.force) return fail(id, 'blocked', `${t.address} is blocked: it is asking a question`)
    t.typed.push(params.text)
    if (!t.status && !t.dialog) {
      // A shell: the line runs. `cd X && claude …` moves, then launches.
      const cd = /^cd (\S+|'[^']*') && /.exec(params.text)
      if (cd) t.foreground.cwd = cd[1].replace(/^'|'$/g, '')
      if (/(^|&& )claude( |$)/.test(params.text)) {
        const how = (s.launch ?? []).shift() ?? 'ok'
        t.foreground.name = 'claude'
        if (how === 'ok') t.status = { app: 'claude-code', state: 'idle' }
        if (how === 'blocked') t.status = { app: 'claude-code', state: 'blocked' }
        if (how === 'trust') t.dialog = TRUST_DIALOG
        if (how === 'never') t.foreground.name = 'zsh'
      }
    } else if (t.status) {
      const how = (s.prompt ?? []).shift() ?? 'ok'
      if (how === 'ok') t.status = { ...t.status, state: 'working' }
      if (how === 'eaten') t.input = params.text
      // 'fast': the whole turn went by before anyone looked.
      if (how === 'fast') t.turn += 1
    }
    save(s)
    return reply(id, { started: null, status: t.status?.state ?? null, turn: t.turn })
  }

  if (method === 'terminal.keys') {
    const keys = (params.keys ?? []).join(' ')
    t.typed.push(`<${keys}>`)
    if (t.dialog) {
      // The trust dialog: only the right moves trust the folder; anything else exits claude.
      if (keys === (s.trustKeys ?? 'down enter')) { t.dialog = null; t.status = { app: 'claude-code', state: 'idle' } }
      else { t.dialog = null; t.foreground.name = 'zsh' }
    } else if (/\benter\b/.test(keys) && t.input && s.enterStarts) {
      t.input = ''
      t.status = { ...t.status, state: 'working' }
    }
    save(s)
    return reply(id, { status: t.status?.state ?? null, turn: t.turn })
  }

  return fail(id, 'invalid_params', `fake hc: no method ${method}`)
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  handle(msg)
})
