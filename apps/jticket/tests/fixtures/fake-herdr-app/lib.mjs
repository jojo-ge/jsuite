// The state both fakes share (tests/herdrApp.test.ts): a Herdr window —
// spaces > tabs > panes — and herdr-core's terminals, in one JSON file
// ($FAKE_HERDR_APP_STATE). hc.mjs and herdr-app.mjs read it, change it, and
// append every call to $FAKE_HERDR_APP_LOG.
//
//   { seq, windowClosed?, spaces: [{ id, name, folder, active, tabs: [{ id, name, active, panes: [{ pane, terminal }] }] }],
//     terminals: { t1: { address, state, labels, status, turn, cwd, foreground, title, screen, input? } },
//     launch: ['ok' | 'trust' | 'blocked' | 'never', …]   what the next claude launches do (default ok)
//     prompt: ['ok' | 'eaten' | 'lost' | 'fast', …]       what the next prompts do (default ok)
//     trustKeys: 'down enter', enterStarts: bool }
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const statePath = process.env.FAKE_HERDR_APP_STATE

export function load() {
  return JSON.parse(readFileSync(statePath, 'utf8'))
}

export function save(s) {
  writeFileSync(statePath, JSON.stringify(s))
}

export function log(entry) {
  appendFileSync(process.env.FAKE_HERDR_APP_LOG, JSON.stringify(entry) + '\n')
}

export function nextId(s, prefix) {
  s.seq = (s.seq ?? 0) + 1
  return `${prefix}${s.seq}`
}

/** A fresh shell terminal in a tab of a space. */
export function newTerminal(s, space, tab, cwd) {
  const address = nextId(s, 't')
  s.terminals[address] = {
    address,
    state: 'live',
    labels: { 'herdr.space': space.id, 'herdr.tab': tab.id },
    status: null,
    turn: 0,
    cwd,
    foreground: { name: 'zsh', cwd, argv: ['/bin/zsh', '-l'] },
    argv: ['/bin/zsh', '-l'],
    title: '',
    screen: '$ ',
    typed: [],
  }
  return address
}

export const TRUST_DIALOG = ['Do you trust the files in this folder?', '/repo', ' ❯ 1. No, exit', '   2. Yes, I trust this folder', 'Enter to confirm · Esc to cancel'].join('\n')

const RULE = '─'.repeat(40)
/** What a terminal shows: a scripted screen, claude's box around its pending input, or the shell. */
export function screenOf(t) {
  if (t.dialog) return t.dialog
  if (t.status) return `${t.transcript ?? ''}\n${RULE}\n❯ ${t.input ?? ''}\n${RULE}\n  Opus 5.5:high`
  return t.screen ?? '$ '
}
