import readline from 'node:readline'

export interface Prompt {
  confirm: (question: string) => Promise<boolean>
  close: () => void
}

/**
 * One readline interface over `input` for the lifetime of the script.
 * Recreating per-prompt loses stdin data between calls (Node drains process.stdin
 * when the interface closes), which breaks multi-prompt flows under piped stdin.
 *
 * A pipe (`printf 'yes\nyes\n' | bin/wt-destroy <slug>`) delivers every line and
 * EOF at once, so the second answer arrives while the script is still inside the
 * blocking work between its two questions. Every line therefore comes through
 * one listener: it settles the question that waits, or is kept, in order, for
 * the next one.
 *
 * A terminal keeps nothing. A line typed there while no question waits answers
 * no question: the person has not read the one it would settle.
 */
export function createPrompt(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Prompt {
  let rl: readline.Interface | undefined
  let ended = false
  let waiting: ((answer: string) => void) | undefined
  const early: string[] = []
  const typed = (input as { isTTY?: boolean }).isTTY === true

  function settle(answer: string) {
    const resolve = waiting
    waiting = undefined
    rl?.setPrompt('')
    resolve?.(answer)
  }

  function getInterface(): readline.Interface {
    if (!rl) {
      rl = readline.createInterface({ input, output })
      rl.on('line', (line) => {
        if (waiting)
          settle(line)
        else if (!typed)
          early.push(line)
      })
      // EOF while a question waits is "no", never a hang.
      rl.once('close', () => {
        ended = true
        settle('')
      })
    }
    return rl
  }

  return {
    confirm(question) {
      const iface = getInterface()
      const text = `${question} [type "yes" to confirm] `
      return new Promise((resolve) => {
        const finish = (answer: string) => resolve(answer.trim() === 'yes')

        const kept = early.shift()
        if (kept !== undefined) {
          // The answer came before the question: print both, so the log shows what was decided.
          output.write(`${text}${kept}\n`)
          finish(kept)
          return
        }
        // The input is over and holds no answer. A closed interface cannot ask.
        if (ended) {
          output.write(`${text}\n`)
          finish('')
          return
        }
        waiting = finish
        iface.setPrompt(text)
        iface.prompt()
      })
    },
    // A later `confirm` starts over on a new interface, as it always did.
    close() {
      rl?.close()
      rl = undefined
      ended = false
      early.length = 0
    },
  }
}

const stdio = createPrompt(process.stdin, process.stdout)

export const confirm = stdio.confirm

/** Callers invoke this after the last prompt, or rely on process exit. */
export const closePrompt = stdio.close
