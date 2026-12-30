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
export function repoCommits(target: string): 'none' | 'some' | 'unreadable'
export function targetProblem(target: string): string | null
export function copyStub(stubDir: string, files: string[], target: string, name: string, overrides?: Map<string, Buffer>): string[]
export function writeAppFile(target: string, name: string, portBase: number): void
export function readBase(root: string): number | null
export function envWithSecrets(exampleText: string, secret?: () => string): { text: string, filled: string[] }
export function writeEnv(target: string): string[]
export function gitInit(target: string): boolean
export function blockBases(): number[]
export function blockPorts(base: number): number[]
export function chooseBase(opts: { taken?: Set<number>, listening: (base: number) => Promise<boolean> | boolean }): Promise<number | null>
export function portListening(port: number, host?: string, timeoutMs?: number): Promise<boolean>
export function blockListening(base: number): Promise<boolean>
export function readName(root: string): string | null
export function registeredApps(jticketUrl: string, opts?: { timeoutMs?: number }): Promise<{ bases: Map<number, string>, names: Map<string, string> } | null>

export interface Question { key: string, prompt: string | ((proposed: number) => string), flag: string }
export const QUESTIONS: [Question, Question, Question, Question]
export const WITHOUT_JTICKET: Question
export function jticketDownNotice(jticketUrl: string): string
export function yesNo(answer: string, byDefault?: boolean): boolean | null
export function expandHome(dir: string, home?: string): string
export function lineAsker(input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream): { ask(prompt: string): Promise<string | null>, close(): void }
export function promptText(question: Question, proposed?: number | string): string
export function unanswered(question: Question): string
export class AnswerRefused extends Error {}
export function answer(asker: { ask(prompt: string): Promise<string | null> }, question: Question, given: string | undefined, proposed?: number): Promise<string>
export function answerYesNo(asker: { ask(prompt: string): Promise<string | null> }, question: Question, given: boolean | undefined): Promise<boolean>

export interface StartStep { step: string, cmd: string, args: string[], before?: () => void, env?: NodeJS.ProcessEnv }
export interface WriteStep { step: string, run: () => unknown }
export interface FailedStep { step: string, status: number | null, command: string | null, error?: string }
export interface DockerResult { status: number | null, stdout: string, stderr: string, error?: string }
export const APP_PORT_OFFSET: number
export function startSteps(name: string, opts?: { appOnly?: boolean }): StartStep[]
export function writeSteps(
  opts: { stubDir: string, files: string[], target: string, name: string, base: number, overrides?: Map<string, Buffer> },
  made?: { copied?: string[], secrets?: string[], madeRepo?: boolean },
): WriteStep[]
export function runSteps(
  steps: (StartStep | WriteStep)[],
  cwd: string,
  opts?: {
    done?: string[]
    onDone?: (step: string) => void
    spawn?: (cmd: string, args: string[], opts: { cwd: string, stdio: 'inherit', env?: NodeJS.ProcessEnv }) => { status: number | null, error?: Error }
    log?: (line: string) => void
  },
): FailedStep | null
export function stepFailure(failed: FailedStep, target: string): string
export function appAddresses(name: string, base: number): { local: string, localhost: string }
export function orbstackProblem(run?: (args: string[]) => DockerResult): string | null
export function runDocker(args: string[]): DockerResult

export interface WizardNote { name: string, base: number, nuxtUi: boolean, smoke: string[] | null, appOnly: boolean, from: { sha: string, dirty: boolean }, done: string[] }
export const NOTE_FILE: string
export function newNote(answers: { name: string, base: number, nuxtUi: boolean, smoke?: string[] | null, appOnly?: boolean, from: { sha: string, dirty: boolean } }): WizardNote
export function hasNote(dir: string): boolean
export function excludeNote(target: string): void
export function readNote(target: string): WizardNote | null
export function writeNote(target: string, note: WizardNote): void
export function removeNote(target: string): void
export function samePath(a: string, b: string): boolean
export function noteDisagrees(note: WizardNote, given: { nuxtUi?: boolean, base?: string | number, smoke?: string[] | null, appOnly?: boolean }): string | null

export const SWEEP_SUITES: string[]
export function parseSmoke(value: string): { suites: string[] } | { problem: string }
export function smokeStep(target: string, name: string, suites?: string[] | null): StartStep | null
export function jsuiteCommit(root: string): { sha: string, dirty: boolean }
export function commitMessage(name: string, from: { sha: string, dirty: boolean }, smoke: string[] | null): string
export function firstCommit(target: string, message: string): { sha: string, branch: string }
export function headCommit(target: string): { sha: string, branch: string }
export function commitStep(target: string, message: () => string, made?: { commit?: { sha: string, branch: string } }): WriteStep
export function jticketSetupStep(name: string, jticketUrl: string, env?: NodeJS.ProcessEnv): StartStep
export function jticketStepLeft(name: string, why: string): string

export type NuxtUiLine = { file: string, drop: string } | { file: string, after: string, add: string[] }
export const NUXT_UI_DIR: string
export const NUXT_UI_OPTION: string
export const LOCKFILE: string
export function readNuxtUiOption(dir?: string): { dependencies: Record<string, string>, lines: NuxtUiLine[] }
export function withDependencies(text: string, dependencies: Record<string, string>): string
export function withLines(text: string, file: string, lines: NuxtUiLine[]): string
export function nuxtUiFiles(stubDir: string, name: string, dir?: string): Map<string, Buffer>

export const INSTALLED_LOCKFILE: string
export function installMatchesLockfile(stubDir: string): boolean
