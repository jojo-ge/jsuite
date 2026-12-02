// Pane `track`: adopt the claude session in the pane this popup was opened on.
// jTicket says what the pane is and what it suggests; the human picks Make
// project, Attach to ticket or Ignore, and jTicket does it. Nothing here
// decides anything but which of those three to send.
//
//   GET  /api/herdr/track?socket=&pane=  → { pane: { paneId, workspaceId, cwd, title, status }, sessionId,
//                                            tracked: { project?, ticket? } | null,
//                                            suggestion: { title, repo, mode }, modes: [{ id, label }], projects: [{ key, title }] }
//   POST /api/herdr/track { socket, pane, as: 'project', mode, title, repo, scope: 'workspace' | 'pane' }
//                       | { socket, pane, as: 'ticket', ticket } | { socket, pane, as: 'ignore' }
//                        → { ok, message, project?, ticket? }
import { NOT_WATCHING, client, context, qs, resolveTarget } from '../lib/jticket.mjs'
import { C, fit, header, paint, rule, screen } from '../lib/tui.mjs'

const target = resolveTarget()
const where = context()
const api = target.url ? client(target.url) : null

const MENU = [
  { id: 'project', label: 'Make project', note: 'a new jTicket project from this session (and its workspace)' },
  { id: 'ticket', label: 'Attach to ticket', note: 'record this session against an existing ticket' },
  { id: 'ignore', label: 'Ignore', note: 'stop offering this session' },
  { id: 'cancel', label: 'Cancel', note: '' },
]
const SCOPES = [
  { id: 'workspace', label: 'The whole workspace', note: 'every claude pane in it joins the project' },
  { id: 'pane', label: 'This pane only', note: '' },
]

let info = null
let step = 'loading' // loading | menu | mode | title | scope | ticket | done | error
let sel = 0
let mode = null
let title = ''
let ticket = 'TICK-'
let message = target.url ? '' : NOT_WATCHING
let busy = false

const ui = screen(onKey)
ui.redraw = render

function list(items, w) {
  return items.map((it, i) => {
    const on = i === sel
    const marker = on ? paint('▸', C.brand, { strong: true }) : ' '
    const note = it.note ? `  ${paint(fit(it.note, w - it.label.length - 8), C.faint)}` : ''
    return `  ${marker} ${paint(it.label, on ? C.text : C.dim, { strong: on })}${note}`
  })
}

function input(label, value, w) {
  return [`  ${paint(label, C.dim)}`, `  ${paint('›', C.brand, { strong: true })} ${paint(fit(value, w - 6), C.text, { strong: true })}${paint('▏', C.accent)}`]
}

function render() {
  const w = ui.width
  const lines = [header('track this session', info?.pane?.paneId ?? where.pane ?? '', w), rule(w)]
  if (!api) {
    lines.push('', `  ${paint(NOT_WATCHING, C.dim)}`, '', `  ${paint('q close', C.faint)}`)
    return ui.draw(lines)
  }
  if (info) {
    const p = info.pane ?? {}
    lines.push(`  ${paint(fit(p.title || '(untitled)', w - 4), C.text, { strong: true })}`)
    const facts = [p.cwd, p.status, info.sessionId ? `session ${String(info.sessionId).slice(0, 8)}` : 'no session id yet'].filter(Boolean)
    lines.push(`  ${paint(fit(facts.join(' · '), w - 4), C.faint)}`, '')
  }
  if (step === 'loading') lines.push(`  ${paint('loading…', C.faint)}`)
  else if (step === 'menu') lines.push(...list(MENU, w))
  else if (step === 'mode') lines.push(`  ${paint('What kind of project?', C.dim)}`, ...list(info.modes ?? [], w))
  else if (step === 'title') lines.push(...input('Title — enter to continue, ctrl-u to clear', title, w))
  else if (step === 'scope') lines.push(`  ${paint('Track which panes?', C.dim)}`, ...list(SCOPES, w))
  else if (step === 'ticket') lines.push(...input('Ticket key — enter to attach', ticket, w))
  else if (step === 'tracked') {
    const t = info.tracked ?? {}
    const what = [t.ticket?.key ?? t.ticket, t.project?.key ?? t.project].filter(Boolean).join(' on ')
    lines.push(`  ${paint('Already tracked', C.success, { strong: true })} ${paint(what, C.brand, { strong: true })}`)
  }
  lines.push('', rule(w))
  if (message || ui.flash) lines.push(` ${paint(fit(message || ui.flash, w - 2), step === 'done' ? C.success : C.warning)}`)
  const help = step === 'title' || step === 'ticket' ? 'enter confirm · esc back' : step === 'done' || step === 'tracked' || step === 'error' ? 'any key closes' : 'j/k move · enter choose · esc back · q close'
  lines.push(` ${paint(busy ? 'working…' : help, C.faint)}`)
  ui.draw(lines)
}

async function load() {
  if (!api) return
  try {
    info = await api('GET', `/api/herdr/track${qs({ socket: where.socket, pane: where.pane })}`)
    title = info?.suggestion?.title ?? ''
    const modes = info?.modes ?? []
    mode = modes.find((m) => m.id === info?.suggestion?.mode)?.id ?? modes[0]?.id ?? null
    step = info?.tracked ? 'tracked' : 'menu'
  } catch (err) {
    message = err.message
    step = 'error'
  }
  sel = 0
  render()
}

async function submit(body) {
  busy = true
  render()
  try {
    const res = await api('POST', '/api/herdr/track', { socket: where.socket, pane: where.pane, ...body })
    message = res?.message ?? (res?.ok === false ? 'Not done.' : 'Done.')
    step = res?.ok === false ? 'error' : 'done'
  } catch (err) {
    message = err.message
    step = 'error'
  } finally {
    busy = false
  }
  render()
}

function edit(value, key) {
  if (key === 'backspace') return value.slice(0, -1)
  if (key === 'ctrl-u') return ''
  return key.length === 1 && key >= ' ' ? value + key : value
}

async function onKey(key) {
  ui.flash = ''
  if (busy) return
  if (!api || step === 'done' || step === 'tracked' || step === 'error') return ui.close(0)
  if (step === 'loading') return

  if (step === 'title' || step === 'ticket') {
    if (key === 'esc') step = step === 'title' ? 'mode' : 'menu'
    else if (key === 'enter') {
      if (step === 'title') {
        if (!title.trim()) message = 'A project needs a title.'
        else ((step = 'scope'), (sel = 0))
      } else return submit({ as: 'ticket', ticket: ticket.trim() })
    } else if (step === 'title') title = edit(title, key)
    else ticket = edit(ticket, key).toUpperCase()
    return render()
  }

  const items = step === 'menu' ? MENU : step === 'mode' ? (info.modes ?? []) : SCOPES
  if (key === 'q') return ui.close(0)
  if (key === 'esc') {
    if (step === 'menu') return ui.close(0)
    step = step === 'scope' ? 'title' : 'menu'
    sel = 0
  } else if (key === 'j' || key === 'down') sel = Math.min(sel + 1, items.length - 1)
  else if (key === 'k' || key === 'up') sel = Math.max(0, sel - 1)
  else if (key === 'enter') {
    const pick = items[sel]
    if (step === 'menu') {
      if (pick.id === 'cancel') return ui.close(0)
      if (pick.id === 'ignore') return submit({ as: 'ignore' })
      if (pick.id === 'ticket') step = 'ticket'
      if (pick.id === 'project') {
        step = 'mode'
        sel = Math.max(0, (info.modes ?? []).findIndex((m) => m.id === mode))
        return render()
      }
    } else if (step === 'mode') {
      mode = pick.id
      step = 'title'
    } else if (step === 'scope') {
      return submit({ as: 'project', mode, title: title.trim(), repo: info?.suggestion?.repo, scope: pick.id })
    }
    sel = 0
  }
  render()
}

render()
await load()
