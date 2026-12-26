import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { GUIDE_FILE, guideCommands, guideProblems, guideSources } from '../worktree-guide.js'

const SCRIPTS = {
  'app': '',
  'bin/slot.ts': [
    'import { x } from \'./lib/slot-ops.js\'',
    'switch (command) {',
    '  case \'destroy-sandbox\':',
    '  takesFlags(\'--yes\')',
    '}',
  ].join('\n'),
  'bin/lib/slot-ops.ts': 'flags.has(\'--force\')',
  'bin/wt-create.ts': 'if (arg === \'--from\') {}',
  'bin/nuke.sh': 'case "$1" in --yes) ;; esac',
}

const SOURCES = '\n## Sources\n\n- `bin/slot.ts`\n'

/** A throwaway app holding `files` and the guide, handed to `run`, then removed. */
function withApp<T>(guide: string | null, files: Record<string, string>, run: (root: string) => T): T {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-guide-'))
  const all = guide === null ? files : { ...files, [GUIDE_FILE]: guide }
  try {
    for (const [file, text] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), text)
    }
    return run(root)
  }
  finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function problems(guide: string | null, files: Record<string, string> = SCRIPTS): string[] {
  return withApp(guide, files, root => guideProblems(root, 'app'))
}

describe('guideProblems', () => {
  it('passes commands that exist, shapes, and a path that exists', () => {
    expect(problems([
      '`./app <command>` runs `bin/<command>.ts`, `bin/{name}.ts` or `./app $CMD`.',
      '```bash',
      './app wt-create <branch> --from <ref>  # a comment --gone',
      'cd "$(./app slot destroy-sandbox <n>)" && ./app slot destroy-sandbox <n> <slug> --yes --force',
      './app wt-create pool-<name> --from=<ref>',
      './app nuke --yes',
      '```',
      'Then `./app wt-create` again, and read `bin/lib/slot-ops.ts`.',
      SOURCES,
    ].join('\n'))).toEqual([])
  })

  it('fails a command with no script, and a command written as a path', () => {
    expect(problems(`Run \`./app wt-gone <branch>\` or \`./app bin/slot.ts\`.\n${SOURCES}`)).toEqual([
      'docs/worktree-guide.md:1: ./app wt-gone has no script bin/wt-gone.ts',
      'docs/worktree-guide.md:1: ./app bin/slot.ts: the runner takes a command name, not a path',
    ])
  })

  it('fails a subcommand the script does not have as a string', () => {
    const files = { ...SCRIPTS, 'bin/slot.ts': `// \`destroy-everything\` is gone\n${SCRIPTS['bin/slot.ts']}` }
    expect(problems(`Run \`./app slot destroy-everything <n>\`.\n${SOURCES}`, files)).toEqual([
      'docs/worktree-guide.md:1: ./app slot has no subcommand destroy-everything in bin/slot.ts',
    ])
  })

  it('fails a flag neither the script nor its lib modules name, also when it is given a value', () => {
    expect(problems(`Run \`./app wt-create <branch> --fro=<ref>\` and \`./app slot destroy-sandbox 0 x --forced\`.\n${SOURCES}`)).toEqual([
      'docs/worktree-guide.md:1: ./app wt-create takes no --fro: bin/wt-create.ts never names it',
      'docs/worktree-guide.md:1: ./app slot takes no --forced: bin/slot.ts never names it',
    ])
  })

  it('fails a bin/ path that does not exist', () => {
    expect(problems(`The work is in \`bin/lib/gone.ts\`, or bin/wt-sync.ts.\n${SOURCES}`)).toEqual([
      'docs/worktree-guide.md:1: bin/lib/gone.ts does not exist',
      'docs/worktree-guide.md:1: bin/wt-sync.ts does not exist',
    ])
  })

  it('fails a missing runner, a missing source, and a guide with no sources', () => {
    const { app: _runner, ...noRunner } = SCRIPTS
    expect(problems('## Sources\n\n- `bin/slot.ts`\n- `docker-compose.wt.yml`\n', noRunner)).toEqual([
      'docs/worktree-guide.md: no runner ./app at the app\'s root',
      'docs/worktree-guide.md: the source docker-compose.wt.yml does not exist',
    ])
    expect(problems('No sources here.')).toEqual([
      'docs/worktree-guide.md: no ## Sources section listing the files the guide rests on',
    ])
  })

  it('fails a guide that is not there', () => {
    expect(problems(null)).toEqual(['docs/worktree-guide.md: the guide is missing'])
  })
})

describe('guideCommands', () => {
  it('reads a subcommand, flags without their values, and a second command on the line', () => {
    expect(guideCommands('`./app slot create <n> --from=x --no-seed && ./app wt-sync`', 'app')).toEqual([
      { command: 'slot', sub: 'create', flags: ['--from', '--no-seed'], line: 1 },
      { command: 'wt-sync', sub: null, flags: [], line: 1 },
    ])
  })
})

describe('guideSources', () => {
  it('reads the bullets up to the next heading of its level or above', () => {
    expect(guideSources([
      '## Sources',
      '',
      '- `bin/a.ts`',
      '* `app.json`, the app\'s name',
      'Not a bullet: `bin/b.ts`',
      '### Still sources',
      '- `bin/c.ts`',
      '## After',
      '- `bin/d.ts`',
    ].join('\n'))).toEqual(['bin/a.ts', 'app.json', 'bin/c.ts'])
  })
})
