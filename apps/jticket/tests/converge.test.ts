// Merging lanes into their convergence (server/utils/converge.ts) against
// throwaway repos: a clone, a bare origin, and a `gh` on PATH that does to
// that origin what GitHub does — retarget, ready, merge — and logs each call.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const GH = `#!/usr/bin/env node
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const args = process.argv.slice(2)
const state = process.env.FAKE_GH_STATE
const s = JSON.parse(fs.readFileSync(state, 'utf8'))
s.calls.push(args.join(' '))
const save = () => fs.writeFileSync(state, JSON.stringify(s))
const fail = (m) => { save(); console.error(m); process.exit(1) }
const git = (...a) => execFileSync('git', a, { cwd: s.origin, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'gh', GIT_AUTHOR_EMAIL: 'g@h', GIT_COMMITTER_NAME: 'gh', GIT_COMMITTER_EMAIL: 'g@h' } }).trim()
const pr = s.prs.find((p) => String(p.number) === args[2])
if (args[1] === 'list') console.log(JSON.stringify(s.prs.filter((p) => p.head === args[args.indexOf('--head') + 1] && !p.merged).map(({ number, url, baseRefName, body, isDraft }) => ({ number, url, baseRefName, body, isDraft }))))
else if (args[1] === 'edit') pr.baseRefName = args[args.indexOf('--base') + 1]
else if (args[1] === 'ready') pr.isDraft = args.includes('--undo')
else if (args[1] === 'merge') {
  if (s.refuse) fail(s.refuse)
  if (pr.isDraft) fail('Pull Request is still a draft')
  const head = git('rev-parse', 'refs/heads/' + pr.head)
  if (head !== args[args.indexOf('--match-head-commit') + 1]) fail('head moved')
  const base = git('rev-parse', 'refs/heads/' + pr.baseRefName)
  const tree = git('merge-tree', '--write-tree', base, head).split('\\n')[0]
  git('update-ref', 'refs/heads/' + pr.baseRefName, git('commit-tree', tree, '-p', base, '-p', head, '-m', 'Merge pull request #' + pr.number))
  pr.merged = true
}
save()
`

let dir: string
let clone: string
let stateFile: string
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (...args: string[]) => execFileSync('git', args, { cwd: clone, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const state = () => JSON.parse(readFileSync(stateFile, 'utf8')) as { calls: string[]; prs: Array<{ number: number; merged?: boolean; baseRefName: string; isDraft: boolean }>; refuse?: string }
const patch = (over: object) => writeFileSync(stateFile, JSON.stringify({ ...state(), ...over }))
function commit(branch: string, from: string, files: Record<string, string>) {
  git('checkout', '-q', '-B', branch, from)
  for (const [f, text] of Object.entries(files)) writeFileSync(join(clone, f), text)
  git('add', '-A')
  git('commit', '-qm', branch)
  git('push', '-q', '-u', 'origin', branch)
  git('checkout', '-q', 'main')
}
const converge = async (lane: string) => {
  const { convergeLane } = await import('../server/utils/converge')
  return convergeLane({ repo: clone, integrationBranch: 'v' }, { key: `PROJ-${lane}`, integrationBranch: lane })
}
const files = (ref: string) => git('ls-tree', '--name-only', ref).split('\n')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'converge-'))
  clone = join(dir, 'clone')
  const origin = join(dir, 'origin.git')
  const bin = join(dir, 'bin')
  mkdirSync(clone)
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), GH)
  chmodSync(join(bin, 'gh'), 0o755)
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@t')
  git('remote', 'add', 'origin', origin)
  writeFileSync(join(clone, 'shared.txt'), 'contract\n')
  git('add', '-A')
  git('commit', '-qm', 'contract')
  git('push', '-q', '-u', 'origin', 'main')
  git('branch', 'v')
  commit('a', 'main', { 'a.txt': 'a\n' })
  commit('b', 'main', { 'b.txt': 'b\n' })
  stateFile = join(dir, 'gh.json')
  writeFileSync(stateFile, JSON.stringify({ origin, calls: [], prs: ['a', 'b'].map((head, i) => ({ number: i + 1, url: `https://gh/${i + 1}`, head, baseRefName: 'main', body: '', isDraft: true })) }))
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`)
  vi.stubEnv('FAKE_GH_STATE', stateFile)
  for (const [k, v] of Object.entries(env)) if (k.startsWith('GIT_') && v) vi.stubEnv(k, v)
  vi.stubGlobal('createError', createError)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

describe('a lane that merges clean', () => {
  it('goes in by its own pull request, on GitHub, and the local branch follows — lane after lane', async () => {
    expect(await converge('a')).toEqual({ ok: true, pr: 'https://gh/1' })
    expect(await converge('b')).toEqual({ ok: true, pr: 'https://gh/2' })
    expect(files('v')).toEqual(['a.txt', 'b.txt', 'shared.txt'])
    expect(git('rev-parse', 'v')).toBe(git('rev-parse', 'origin/v'))
    expect(state().prs.map((p) => [p.merged, p.baseRefName, p.isDraft])).toEqual([[true, 'v', false], [true, 'v', false]])
  })
  it('is merged once: asked again, it answers that the branch holds it', async () => {
    await converge('a')
    const calls = state().calls.length
    expect(await converge('a')).toEqual({ ok: true, pr: '' })
    expect(state().calls).toHaveLength(calls)
  })
  it('carries on after a merge the local branch never followed', async () => {
    const before = git('rev-parse', 'v')
    await converge('a')
    git('update-ref', 'refs/heads/v', before)
    expect(await converge('a')).toEqual({ ok: true, pr: '' })
    expect(git('rev-parse', 'v')).toBe(git('rev-parse', 'origin/v'))
  })
  it('is merged here and pushed when it has no pull request, or the repo allows no merge commits', async () => {
    patch({ prs: state().prs.filter((p) => p.number !== 1), refuse: 'Merge commits are not allowed on this repository.' })
    expect(await converge('a')).toEqual({ ok: true, pr: '' })
    expect(await converge('b')).toEqual({ ok: true, pr: 'https://gh/2' })
    expect(git('ls-tree', '--name-only', 'origin/v').split('\n')).toEqual(['a.txt', 'b.txt', 'shared.txt'])
  })
})

describe('a lane that cannot go in', () => {
  it('names the files it conflicts in and asks GitHub for nothing; settled on the lane\'s branch, it goes in', async () => {
    commit('a', 'a', { 'shared.txt': 'a was here\n' })
    commit('b', 'b', { 'shared.txt': 'b was here\n' })
    await converge('a')
    const calls = state().calls.length
    const at = git('rev-parse', 'v')
    expect(await converge('b')).toEqual({ ok: false, reason: 'conflict', files: ['shared.txt'] })
    expect([state().calls.length, git('rev-parse', 'v')]).toEqual([calls, at])
    // What the merge session does: the convergence's branch merged into the lane's, and pushed.
    git('checkout', '-q', 'b')
    try { git('merge', '-q', 'origin/v') } catch { /* the conflict */ }
    writeFileSync(join(clone, 'shared.txt'), 'a and b\n')
    git('commit', '-qam', 'settled')
    git('push', '-q', 'origin', 'HEAD:refs/heads/b')
    git('checkout', '-q', 'main')
    expect(await converge('b')).toEqual({ ok: true, pr: 'https://gh/2' })
    expect(git('show', 'v:shared.txt')).toBe('a and b')
  })
  it('merges nothing while its branch is checked out with uncommitted changes', async () => {
    const slot = join(dir, 'slot')
    git('worktree', 'add', '-q', slot, 'v')
    writeFileSync(join(slot, 'mine.txt'), 'x')
    expect(await converge('a')).toMatchObject({ ok: false, reason: 'dirty' })
    expect(state().calls).toEqual([])
    rmSync(join(slot, 'mine.txt'))
    expect(await converge('a')).toMatchObject({ ok: true })
    expect(existsSync(join(slot, 'a.txt'))).toBe(true)
  })
  it('says why when GitHub refuses, so the tick tries again', async () => {
    patch({ refuse: 'Pull request is not mergeable: the merge commit cannot be cleanly created.' })
    expect(await converge('a')).toMatchObject({ ok: false, reason: 'failed', detail: expect.stringContaining('not mergeable') })
  })
})
