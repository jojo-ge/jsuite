// A contract's page on disk: .data/jticket/contracts/<project id>.json, beside
// the store, because a page is long and every agent reads projects.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { appDataFile } from '@jsuite/data'
import type { ContractPageState } from '../../app/utils/contractPage'

const fileOf = (projectId: string) => appDataFile('jticket', 'contracts', `${projectId.replace(/[^\w-]/g, '_')}.json`)

export function readContractPage(projectId: string): ContractPageState | null {
  const file = fileOf(projectId)
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ContractPageState) : null
}

export function writeContractPage(projectId: string, page: ContractPageState): void {
  const file = fileOf(projectId)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(page, null, 2)}\n`, 'utf8')
}

/** A deleted project takes its page with it. */
export const dropContractPage = (projectId: string): void => rmSync(fileOf(projectId), { force: true })
