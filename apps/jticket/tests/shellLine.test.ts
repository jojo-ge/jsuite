// Reading a shell line: what a segment opens and closes, what it writes, what
// it runs — and that the module can be loaded without the transcript reader.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commandFamilies, filesWritten, lineWrites, peelSegment, shellSegments } from '../server/utils/shellLine'
import { classifyVerification, focusCommand } from '../server/utils/verification'

const UTILS = resolve(__dirname, '../server/utils')

/** The files a module loads at runtime, itself included: its relative imports and re-exports, type-only ones left out. */
function loadedBy(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen
  seen.add(file)
  for (const [, clause, from] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)([^'"]*?from\s+)?['"](\.[^'"]+)['"]/gm)) {
    const names = /\{([^}]*)\}/.exec(clause ?? '')?.[1]?.split(',').map((n) => n.trim()).filter(Boolean)
    if (names?.length && names.every((n) => n.startsWith('type '))) continue
    const path = [`${from}.ts`, `${from}/index.ts`, from!].map((p) => join(dirname(file), p)).find((p) => existsSync(p) && p.endsWith('.ts'))
    if (path) loadedBy(path, seen)
  }
  return seen
}

describe('the module', () => {
  it('imports nothing', () => {
    expect(readFileSync(join(UTILS, 'shellLine.ts'), 'utf8')).not.toMatch(/^import\b|\bimport\(|\brequire\(/m)
  })

  it('leaves the transcript reader out of what the store loads', () => {
    const transcripts = join(UTILS, 'transcripts.ts')
    // The walk does see it where it is loaded.
    expect(loadedBy(join(UTILS, 'transcriptPulse.ts'))).toContain(transcripts)
    const store = loadedBy(join(UTILS, 'store.ts'))
    expect(store).toContain(join(UTILS, 'shellLine.ts'))
    expect(store).not.toContain(transcripts)
  })
})

describe('peelSegment', () => {
  it('takes openers, keywords and closers off, and keeps what is the command’s own', () => {
    const peel = (s: string) => {
      const { leads, text, closes } = peelSegment(s)
      return [leads, text, closes]
    }
    expect(peel('(cd /tmp/x')).toEqual([['('], 'cd /tmp/x', []])
    expect(peel('do if ! pnpm test')).toEqual([['do', 'if', '!'], 'pnpm test', []])
    expect(peel('run(){ pnpm test')).toEqual([['run()', '{'], 'pnpm test', []])
    expect(peel('( { pnpm test > a.log')).toEqual([['(', '{'], 'pnpm test > a.log', []])
    expect(peel('pnpm test) > out.log 2>&1')).toEqual([[], 'pnpm test', ['> out.log 2>&1']])
    expect(peel('} 2>/dev/null )')).toEqual([[], '', ['2>/dev/null', '']])
    expect(peel('for f in a b')).toEqual([[], 'for f in a b', []])
    // A substitution's own closer, a quoted one and a brace that is an argument stay; a `$(` cut open counts as open.
    expect(peel('LOG=$(mktemp)')).toEqual([[], 'LOG=$(mktemp)', []])
    expect(peel('echo "a)"')).toEqual([[], 'echo "a)"', []])
    expect(peel('find . -exec rm {} +')).toEqual([[], 'find . -exec rm {} +', []])
    expect(peel('f=$(ls a')).toEqual([['('], 'f=$(ls a', []])
  })
})

describe('filesWritten and lineWrites', () => {
  it('lists what one segment writes, as typed, and how', () => {
    const writes = (s: string) => filesWritten(s).map((w) => [w.path, w.by, w.groupsClosed])
    expect(writes('pnpm test > "$S/a.log" 2> err.log')).toEqual([['$S/a.log', 'output', 0], ['err.log', 'stream', 0]])
    expect(writes('do ./tnt check>>a.log 2>&1')).toEqual([['a.log', 'output', 0]])
    expect(writes('tee -a b.log) > c.log')).toEqual([['b.log', 'output', 0], ['c.log', 'output', 1]])
    expect(writes('out=$(pnpm test > d.log)')).toEqual([['d.log', 'output', 0]])
    expect(writes('cp a.ts src/b.ts > /dev/null')).toEqual([['/dev/null', 'output', 0], ['src/b.ts', 'file', 0]])
    expect(writes(`echo ">x" 'a > b' <in.txt`)).toEqual([])
  })

  it('follows a line’s own cd and variables, each to the end of its group', () => {
    const paths = (c: string) => lineWrites(c).map((w) => w.path)
    expect(paths('cd /w; (cd a && x > 1; { cd b; x; } > 2; x > 3); x > 4')).toEqual(['/w/a/1', '/w/a/2', '/w/a/b/3', '/w/4'])
    expect(paths('S=/s; if t; then S=/t; x > $S/1; else x > $S/2; fi; x > $S/3')).toEqual(['/t/1', '/s/2', '/s/3'])
    expect(paths('for i in 1; do cd /w; x > $i.log; done > all.log')).toEqual(['$i.log', 'all.log'])
    expect(paths('{ if t; then cd /w; fi; x > 1; }')).toEqual(['1'])
    expect(paths("cd /w; sh -c 'cd ../v; x > 1'; x > 2")).toEqual(['/v/1', '/w/2'])
  })
})

describe('what a line runs', () => {
  it('reads a function’s body whether or not a space follows its name', () => {
    expect(commandFamilies('run(){ npx vitest run a; }')).toEqual(['vitest'])
    expect(commandFamilies('run() { npx vitest run a; }')).toEqual(['vitest'])
  })

  it('reads the string of a `sh -c` past the shell’s own options', () => {
    for (const c of ["bash -c 'npx vitest run'", "bash -lc 'npx vitest run'", "bash -o pipefail -c 'npx vitest run'", "docker compose exec -T app bash -euo pipefail -c 'npx vitest run'"]) expect(commandFamilies(c), c).toEqual(['vitest'])
    expect(commandFamilies('bash bin/check.sh -c x')).toEqual(['bin/check'])
  })

  it('names the command, not the substitution or group around it', () => {
    expect(focusCommand('(cd /w && pnpm typecheck) > a.log 2>&1')).toBe('pnpm typecheck')
    expect(focusCommand('out=$(FOO=1 pnpm typecheck 2>&1); echo "exit $?"')).not.toContain(')')
  })

  it('takes a group’s exit from the echo inside it when the group is redirected', () => {
    const command = '(pnpm typecheck; echo "types $?") 2>&1 | tail -5; (pnpm lint; echo "lint $?") > /tmp/l.log 2>&1; cat /tmp/l.log'
    expect(shellSegments(command)).toHaveLength(6)
    const at = '2026-11-08T10:00:00.000Z'
    const runs = classifyVerification({ id: 'x', name: 'Bash', input: { command }, at, resultAt: at, durationMs: 1000, isError: false, resultText: 'types 2\nlint 0', background: false, agentId: '' })
    expect(runs.map((r) => [r.category, r.passed])).toEqual([['typecheck', false], ['lint', true]])
  })
})
