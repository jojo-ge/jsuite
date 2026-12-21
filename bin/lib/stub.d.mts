// Types for stub.mjs, for the specs in apps/jticket/tests that import it.
export const PLACEHOLDER: 'stubapp'
export const BLOCK_SIZE: number
export const BASE_MIN: number
export const BASE_MAX: number
export const APP_FILE: string

export function nameProblem(name: unknown): string | null
export function baseProblem(base: unknown): string | null
export function nameForms(name: string): Record<'stubapp' | 'STUBAPP' | 'Stubapp', string>
export function renameText(text: string, name: string): string
export function isBinary(buffer: Buffer): boolean
export function stubFiles(stubDir: string): string[]
export function targetProblem(target: string): string | null
export function copyStub(stubDir: string, files: string[], target: string, name: string): string[]
export function writeAppFile(target: string, name: string, portBase: number): void
export function readBase(root: string): number | null
export function envWithSecrets(exampleText: string, secret?: () => string): { text: string, filled: string[] }
export function writeEnv(target: string): string[]
export function gitInit(target: string): void
export function blockBases(): number[]
export function blockPorts(base: number): number[]
export function chooseBase(opts: { taken?: Set<number>, listening: (base: number) => Promise<boolean> | boolean }): Promise<number | null>
export function portListening(port: number, host?: string, timeoutMs?: number): Promise<boolean>
export function blockListening(base: number): Promise<boolean>
export function registeredBases(jticketUrl: string, timeoutMs?: number): Promise<Map<number, string> | null>
