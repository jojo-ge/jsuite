// Pane `inbox`: everything waiting on you, as jTicket's Running page sees it,
// in a herdr popup. Each row carries the actions jTicket allows for it — the
// Running page's own buttons (Continue, Retry step, Launch, Focus…) — and
// nothing else; pressing one is a POST jTicket judges, never a local decision.
//
//   GET  /api/herdr/inbox?socket=        → { rows: [{ id, kind, project, ticket?, title, why, since, actions: [{ id, label }] }] }
//   POST /api/herdr/inbox/act {socket, rowId, action} → { ok, message, close? }
//
// Keys: j/k or ↑/↓ move · Enter the row's first action · 1–9 the nth action ·
// r refresh · q or Esc close.
import { NOT_WATCHING, client, context, qs, resolveTarget } from '../lib/jticket.mjs'
import { C, ago, fit, header, paint, rule, screen } from '../lib/tui.mjs'

const KIND = {
  blocked: { label: 'asking', color: C.warning },
  asking: { label: 'asking', color: C.warning },
  hitl: { label: 'HITL', color: C.warning },
  gate: { label: 'gate', color: C.brand },
  paused: { label: 'paused', color: C.error },
  stalled: { label: 'stalled', color: C.error },
  'standing-still': { label: 'stuck', color: C.error },
  'follow-ups': { label: 'follow-ups', color: C.warning },
}

const target = resolveTarget()
const where = context()
const api = target.url ? client(target.url) : null

let rows = []
let sel = 0
let loading = true
let message = target.url ? '' : NOT_WATCHING

const ui = screen(onKey)
ui.redraw = render

async function load() {
  if (!api) return
  loading = true
  render()
  try {
    const res = await api('GET', `/api/herdr/inbox${qs({ socket: where.socket })}`)
    rows = Array.isArray(res?.rows) ? res.rows : []
    sel = Math.min(sel, Math.max(0, rows.length - 1))
  } catch (err) {
    message = err.message
  } finally {
    loading = false
    render()
  }
}

function badge(kind) {
  const k = KIND[kind] ?? { label: String(kind ?? ''), color: C.dim }
  return paint(fit(k.label, 10).padEnd(10), k.color, { strong: true })
}

function render() {
  const w = ui.width
  const lines = [header('waiting on you', loading ? 'loading…' : `${rows.length} waiting`, w), rule(w)]
  if (!api) {
    lines.push('', `  ${paint(NOT_WATCHING, C.dim)}`, '', `  ${paint('q close', C.faint)}`)
    return ui.draw(lines)
  }
  if (!rows.length && !loading) {
    lines.push('', `  ${paint('Nothing is waiting on you.', C.text)}`, `  ${paint('Runs at a gate, HITL tickets and agents asking a question show up here.', C.faint)}`)
  }
  // Two lines a row (+ one for the selected row's actions); window around the selection.
  const room = Math.max(3, Math.floor((ui.height - 6) / 2))
  const start = Math.max(0, Math.min(sel - Math.floor(room / 2), rows.length - room))
  rows.slice(start, start + room).forEach((row, i) => {
    const at = start + i
    const on = at === sel
    const key = row.ticket?.key ?? row.project?.key ?? ''
    const marker = on ? paint('▸', C.brand, { strong: true }) : ' '
    const title = fit(row.title ?? row.ticket?.title ?? row.project?.title ?? '', w - 28)
    const since = ago(row.since)
    lines.push(`${marker} ${badge(row.kind)} ${paint(key.padEnd(10), C.brand, { strong: true })} ${paint(title, on ? C.text : C.dim, { strong: on })}`)
    const why = [row.why, row.ticket && row.project?.key ? row.project.key : null, since && `${since} ago`].filter(Boolean).join(' · ')
    lines.push(`             ${paint(fit(why, w - 14), C.faint)}`)
    if (on && row.actions?.length) {
      const acts = row.actions.slice(0, 9).map((a, n) => `${paint(`[${n + 1}]`, C.brand, { strong: true })} ${paint(a.label, C.text)}`)
      lines.push(`             ${acts.join('   ')}`)
    }
  })
  lines.push('', rule(w))
  if (message || ui.flash) lines.push(` ${paint(fit(message || ui.flash, w - 2), C.warning)}`)
  lines.push(` ${paint('j/k move · enter first action · 1–9 action · r refresh · q close', C.faint)}`)
  ui.draw(lines)
}

async function act(row, action) {
  if (!row || !action) return
  message = `${action.label}…`
  render()
  try {
    const res = await api('POST', '/api/herdr/inbox/act', { socket: where.socket, rowId: row.id, action: action.id })
    message = res?.message ?? (res?.ok === false ? 'Not done.' : 'Done.')
    if (res?.close) return ui.close(0)
  } catch (err) {
    message = err.message
  }
  await load()
}

async function onKey(key) {
  ui.flash = ''
  if (key === 'q' || key === 'esc') return ui.close(0)
  if (!api) return
  if (key === 'j' || key === 'down') sel = Math.min(sel + 1, Math.max(0, rows.length - 1))
  else if (key === 'k' || key === 'up') sel = Math.max(0, sel - 1)
  else if (key === 'r') {
    message = ''
    return load()
  } else if (key === 'enter') return act(rows[sel], rows[sel]?.actions?.[0])
  else if (/^[1-9]$/.test(key)) return act(rows[sel], rows[sel]?.actions?.[Number(key) - 1])
  render()
}

render()
await load()
