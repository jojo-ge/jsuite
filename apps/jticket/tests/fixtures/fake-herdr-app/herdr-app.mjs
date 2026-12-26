#!/usr/bin/env node
// A scripted stand-in for `herdr-app` (the Herdr desktop app's CLI), for
// tests/herdrApp.test.ts: `ls`, and the `do` commands @jsuite/herdr's app
// backend uses. State and call log: lib.mjs.
import { load, log, newTerminal, nextId, save } from './lib.mjs'

const [cmd, name, json] = process.argv.slice(2)
if (cmd === '--version') { process.stdout.write('herdr-app 0.1.21'); process.exit(0) }

const s = load()
log(['app', cmd, name, json ? JSON.parse(json) : undefined].filter((x) => x !== undefined))
if (s.windowClosed) { process.stderr.write('herdr-app: no Herdr window at /fake/herdr-app.sock: No such file or directory (os error 2)\n'); process.exit(2) }

const out = (v) => { process.stdout.write(JSON.stringify(v, null, 2)); process.exit(0) }
const refuse = (error) => { process.stdout.write(JSON.stringify({ error })); process.exit(1) }

if (cmd === 'ls') {
  out({
    spaces: s.spaces.map((sp) => ({
      id: sp.id,
      name: sp.name,
      folder: sp.folder,
      machine: null,
      active: !!sp.active,
      tabs: sp.tabs.map((tab) => ({
        id: tab.id,
        name: tab.name,
        active: !!tab.active,
        settled: false,
        terminals: tab.panes.map((p) => ({ terminal: p.terminal, pane: p.pane, status: s.terminals[p.terminal]?.status?.state ?? null, app: s.terminals[p.terminal]?.status?.app ?? null, name: null, sub_agents: [] })),
      })),
    })),
    recent: [],
  })
}

if (cmd !== 'do') refuse(`fake herdr-app: ${cmd}`)
const a = json ? JSON.parse(json) : {}
const findTab = (id) => {
  for (const sp of s.spaces) for (const tab of sp.tabs) if (tab.id === id) return { sp, tab }
  return null
}
const findPane = (id) => {
  for (const sp of s.spaces) for (const tab of sp.tabs) {
    const i = tab.panes.findIndex((p) => p.pane === id)
    if (i >= 0) return { sp, tab, i }
  }
  return null
}

if (name === 'space.new') {
  const sp = { id: nextId(s, 'sp'), name: a.name ?? '', folder: a.folder ?? '/home', active: a.focus !== false && !s.spaces.length, tabs: [] }
  const tab = { id: nextId(s, 'tb'), name: a.tab ?? '1', active: true, panes: [] }
  sp.tabs.push(tab)
  s.spaces.push(sp)
  const terminal = newTerminal(s, sp, tab, sp.folder)
  tab.panes.push({ pane: nextId(s, 'pa'), terminal })
  save(s)
  out({ space: sp.id, tab: tab.id, terminal })
}

if (name === 'tab.new') {
  const sp = s.spaces.find((x) => x.id === a.space)
  if (!sp) refuse(`no space "${a.space}"`)
  const tab = { id: nextId(s, 'tb'), name: a.name ?? String(sp.tabs.length + 1), active: false, panes: [] }
  sp.tabs.push(tab)
  const terminal = newTerminal(s, sp, tab, a.folder ?? sp.folder)
  tab.panes.push({ pane: nextId(s, 'pa'), terminal })
  save(s)
  out({ space: sp.id, tab: tab.id, terminal })
}

if (name === 'pane.split') {
  const at = findPane(a.pane)
  if (!at) refuse(`no pane "${a.pane}"`)
  // A split starts in its neighbour's folder, and lists right after it.
  const from = s.terminals[at.tab.panes[at.i].terminal]
  const terminal = newTerminal(s, at.sp, at.tab, from.foreground.cwd)
  const pane = nextId(s, 'pa')
  at.tab.panes.splice(at.i + 1, 0, { pane, terminal })
  save(s)
  out({ pane, terminal })
}

if (name === 'pane.close') {
  const at = findPane(a.pane)
  if (!at) refuse(`no pane "${a.pane}"`)
  // A space's last pane: closing it would end the space, which the app won't do unasked.
  if (at.sp.tabs.length === 1 && at.tab.panes.length === 1) refuse('space.close ends its terminals: pass confirmed: true')
  s.terminals[at.tab.panes[at.i].terminal].state = 'finished'
  at.tab.panes.splice(at.i, 1)
  if (!at.tab.panes.length) at.sp.tabs = at.sp.tabs.filter((t) => t !== at.tab)
  save(s)
  out({ ok: true })
}

if (name === 'pane.rename') {
  const at = findPane(a.pane)
  if (!at) refuse(`no pane "${a.pane}"`)
  at.tab.panes[at.i].name = a.name
  save(s)
  out({ ok: true })
}

if (name === 'tab.rename' || name === 'tab.close' || name === 'tab.select') {
  const at = findTab(a.id)
  if (!at) refuse(`no tab "${a.id}"`)
  if (name === 'tab.rename') at.tab.name = a.name
  if (name === 'tab.select') for (const t of at.sp.tabs) t.active = t === at.tab
  if (name === 'tab.close') {
    if (!a.confirmed) refuse('tab.close ends its terminals: pass confirmed: true')
    for (const p of at.tab.panes) s.terminals[p.terminal].state = 'finished'
    at.sp.tabs = at.sp.tabs.filter((t) => t !== at.tab)
    // A space's last tab takes the space with it.
    if (!at.sp.tabs.length) s.spaces = s.spaces.filter((x) => x !== at.sp)
  }
  save(s)
  out({ ok: true })
}

if (name === 'space.close' || name === 'space.select') {
  const sp = s.spaces.find((x) => x.id === a.id)
  if (!sp) refuse(`no space "${a.id}"`)
  if (name === 'space.select') for (const x of s.spaces) x.active = x === sp
  else {
    if (!a.confirmed) refuse('space.close ends its terminals: pass confirmed: true')
    for (const tab of sp.tabs) for (const p of tab.panes) s.terminals[p.terminal].state = 'finished'
    s.spaces = s.spaces.filter((x) => x !== sp)
  }
  save(s)
  out({ ok: true })
}

if (name === 'agent.focus' || name === 'pane.focus') {
  if (!s.terminals[a.terminal]) refuse(`no terminal "${a.terminal}"`)
  out({ ok: true })
}

refuse(`fake herdr-app: no command ${name}`)
