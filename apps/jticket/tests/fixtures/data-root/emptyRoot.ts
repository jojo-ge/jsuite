import { existsSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, sep } from 'node:path'
import { appDataFile, dataRoot } from '@jsuite/data'
import { expect } from 'vitest'

/** The data root is this worker's folder under the run's temp root, with nothing in it — then leave a file there for the next case to trip on. */
export function expectEmptyRootAndDirtyIt() {
  const root = dataRoot()
  expect(basename(root)).toMatch(/^w\d+$/)
  expect(basename(dirname(root))).toMatch(/^jticket-vitest-\w+$/)
  expect(realpathSync(dirname(root)).startsWith(realpathSync(tmpdir()) + sep)).toBe(true)
  expect(existsSync(root) ? readdirSync(root) : []).toEqual([])
  writeFileSync(appDataFile('jticket', 'left-behind.json'), '{}')
}
