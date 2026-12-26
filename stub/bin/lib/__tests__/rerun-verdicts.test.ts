import { describe, expect, it } from 'vitest'
import { afterFullRun, afterRerun, failedFiles, formatVerdicts, isVerdictLine, judgeRerun, parseVerdicts, relativeToRoot, RERUN_LIMIT, rerunExitReason } from '../rerun-verdicts.js'

const failed = (file: string) => ({ file, failed: true })
const passed = (file: string) => ({ file, failed: false })

describe('relativeToRoot', () => {
  it('strips the container root, with or without its trailing slash', () => {
    expect(relativeToRoot('/app/test/nuxt/a.test.ts', '/app')).toBe('test/nuxt/a.test.ts')
    expect(relativeToRoot('/repo/test/a.test.ts', '/repo/')).toBe('test/a.test.ts')
  })

  it('leaves a path outside the root as it is', () => {
    expect(relativeToRoot('/elsewhere/a.test.ts', '/app')).toBe('/elsewhere/a.test.ts')
    expect(relativeToRoot('/application/a.test.ts', '/app')).toBe('/application/a.test.ts')
  })
})

describe('failedFiles', () => {
  it('names each failed file once, sorted', () => {
    expect(failedFiles([
      failed('test/nuxt/b.test.ts'),
      passed('test/nuxt/ok.test.ts'),
      failed('test/nuxt/a.test.ts'),
      failed('test/nuxt/a.test.ts'),
    ])).toEqual(['test/nuxt/a.test.ts', 'test/nuxt/b.test.ts'])
  })

  it('is empty for results with no failed file', () => {
    expect(failedFiles([passed('test/a.test.ts')])).toEqual([])
    expect(failedFiles([])).toEqual([])
  })

  it('is null when there is no report to read', () => {
    expect(failedFiles(null)).toBeNull()
  })
})

describe('judgeRerun', () => {
  const files = ['test/a.test.ts', 'test/b.test.ts', 'test/c.test.ts']

  it('passes a file alone only when the rerun names it as passed', () => {
    expect(judgeRerun(files, [passed('test/a.test.ts'), failed('test/b.test.ts')])).toEqual([
      { file: 'test/a.test.ts', verdict: 'passed alone' },
      { file: 'test/b.test.ts', verdict: 'failed alone' },
      // Not in the rerun's results: a doubt fails the run.
      { file: 'test/c.test.ts', verdict: 'failed alone' },
    ])
  })

  it('fails every file alone when the rerun wrote no report', () => {
    expect(judgeRerun(files, null).map(v => v.verdict)).toEqual(['failed alone', 'failed alone', 'failed alone'])
  })
})

describe('afterFullRun', () => {
  it('passes a run that exited 0, whatever its results say', () => {
    expect(afterFullRun(0, null)).toEqual({ next: 'pass' })
    expect(afterFullRun(0, [failed('test/a.test.ts')])).toEqual({ next: 'pass' })
  })

  it('keeps the full run\'s code when it wrote no report', () => {
    expect(afterFullRun(2, null)).toEqual({
      next: 'keep',
      code: 2,
      reason: 'The full run exited 2 and wrote no JSON report, so no file can be rerun alone.',
    })
  })

  it('keeps the full run\'s code when no file failed (an unhandled error)', () => {
    expect(afterFullRun(1, [passed('test/a.test.ts')])).toEqual({
      next: 'keep',
      code: 1,
      reason: 'The full run exited 1 with no failed file to rerun (an unhandled error, or a failure outside any file).',
    })
  })

  it('keeps the full run\'s code above RERUN_LIMIT failed files', () => {
    const many = Array.from({ length: RERUN_LIMIT + 1 }, (_, i) => failed(`test/f${i}.test.ts`))
    expect(afterFullRun(1, many)).toEqual({
      next: 'keep',
      code: 1,
      reason: `${RERUN_LIMIT + 1} files failed, more than the ${RERUN_LIMIT} a rerun judges: that is a broken run, not a loaded one.`,
    })
  })

  it('reruns exactly RERUN_LIMIT failed files, sorted', () => {
    const limit = Array.from({ length: RERUN_LIMIT }, (_, i) => failed(`test/f${String(i).padStart(2, '0')}.test.ts`))
    const next = afterFullRun(1, [...limit].reverse())
    expect(next.next).toBe('rerun')
    expect(next.next === 'rerun' && next.files).toEqual(limit.map(r => r.file))
  })

  it('reruns only the failed files of a failed run', () => {
    expect(afterFullRun(1, [failed('test/b.test.ts'), passed('test/ok.test.ts'), failed('test/a.test.ts')]))
      .toEqual({ next: 'rerun', files: ['test/a.test.ts', 'test/b.test.ts'] })
  })
})

describe('afterRerun', () => {
  const flake = (file: string) => ({ file, verdict: 'passed alone' as const })
  const real = (file: string) => ({ file, verdict: 'failed alone' as const })

  it('passes with code 0 when every file passed alone', () => {
    expect(afterRerun([flake('test/a.test.ts'), flake('test/b.test.ts')])).toEqual({
      code: 0,
      level: 'warn',
      message: '2 load flake(s): each failed in the full run and passed alone.',
    })
  })

  it('fails with code 1 when every file failed alone, naming no flakes', () => {
    expect(afterRerun([real('test/a.test.ts')])).toEqual({ code: 1, level: 'fail', message: '1 file(s) failed alone.' })
  })

  it('fails with code 1 when one file failed alone beside flakes, and counts the flakes', () => {
    expect(afterRerun([flake('test/a.test.ts'), real('test/b.test.ts'), flake('test/c.test.ts')])).toEqual({
      code: 1,
      level: 'fail',
      message: '1 file(s) failed alone. 2 more passed alone (load flakes).',
    })
  })

  it('fails with code 1 when there is no verdict at all, since a doubt fails the run', () => {
    expect(afterRerun([])).toEqual({ code: 1, level: 'fail', message: 'The rerun has no verdict to judge.' })
  })
})

describe('formatVerdicts and parseVerdicts', () => {
  const verdicts = [
    { file: 'test/b.test.ts', verdict: 'passed alone' as const },
    { file: 'test/c.test.ts', verdict: 'failed alone' as const },
    { file: 'test/a.test.ts', verdict: 'passed alone' as const },
  ]

  it('prints failures first, then the load flakes, each sorted by file', () => {
    expect(formatVerdicts(verdicts)).toEqual([
      '  failed alone  test/c.test.ts',
      '  passed alone  test/a.test.ts  (load flake)',
      '  passed alone  test/b.test.ts  (load flake)',
    ])
  })

  it('reads its own lines back, and nothing else', () => {
    const lines = ['  * Verdicts', ...formatVerdicts(verdicts), 'the file passed alone in the end', '  × 1 file(s) failed alone.']
    expect(parseVerdicts(lines)).toEqual([
      { file: 'test/c.test.ts', verdict: 'failed alone' },
      { file: 'test/a.test.ts', verdict: 'passed alone' },
      { file: 'test/b.test.ts', verdict: 'passed alone' },
    ])
    expect(lines.filter(isVerdictLine)).toHaveLength(3)
  })
})

describe('rerunExitReason', () => {
  const flake = { file: 'test/a.test.ts', verdict: 'passed alone' as const }
  const real = { file: 'test/b.test.ts', verdict: 'failed alone' as const }

  it('lets the run pass when the rerun exited 0', () => {
    expect(rerunExitReason(0, [flake])).toBeNull()
  })

  it('fails the run when every file passed alone but the rerun exited non-zero', () => {
    expect(rerunExitReason(1, [flake])).toBe('Every failed file passed alone, but the rerun exited 1: an unhandled error, or a failure outside any file, that no verdict names.')
  })

  it('leaves a file that failed alone to its own verdict', () => {
    expect(rerunExitReason(1, [flake, real])).toBeNull()
  })
})
