import { PassThrough } from 'node:stream'
// One turn of the event loop: the pipe drains, and closes if it has ended.
import { setImmediate as eventLoopTurn } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { Prompt } from '../prompt.js'
import { createPrompt } from '../prompt.js'

interface Harness {
  input: PassThrough
  printed: () => string
  prompt: Prompt
}

const harnesses: Harness[] = []

/** `terminal` marks the input as a TTY, the way `process.stdin` is at a keyboard. */
function harness({ terminal = false } = {}): Harness {
  const input = new PassThrough()
  if (terminal)
    Object.assign(input, { isTTY: true })
  const output = new PassThrough()
  const chunks: string[] = []
  output.on('data', chunk => chunks.push(String(chunk)))
  const h = { input, printed: () => chunks.join(''), prompt: createPrompt(input, output) }
  harnesses.push(h)
  return h
}

afterEach(() => {
  for (const h of harnesses.splice(0))
    h.prompt.close()
})

describe('confirm', () => {
  // `printf 'yes\nyes\n' | bin/wt-destroy <slug>` hands both lines and
  // EOF to the script at once. The second line arrives while no question is
  // pending (the script is inside a blocking `docker compose down`), and the
  // force prompt has to find it waiting.
  it('keeps an answer that arrives before its question, EOF included', async () => {
    const { input, prompt } = harness()
    input.end('yes\nyes\n')

    expect(await prompt.confirm('Destroy sandbox?')).toBe(true)
    await eventLoopTurn() // the script does its blocking work; the pipe closes
    expect(await prompt.confirm('Force remove?')).toBe(true)
  })

  it('keeps the early answer when the pipe stays open', async () => {
    const { input, prompt } = harness()
    input.write('yes\nyes\n')

    expect(await prompt.confirm('Destroy sandbox?')).toBe(true)
    await eventLoopTurn()
    expect(await prompt.confirm('Force remove?')).toBe(true)
  })

  it('hands each question its own answer, in order', async () => {
    const { input, prompt } = harness()
    input.end('yes\nno\nyes\n')

    expect(await prompt.confirm('First?')).toBe(true)
    await eventLoopTurn()
    expect(await prompt.confirm('Second?')).toBe(false)
    expect(await prompt.confirm('Third?')).toBe(true)
  })

  it('prints the question an early answer settles, with that answer', async () => {
    const { input, printed, prompt } = harness()
    input.end('yes\nyes\n')

    await prompt.confirm('Destroy sandbox?')
    await eventLoopTurn()
    await prompt.confirm('Force remove?')

    expect(printed()).toContain('Force remove? [type "yes" to confirm] yes\n')
  })

  it('answers "no" when the input ended with one answer for two questions', async () => {
    const { input, prompt } = harness()
    input.end('yes\n')

    expect(await prompt.confirm('Destroy sandbox?')).toBe(true)
    await eventLoopTurn()
    expect(await prompt.confirm('Force remove?')).toBe(false)
  })

  it('prints the question that the ended input leaves unanswered', async () => {
    const { input, printed, prompt } = harness()
    input.end('yes\n')

    await prompt.confirm('Destroy sandbox?')
    await eventLoopTurn()
    await prompt.confirm('Force remove?')

    expect(printed()).toContain('Force remove? [type "yes" to confirm] \n')
  })

  it('answers "no" when the input ends while the question waits', async () => {
    const { input, prompt } = harness()
    const answer = prompt.confirm('Destroy sandbox?')
    input.end()

    expect(await answer).toBe(false)
  })

  // readline emits a last line with no newline at EOF, as a `line` event and
  // never through its own question callback.
  it('gives a last line with no newline to the question that waits', async () => {
    const { input, prompt } = harness()
    const first = prompt.confirm('Destroy sandbox?')
    input.end('yes')
    expect(await first).toBe(true)

    expect(await prompt.confirm('Force remove?')).toBe(false)
  })

  it('keeps a last line with no newline for the next question', async () => {
    const { input, prompt } = harness()
    input.end('yes\nyes')

    expect(await prompt.confirm('Destroy sandbox?')).toBe(true)
    await eventLoopTurn()
    expect(await prompt.confirm('Force remove?')).toBe(true)
  })

  it('asks many questions on one interface without a listener per question', async () => {
    const { input, prompt } = harness()
    const warnings: Error[] = []
    const onWarning = (warning: Error) => warnings.push(warning)
    process.on('warning', onWarning)

    for (let i = 0; i < 12; i++) {
      const answer = prompt.confirm(`Question ${i}?`)
      input.write('yes\n')
      expect(await answer).toBe(true)
    }
    await eventLoopTurn() // process warnings are emitted on a later tick
    process.off('warning', onWarning)

    expect(warnings.map(warning => warning.name)).not.toContain('MaxListenersExceededWarning')
  })

  // A terminal: a line typed while no question waits is not an answer, since
  // the person has not read the question it would settle.
  it('drops a line a terminal sends before its question', async () => {
    const { input, prompt } = harness({ terminal: true })
    input.write('yes\nyes\n')

    expect(await prompt.confirm('Destroy sandbox?')).toBe(true)
    await eventLoopTurn()
    const force = prompt.confirm('Force remove?')
    input.write('no\n')

    expect(await force).toBe(false)
  })

  describe('close', () => {
    it('drops the answers it kept', async () => {
      const { input, prompt } = harness()
      input.write('yes\nyes\n')
      expect(await prompt.confirm('Destroy sandbox?')).toBe(true)
      await eventLoopTurn()

      prompt.close()
      const next = prompt.confirm('Another sandbox?')
      input.write('no\n')

      expect(await next).toBe(false)
    })

    it('lets a later question ask again', async () => {
      const { input, prompt } = harness()
      const first = prompt.confirm('Destroy sandbox?')
      input.write('no\n')
      expect(await first).toBe(false)

      prompt.close()
      const next = prompt.confirm('Another sandbox?')
      input.write('yes\n')

      expect(await next).toBe(true)
    })

    it('answers "no" to the question that waits', async () => {
      const { prompt } = harness()
      const answer = prompt.confirm('Destroy sandbox?')

      prompt.close()

      expect(await answer).toBe(false)
    })
  })

  it('takes an answer typed after the question', async () => {
    const { input, prompt } = harness()
    const first = prompt.confirm('Destroy sandbox?')
    input.write('yes\n')
    expect(await first).toBe(true)

    const second = prompt.confirm('Force remove?')
    input.write('no\n')
    expect(await second).toBe(false)
  })

  it.each(['no', '', 'y', 'YES', 'yes please'])('reads %j as "no"', async (typed) => {
    const { input, prompt } = harness()
    const answer = prompt.confirm('Destroy sandbox?')
    input.write(`${typed}\n`)

    expect(await answer).toBe(false)
  })

  it('accepts "yes" with surrounding blanks', async () => {
    const { input, prompt } = harness()
    const answer = prompt.confirm('Destroy sandbox?')
    input.write('  yes \n')

    expect(await answer).toBe(true)
  })
})
