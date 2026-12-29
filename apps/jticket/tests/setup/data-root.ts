import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    /** This run's own throwaway data root; each worker has a folder below it (per-worker-data-dir.ts). */
    dataRoot: string
  }
}

// One data root per vitest process, made before the first worker starts and
// removed when the run ends — green, red or stopped (TICK-1855). The auto loop
// has several sessions run this suite on the machine at once: with a path they
// shared, one run's wipe deleted the stores under another.
export default function setup(project: TestProject) {
  const root = mkdtempSync(join(tmpdir(), 'jticket-vitest-'))
  project.provide('dataRoot', root)
  // Workers inherit this, so nothing a worker loads before its own setup file
  // can resolve the live .data either.
  process.env.JSUITE_DATA_DIR = root
  const remove = () => rmSync(root, { recursive: true, force: true })
  // A run told to stop never reaches its teardown: remove the root, then let
  // the signal (its one listener spent) end the process as it would have.
  const stop = (signal: NodeJS.Signals) => {
    remove()
    process.kill(process.pid, signal)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return () => {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    remove()
  }
}
