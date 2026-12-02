// Just enough terminal UI for the two popups: jTicket's palette in truecolor,
// the alternate screen, and keys read one at a time — awaited in order, so a
// key that triggers a jTicket call finishes before the next one is handled.
// Works on a pipe too (tests feed keys on stdin): raw mode only on a TTY, and
// the end of input closes the popup.

// jTicket's look, the same as the herdr/Ghostty theme (theme/): ink — the zinc
// scale — for everything, iris for jTicket's own, and colour otherwise only for
// status: amber is "waiting on you", green finished, red stuck.
export const C = {
  text: [250, 250, 250], // zinc-50
  dim: [161, 161, 170], // zinc-400
  faint: [113, 113, 122], // zinc-500
  rule: [63, 63, 70], // zinc-700
  sel: [39, 39, 42], // zinc-800 — the selected row's ground
  brand: [139, 155, 255], // iris #8b9bff — jTicket's own
  accent: [139, 155, 255], // the input caret — iris too
  success: [74, 222, 128], // #4ade80 finished
  info: [96, 165, 250], // #60a5fa
  warning: [251, 191, 36], // #fbbf24 waiting on you
  error: [248, 113, 113], // #f87171 stuck
}

const ESC = '\x1b['
export const fg = ([r, g, b]) => `${ESC}38;2;${r};${g};${b}m`
export const bg = ([r, g, b]) => `${ESC}48;2;${r};${g};${b}m`
export const bold = `${ESC}1m`
export const reset = `${ESC}0m`
export const clearLine = `${ESC}K`

/** `text` in `color` (and bold), reset after. */
export function paint(text, color, { strong = false, ground = null } = {}) {
  return `${strong ? bold : ''}${color ? fg(color) : ''}${ground ? bg(ground) : ''}${text}${reset}`
}

/** Cut `text` to `width` visible columns with an ellipsis (ASCII-width assumption; titles are short). */
export function fit(text, width) {
  const s = String(text ?? '').replace(/\s+/g, ' ')
  if (width <= 0) return ''
  return s.length <= width ? s : `${s.slice(0, Math.max(0, width - 1))}…`
}

/** "now", "4m", "2h", "3d" since an ISO time or epoch ms. */
export function ago(since, now = Date.now()) {
  const t = typeof since === 'number' ? since : Date.parse(since ?? '')
  if (!Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/** Split a chunk of terminal input into keys: up/down/left/right, enter, esc, backspace, tab, ctrl-c, ctrl-u, or the character. */
export function keysOf(chunk) {
  const keys = []
  const s = String(chunk)
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\x1b') {
      const arrow = s.slice(i, i + 3).match(/^\x1b[[O]([ABCD])$/)
      if (arrow) {
        keys.push({ A: 'up', B: 'down', C: 'right', D: 'left' }[arrow[1]])
        i += 2
      } else keys.push('esc')
    } else if (ch === '\r' || ch === '\n') keys.push('enter')
    else if (ch === '\x7f' || ch === '\b') keys.push('backspace')
    else if (ch === '\t') keys.push('tab')
    else if (ch === '\x03') keys.push('ctrl-c')
    else if (ch === '\x15') keys.push('ctrl-u')
    else keys.push(ch)
  }
  return keys
}

/**
 * Take over the terminal: alternate screen, hidden cursor, raw keys.
 * `onKey(key)` may be async; keys are handled strictly one after another.
 * Returns `{ draw(lines), close(code) }`. The end of input closes with code 0.
 */
export function screen(onKey) {
  const out = process.stdout
  const tty = !!process.stdin.isTTY
  let closed = false
  if (out.isTTY) out.write(`${ESC}?1049h${ESC}?25l`)
  if (tty) process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')

  function close(code = 0) {
    if (closed) return
    closed = true
    if (out.isTTY) out.write(`${ESC}?25h${ESC}?1049l`)
    if (tty) process.stdin.setRawMode(false)
    process.stdin.pause()
    process.exitCode = code
  }

  let queue = Promise.resolve()
  process.stdin.on('data', (chunk) => {
    for (const key of keysOf(chunk)) {
      queue = queue.then(async () => {
        if (closed) return
        if (key === 'ctrl-c') return close(130)
        try {
          await onKey(key)
        } catch (err) {
          // A handler error must not wedge the popup: show it and keep going.
          ui.flash = err?.message ?? String(err)
          ui.redraw?.()
        }
      })
    }
  })
  process.stdin.on('end', () => queue.then(() => close(0)))
  process.on('exit', () => close(process.exitCode ?? 0))

  const ui = {
    flash: '',
    redraw: null,
    get width() {
      return out.columns || 80
    },
    get height() {
      return out.rows || 24
    },
    draw(lines) {
      if (closed) return
      const body = lines.slice(0, this.height).map((l) => l + clearLine).join('\r\n')
      out.write(out.isTTY ? `${ESC}H${body}${ESC}J` : `${body}\n`)
    },
    close,
    get closed() {
      return closed
    },
  }
  out.on?.('resize', () => ui.redraw?.())
  return ui
}

/** The popup's title bar: the brand bar, "jTicket", what this popup is, and a right-hand note. */
export function header(title, note, width) {
  const left = `${paint('▍', C.brand, { strong: true })}${paint('jTicket', C.text, { strong: true })} ${paint(title, C.dim)}`
  const leftLen = 1 + 'jTicket'.length + 1 + title.length
  const right = note ? paint(note, C.faint) : ''
  const pad = Math.max(1, width - leftLen - String(note ?? '').length - 1)
  return `${left}${' '.repeat(pad)}${right}`
}

export function rule(width) {
  return paint('─'.repeat(Math.max(0, width)), C.rule)
}
