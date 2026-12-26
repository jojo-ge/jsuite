const isColorSupported
  = process.env.FORCE_COLOR !== '0'
    && (process.env.FORCE_COLOR === '1' || process.stdout.isTTY)

function wrap(open: string, close: string) {
  return (s: string) => (isColorSupported ? `${open}${s}${close}` : s)
}

export const bold = wrap('\x1B[1m', '\x1B[22m')
export const dim = wrap('\x1B[2m', '\x1B[22m')
export const green = wrap('\x1B[32m', '\x1B[39m')
export const red = wrap('\x1B[31m', '\x1B[39m')
export const yellow = wrap('\x1B[33m', '\x1B[39m')
export const cyan = wrap('\x1B[36m', '\x1B[39m')
export const magenta = wrap('\x1B[35m', '\x1B[39m')
export const gray = wrap('\x1B[90m', '\x1B[39m')

export const symbols = {
  tick: isColorSupported ? '✔' : '√',
  cross: isColorSupported ? '✖' : '×',
  arrow: isColorSupported ? '➜' : '→',
  bullet: isColorSupported ? '●' : '*',
  dash: isColorSupported ? '─' : '-',
}

export function banner(title: string) {
  const line = symbols.dash.repeat(50)
  console.log()
  console.log(cyan(line))
  console.log(cyan(bold(`  ${symbols.arrow} ${title}`)))
  console.log(cyan(line))
  console.log()
}

export function step(msg: string) {
  console.log(`  ${cyan(symbols.bullet)} ${msg}`)
}

export function success(msg: string) {
  console.log(`  ${green(symbols.tick)} ${green(msg)}`)
}

export function warn(msg: string) {
  console.log(`  ${yellow(`⚠ ${msg}`)}`)
}

export function fail(msg: string) {
  console.log(`  ${red(symbols.cross)} ${red(msg)}`)
}

export function info(msg: string) {
  console.log(`  ${gray(msg)}`)
}

const ANSI = /\x1B\[[0-9;]*[A-Z]/gi

/** Pure. `text` without its terminal colour codes. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

/** Pure. A duration as the runners print it: `999ms`, `12.3s`, `12m34s`. */
export function formatElapsed(ms: number): string {
  if (ms < 1000)
    return `${ms}ms`
  if (ms < 60_000)
    return `${(ms / 1000).toFixed(1)}s`
  // Whole seconds first, so 1m59.6s reads 2m00s and never 1m60s.
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
}

/** The time since `startMs`, as `formatElapsed` prints it. */
export function elapsed(startMs: number): string {
  return formatElapsed(Date.now() - startMs)
}
