import type { SourceTree } from '../import-graph.js'
import type { DiskRead } from '../suite-selection-proof.js'
import type { SelectionRules, SkippableSuite } from '../suite-selection.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { importClosure, readSourceTree } from '../import-graph.js'
import { DISK_READS, diskReadSigns, proofFailures, skippedUnder, suiteRoots } from '../suite-selection-proof.js'
import { BE_SKIP_FOLDERS, decideSuites, FE_SKIP_FOLDERS, forcedBy, SELECTION_RULES, SKIPPABLE_SUITES } from '../suite-selection.js'

/**
 * The selection rules skip a suite only for files the suite cannot
 * reach. The first half proves, on small made-up trees, that `proofFailures`
 * catches each way that claim can break. The second half runs it on the files
 * on disk: a new import or file read that crosses a boundary fails here, with
 * the list to extend or the import to remove.
 *
 * It walks the disk and never asks git, so it runs in a sandbox's container.
 */

const RULES: SelectionRules = {
  vitestConfigFiles: ['layers/ui/nuxt.config.ts'],
  frontendServerFolders: ['server/types'],
  frontendServerFiles: ['server/utils/page-window.ts', 'server/utils/clamp.ts'],
  e2eRunnerScripts: ['bin/lib/e2e-browsers-probe.ts', 'bin/test-e2e.ts'],
  e2eBinFiles: ['bin/lib/e2e.ts'],
}

/** A tree the rules above hold for: every boundary is crossed only where a list says so. */
const SOUND: Record<string, string> = {
  'nuxt.config.ts': 'export default { extends: [\'./layers/ui\'] }',
  'vitest.config.ts': 'import { defineConfig } from \'vitest/config\'',
  'playwright.config.ts': 'import { defineConfig } from \'@playwright/test\'',
  'drizzle.config.ts': 'export default {}',
  'layers/ui/nuxt.config.ts': 'export default {}',
  'layers/ui/app/components/Core/Button/UICoreButton.vue': '<script setup lang="ts">\nimport { cn } from \'../../../utils/cn\'\n</script>',
  'layers/ui/app/utils/cn.ts': 'export const cn = () => \'\'',
  'app/composables/notes/types.ts': 'import type { NoteResponse } from \'~~/server/types/notes/note\'\nimport { pageWindow } from \'~~/server/utils/page-window\'',
  'app/pages/index.vue': '<script setup lang="ts">\nimport { mode } from \'#shared/mode\'\n</script>',
  'shared/mode.ts': 'export const mode = 1',
  'server/types/notes/note.ts': 'export interface NoteResponse {}',
  'server/utils/page-window.ts': 'import { clamp } from \'./clamp\'',
  'server/utils/clamp.ts': 'export const clamp = 1',
  'server/utils/word-count.ts': 'export const wordCount = 1',
  'server/services/note.service.ts': 'import { pageWindow } from \'../utils/page-window\'\nimport { mode } from \'#shared/mode\'',
  'test/server/services/note.service.test.ts': 'import { noteService } from \'../../../server/services/note.service\'',
  'test/nuxt/notes-harness.ts': 'import Index from \'~/pages/index.vue\'',
  'test/playwright/smoke.spec.ts': 'import { test } from \'@playwright/test\'',
  'bin/test-e2e.ts': 'import { e2e } from \'./lib/e2e.js\'',
  'bin/lib/e2e.ts': 'export const e2e = 1',
  'bin/lib/e2e-browsers-probe.ts': 'export {}',
  'bin/lib/ui.ts': 'export const ui = 1',
  'bin/check.ts': 'import { ui } from \'./lib/ui.js\'',
  'docs/setup.md': '',
}

interface Variant {
  files?: Record<string, string | null>
  rules?: Partial<SelectionRules>
  diskReads?: DiskRead[]
}

/** The failures for the sound tree with some files added, replaced or (with `null`) removed. */
function failuresWith({ files = {}, rules = {}, diskReads = [] }: Variant): string[] {
  const tree = new Map(Object.entries(SOUND))
  for (const [file, source] of Object.entries(files)) {
    if (source === null)
      tree.delete(file)
    else
      tree.set(file, source)
  }
  return proofFailures(tree, { rules: { ...RULES, ...rules }, diskReads })
}

const READS_MIGRATIONS = 'import { readFileSync } from \'node:fs\'\nreadFileSync(\'server/database/migrations/meta/_journal.json\')'

describe('proofFailures on made-up trees', () => {
  it('passes a tree that crosses each boundary only where a list says so', () => {
    expect(failuresWith({})).toEqual([])
  })

  describe('be: what the backend reaches must not be skippable for be', () => {
    it('fails a server file that imports from app/', () => {
      expect(failuresWith({
        files: {
          'server/services/note.service.ts': 'import { format } from \'~/utils/format\'',
          'app/utils/format.ts': 'export const format = 1',
        },
      })).toEqual([
        'be reaches app/utils/format.ts, and its rule skips be when only that file changes. Reached by: server/services/note.service.ts → app/utils/format.ts',
      ])
    })

    it('fails a backend spec that imports a frontend test helper', () => {
      expect(failuresWith({
        files: { 'test/server/services/note.service.test.ts': 'import { harness } from \'../../nuxt/notes-harness\'' },
      }).filter(f => f.startsWith('be reaches test/nuxt/notes-harness.ts'))).toHaveLength(1)
    })

    it('fails a server file no import names, since Nitro auto-imports it', () => {
      expect(failuresWith({
        files: {
          'server/utils/orphan.ts': 'import { cn } from \'#layers/ui/app/utils/cn\'',
        },
      })).toEqual([
        'be reaches layers/ui/app/utils/cn.ts, and its rule skips be when only that file changes. Reached by: server/utils/orphan.ts → layers/ui/app/utils/cn.ts',
      ])
    })

    it('fails a layer config the list does not name, and what that config imports', () => {
      expect(failuresWith({
        files: {
          'layers/admin/nuxt.config.ts': 'import { icons } from \'./icon-bundle\'',
          'layers/admin/icon-bundle.ts': 'export const icons = []',
        },
      })).toEqual([
        'be reaches layers/admin/nuxt.config.ts, and its rule skips be when only that file changes. Reached by: layers/admin/nuxt.config.ts',
        'be reaches layers/admin/icon-bundle.ts, and its rule skips be when only that file changes. Reached by: layers/admin/nuxt.config.ts → layers/admin/icon-bundle.ts',
      ])
    })

    it('fails a listed config file that is gone', () => {
      expect(failuresWith({ rules: { vitestConfigFiles: ['layers/ui/nuxt.config.ts', 'layers/ui/icon-bundle.ts'] } })).toEqual([
        'vitestConfigFiles names layers/ui/icon-bundle.ts, which be no longer reaches. Remove the entry.',
      ])
    })
  })

  describe('fe: every server file the frontend reaches is on the list', () => {
    it('fails a frontend file that imports an unlisted server util', () => {
      expect(failuresWith({
        files: { 'app/utils/word-label.ts': 'import { wordCount } from \'~~/server/utils/word-count\'' },
      })).toEqual([
        'fe reaches server/utils/word-count.ts, and its rule skips fe when only that file changes. Reached by: app/utils/word-label.ts → server/utils/word-count.ts',
      ])
    })

    it('fails a listed util that imports an unlisted server file', () => {
      expect(failuresWith({
        files: { 'server/utils/clamp.ts': 'import { wordCount } from \'./word-count\'' },
      })).toEqual([
        'fe reaches server/utils/word-count.ts, and its rule skips fe when only that file changes. Reached by: app/composables/notes/types.ts → server/utils/page-window.ts → server/utils/clamp.ts → server/utils/word-count.ts',
      ])
    })

    it('fails a wire type that imports an unlisted server file', () => {
      expect(failuresWith({
        files: { 'server/types/notes/note.ts': 'import type { WordCount } from \'../../utils/word-count\'' },
      }).filter(f => f.startsWith('fe reaches server/utils/word-count.ts'))).toHaveLength(1)
    })

    it('fails a dynamic import of a server file', () => {
      expect(failuresWith({
        files: { 'app/utils/lazy.ts': 'export const load = () => import(\'~~/server/utils/word-count\')' },
      }).filter(f => f.startsWith('fe reaches server/utils/word-count.ts'))).toHaveLength(1)
    })

    it('fails an import in a .vue script block', () => {
      expect(failuresWith({
        files: { 'app/pages/index.vue': '<script setup lang="ts">\nimport { wordCount } from \'#server/utils/word-count\'\n</script>' },
      }).filter(f => f.startsWith('fe reaches server/utils/word-count.ts'))).toHaveLength(1)
    })

    it('fails a shared file that imports server code, though nothing imports the shared file', () => {
      expect(failuresWith({
        files: { 'shared/utils/orphan.ts': 'import { wordCount } from \'../../server/utils/word-count\'' },
      }).filter(f => f.startsWith('fe reaches server/utils/word-count.ts'))).toHaveLength(1)
    })

    it('fails the Nuxt config when it imports an unlisted server util', () => {
      expect(failuresWith({
        files: { 'nuxt.config.ts': 'import { wordCount } from \'./server/utils/word-count\'' },
      })).toEqual([
        'fe reaches server/utils/word-count.ts, and its rule skips fe when only that file changes. Reached by: nuxt.config.ts → server/utils/word-count.ts',
      ])
    })

    it('fails a frontend spec that imports a backend factory', () => {
      expect(failuresWith({
        files: {
          'test/nuxt/notes-harness.ts': 'import { noteFactory } from \'../server/factories/note.factory\'',
          'test/server/factories/note.factory.ts': 'export const noteFactory = 1',
        },
      })).toEqual([
        'fe reaches test/server/factories/note.factory.ts, and its rule skips fe when only that file changes. Reached by: test/nuxt/notes-harness.ts → test/server/factories/note.factory.ts',
      ])
    })

    it('fails a listed file and a listed folder the frontend no longer reaches', () => {
      expect(failuresWith({
        files: { 'app/composables/notes/types.ts': 'export {}' },
      })).toEqual([
        'frontendServerFiles names server/utils/page-window.ts, which fe no longer reaches. Remove the entry.',
        'frontendServerFiles names server/utils/clamp.ts, which fe no longer reaches. Remove the entry.',
        'frontendServerFolders names server/types/, which fe no longer reaches. Remove the entry.',
      ])
    })
  })

  describe('e2e: the rule\'s bin files are exactly the ones the run imports', () => {
    it('fails a file the runner imports that the list does not name', () => {
      expect(failuresWith({
        files: { 'bin/lib/e2e.ts': 'import { ui } from \'./ui.js\'' },
      })).toEqual([
        'e2e reaches bin/lib/ui.ts, and its rule skips e2e when only that file changes. Reached by: bin/test-e2e.ts → bin/lib/e2e.ts → bin/lib/ui.ts',
      ])
    })

    it('fails a listed file the runner no longer imports', () => {
      expect(failuresWith({
        files: { 'bin/test-e2e.ts': 'export {}' },
      })).toEqual([
        'e2eBinFiles names bin/lib/e2e.ts, which e2e no longer reaches. Remove the entry.',
      ])
    })

    it('fails a script the runner names in a string and e2e does not reach', () => {
      // A spawn is no import: `spawnSync('pnpm', ['exec', 'tsx', path.join(runDir, 'bin', 'lib', 'ui.ts')])`.
      expect(failuresWith({
        files: { 'bin/test-e2e.ts': 'import { e2e } from \'./lib/e2e.js\'\nspawnSync(\'tsx\', [join(runDir, \'bin\', \'lib\', \'ui.ts\')])' },
      })).toEqual([
        'bin/test-e2e.ts names bin/lib/ui.ts, a script e2e does not reach. If the runner runs it, add it to e2eRunnerScripts.',
      ])
    })

    it('passes a script the runner names once e2eRunnerScripts holds it: the walk starts there', () => {
      // One list to edit: the walk's roots come from it.
      const files = { 'bin/test-e2e.ts': 'import { e2e } from \'./lib/e2e.js\'\nspawnSync(\'tsx\', [join(runDir, \'bin\', \'lib\', \'ui.ts\')])' }
      expect(failuresWith({ files, rules: { e2eRunnerScripts: [...RULES.e2eRunnerScripts, 'bin/lib/ui.ts'] } })).toEqual([])
      // The probe is such a script.
      expect(failuresWith({
        files: { 'bin/test-e2e.ts': 'import { e2e } from \'./lib/e2e.js\'\nspawnSync(\'tsx\', [join(runDir, \'bin\', \'lib\', \'e2e-browsers-probe.ts\')])' },
      })).toEqual([])
    })

    it('starts the walk at the scripts the rules name, not at a list of its own', () => {
      const tree = new Map(Object.entries(SOUND))
      const roots = suiteRoots('e2e', tree, { ...RULES, e2eRunnerScripts: ['bin/check.ts'] })
      expect(roots).toContain('bin/check.ts')
      expect(roots).not.toContain('bin/test-e2e.ts')
      expect(roots).not.toContain('bin/lib/e2e-browsers-probe.ts')
      // A script the run starts is a root of no other suite.
      expect(suiteRoots('be', tree, RULES).filter(root => root.startsWith('bin/'))).toEqual([])
      expect(suiteRoots('fe', tree, RULES).filter(root => root.startsWith('bin/'))).toEqual([])
    })

    it('fails a script the run starts that is gone', () => {
      expect(failuresWith({ files: { 'bin/lib/e2e-browsers-probe.ts': null } })).toEqual([
        'e2eRunnerScripts names bin/lib/e2e-browsers-probe.ts, which is gone. Name the script that took its place.',
      ])
    })

    it('fails the probe script when it imports an unlisted file', () => {
      expect(failuresWith({
        files: { 'bin/lib/e2e-browsers-probe.ts': 'import { ui } from \'./ui.js\'' },
      })).toEqual([
        'e2e reaches bin/lib/ui.ts, and its rule skips e2e when only that file changes. Reached by: bin/lib/e2e-browsers-probe.ts → bin/lib/ui.ts',
      ])
    })

    it('fails a Playwright file that imports from bin/', () => {
      expect(failuresWith({
        files: { 'test/playwright/smoke.spec.ts': 'import { ui } from \'../../bin/lib/ui\'' },
      }).filter(f => f.startsWith('e2e reaches bin/lib/ui.ts'))).toHaveLength(1)
    })

    it('fails app code that imports a doc', () => {
      expect(failuresWith({
        files: { 'app/pages/index.vue': '<script setup lang="ts">\nimport guide from \'~~/docs/setup.md?raw\'\n</script>' },
      }).filter(f => f.startsWith('e2e reaches docs/setup.md'))).toHaveLength(1)
    })
  })

  describe('a list no rule reads', () => {
    it('fails, since no carve-out proves its entries', () => {
      // A list added to `SelectionRules` and to no rule of `SUITE_RULES`.
      const rules = { ...RULES, workerFiles: ['server/worker/index.ts'] } as SelectionRules
      expect(proofFailures(new Map(Object.entries(SOUND)), { rules, diskReads: [] })).toEqual([
        'No rule in SUITE_RULES reads workerFiles, so its entries force no suite and nothing proves them. Name the list in a carve-out of its suite\'s rule.',
      ])
    })
  })

  describe('a root file that is gone', () => {
    it('fails for each suite that starts from it', () => {
      expect(failuresWith({ files: { 'drizzle.config.ts': null, 'playwright.config.ts': null } })).toEqual([
        'SUITE_ROOTS names drizzle.config.ts for be, which is gone. Name the file that took its place.',
        'SUITE_ROOTS names drizzle.config.ts for e2e, which is gone. Name the file that took its place.',
        'SUITE_ROOTS names playwright.config.ts for e2e, which is gone. Name the file that took its place.',
      ])
    })
  })

  describe('an import the walk cannot follow', () => {
    it('fails a relative or aliased import that names no file', () => {
      expect(failuresWith({
        files: { 'app/utils/broken.ts': 'import { gone } from \'~/utils/gone\'' },
      })).toEqual([
        'app/utils/broken.ts imports "~/utils/gone", which names no file. The walk cannot follow it, so nothing proves what app/utils/broken.ts reaches.',
      ])
    })
  })

  describe('reads from disk', () => {
    const spec = 'test/server/migrations/journal.test.ts'

    it('fails a spec that reads from disk and has no register entry', () => {
      expect(failuresWith({ files: { [spec]: READS_MIGRATIONS } })).toEqual([
        `${spec} reads from disk (calls readFileSync) and has no entry in DISK_READS. Name the repo paths it reads.`,
      ])
    })

    it('passes once the entry names roots outside the suite\'s skip paths', () => {
      expect(failuresWith({
        files: { [spec]: READS_MIGRATIONS },
        diskReads: [{ file: spec, roots: ['server/database/migrations'], why: 'The journal.' }],
      })).toEqual([])
    })

    it.each([
      ['a glob', 'import { glob } from \'tinyglobby\'', 'imports tinyglobby'],
      ['a child process', 'import { execSync } from \'node:child_process\'', 'imports node:child_process'],
      ['a promise read', 'import { readFile } from \'node:fs/promises\'\nawait readFile(\'x\')', 'calls readFile'],
      ['a plain fs name', 'import fs from \'node:fs/promises\'\nawait fs.stat(\'x\')', 'calls stat'],
      ['a read through a passed-in fs', 'export const read = (io: Io) => io.readdirSync(\'server\')', 'calls readdirSync'],
      ['a Vite glob', 'const pages = import.meta.glob(\'~/pages/*.vue\')', 'uses import.meta.glob'],
      ['a Nuxt load', 'const { loadNuxt } = await import(\'nuxt\')', 'uses a Nuxt load'],
      ['an import of a computed path', 'const load = (file: string) => import(file)', 'imports a computed path, import(file)'],
      ['a path built from the file\'s own place', 'page.addInitScript({ path: fileURLToPath(new URL(\'../probe.js\', import.meta.url)) })', 'builds a path from import.meta.url'],
      ['a path built from the working folder', 'const folder = join(process.cwd(), \'server/database/migrations\')', 'builds a path from process.cwd()'],
      ['a module resolved by hand', 'const here = createRequire(file)', 'builds a path from createRequire'],
    ])('counts %s as a read', (_name, source, sign) => {
      expect(diskReadSigns('test/server/x.test.ts', source)).toEqual([sign])
      expect(failuresWith({ files: { 'test/server/x.test.ts': source } })).toEqual([
        `test/server/x.test.ts reads from disk (${sign}) and has no entry in DISK_READS. Name the repo paths it reads.`,
      ])
    })

    it('does not count a file that only writes', () => {
      const source = 'import fs from \'node:fs\'\nfs.mkdtempSync(\'x\')\nfs.writeFileSync(\'x/y\', \'\')\nfs.rmSync(\'x\')'
      expect(diskReadSigns('test/server/x.test.ts', source)).toEqual([])
      expect(failuresWith({ files: { 'test/server/x.test.ts': source } })).toEqual([])
    })

    it('fails a backend spec whose root is inside a be skip folder', () => {
      expect(failuresWith({
        files: { [spec]: READS_MIGRATIONS },
        diskReads: [{ file: spec, roots: ['layers/ui/app/utils/cn.ts'], why: 'The helper source.' }],
      })).toEqual([
        `${spec} reads layers/ui/app/utils/cn.ts, and the be rule skips be when only layers/ui/app/utils/cn.ts changes.`,
      ])
    })

    it('fails a backend spec whose root folder holds a be skip folder', () => {
      expect(failuresWith({
        files: { [spec]: READS_MIGRATIONS },
        diskReads: [{ file: spec, roots: ['test'], why: 'Every test file.' }],
      })).toEqual([
        `${spec} reads test, and the be rule skips be when only test/nuxt/notes-harness.ts changes.`,
      ])
    })

    it('fails a root that is the whole repo', () => {
      expect(failuresWith({
        files: { [spec]: READS_MIGRATIONS },
        diskReads: [{ file: spec, roots: ['.'], why: 'Every file.' }],
      })).toEqual([
        `${spec} reads ., and the be rule skips be when only the whole repo changes.`,
      ])
    })

    it('passes a backend spec that reads a file the vitest config loads', () => {
      expect(failuresWith({
        files: { [spec]: READS_MIGRATIONS },
        diskReads: [{ file: spec, roots: ['layers/ui/nuxt.config.ts', 'nuxt.config.ts'], why: 'The Nuxt configs.' }],
      })).toEqual([])
    })

    it('fails a frontend helper that reads an unlisted server folder, and passes one that reads the wire types', () => {
      const helper = 'test/nuxt/routes.ts'
      const files = { [helper]: 'import { readdirSync } from \'node:fs\'\nreaddirSync(\'server\')' }
      expect(failuresWith({ files, diskReads: [{ file: helper, roots: ['server/utils'], why: 'The utils.' }] })).toEqual([
        `${helper} reads server/utils, and the fe rule skips fe when only server/utils/word-count.ts changes.`,
      ])
      expect(failuresWith({ files, diskReads: [{ file: helper, roots: ['server/types', 'server/utils/page-window.ts'], why: 'The wire types.' }] })).toEqual([])
    })

    it('fails a Playwright spec that reads a doc, a folder of docs, or a folder that holds a doc', () => {
      const e2eSpec = 'test/playwright/docs.spec.ts'
      const files = { [e2eSpec]: 'import { readFileSync } from \'node:fs\'', 'test/playwright/assets/notes.md': '' }
      const fail = (root: string) => failuresWith({ files, diskReads: [{ file: e2eSpec, roots: [root], why: 'A fixture.' }] })
      expect(fail('README.md')).toEqual([`${e2eSpec} reads README.md, and the e2e rule skips e2e when only README.md changes.`])
      expect(fail('docs')).toEqual([`${e2eSpec} reads docs, and the e2e rule skips e2e when only docs/setup.md changes.`])
      expect(fail('docs/adr/')).toEqual([`${e2eSpec} reads docs/adr/, and the e2e rule skips e2e when only docs/adr changes.`])
      expect(fail('test/playwright/assets')).toEqual([`${e2eSpec} reads test/playwright/assets, and the e2e rule skips e2e when only test/playwright/assets/notes.md changes.`])
      expect(fail('bin/lib')).toEqual([`${e2eSpec} reads bin/lib, and the e2e rule skips e2e when only bin/lib/ui.ts changes.`])
      expect(fail('server/database')).toEqual([])
    })

    it('judges an entry for every suite that reaches its file', () => {
      // `shared/` feeds all three suites, so one root can break more than one rule.
      const shared = 'shared/reader.ts'
      expect(failuresWith({
        files: { [shared]: 'import { readFileSync } from \'node:fs\'' },
        diskReads: [{ file: shared, roots: ['app/pages', 'server/utils/word-count.ts'], why: 'Sources.' }],
      })).toEqual([
        `${shared} reads app/pages, and the be rule skips be when only app/pages/index.vue changes.`,
        `${shared} reads server/utils/word-count.ts, and the fe rule skips fe when only server/utils/word-count.ts changes.`,
      ])
    })

    it('asks no entry of the E2E runner\'s own files', () => {
      expect(failuresWith({
        files: { 'bin/lib/e2e.ts': 'import fs from \'node:fs\'\nexport const e2e = fs.readdirSync(\'.\')' },
      })).toEqual([])
    })

    it('holds an entry of an E2E runner file to the same checks', () => {
      const files = { 'bin/lib/e2e.ts': 'import fs from \'node:fs\'\nexport const e2e = fs.readFileSync(\'.cache/report.json\')' }
      expect(failuresWith({ files, diskReads: [{ file: 'bin/lib/e2e.ts', roots: ['.cache'], why: 'The report.' }] })).toEqual([])
      expect(failuresWith({ files, diskReads: [{ file: 'bin/lib/e2e.ts', roots: ['bin/lib'], why: 'Its neighbours.' }] })).toEqual([
        'bin/lib/e2e.ts reads bin/lib, and the e2e rule skips e2e when only bin/lib/ui.ts changes.',
      ])
    })

    it('asks no entry of a file no skippable suite reaches', () => {
      expect(failuresWith({
        files: { 'bin/check.ts': 'import fs from \'node:fs\'\nfs.readdirSync(\'.\')', 'test/unit/x.test.ts': 'import fs from \'node:fs\'\nfs.readdirSync(\'.\')' },
      })).toEqual([])
    })

    it('fails a stale entry: its file is gone, reads no more, or is reached by no suite', () => {
      expect(failuresWith({ diskReads: [{ file: 'test/server/gone.test.ts', roots: [], why: 'Was a reader.' }] })).toEqual([
        'DISK_READS names test/server/gone.test.ts, which is gone. Remove the entry.',
      ])
      expect(failuresWith({ diskReads: [{ file: 'test/server/services/note.service.test.ts', roots: [], why: 'Was a reader.' }] })).toEqual([
        'DISK_READS names test/server/services/note.service.test.ts, which no longer reads from disk. Remove the entry.',
      ])
      expect(failuresWith({
        files: { 'bin/check.ts': 'import fs from \'node:fs\'\nfs.readdirSync(\'.\')' },
        diskReads: [{ file: 'bin/check.ts', roots: [], why: 'A script.' }],
      })).toEqual([
        'DISK_READS names bin/check.ts, which no skippable suite reaches. Remove the entry.',
      ])
    })

    it('fails an entry named twice, and one with a blank reason', () => {
      expect(failuresWith({
        files: { [spec]: READS_MIGRATIONS },
        diskReads: [
          { file: spec, roots: [], why: 'Once.' },
          { file: spec, roots: [], why: ' ' },
        ],
      })).toEqual([
        `DISK_READS names ${spec} twice.`,
        `DISK_READS names ${spec} with no reason.`,
      ])
    })
  })
})

describe('skippedUnder', () => {
  const tree = new Map(Object.entries(SOUND))

  it('judges a root the tree holds as a file alone, and any other root as a folder', () => {
    expect(skippedUnder('be', 'layers/ui/nuxt.config.ts', tree, RULES)).toBeNull()
    expect(skippedUnder('be', 'layers/ui', tree, RULES)).toBe('layers/ui/app/components/Core/Button/UICoreButton.vue')
    expect(skippedUnder('be', 'server', tree, RULES)).toBeNull()
    expect(skippedUnder('fe', 'server/types', tree, RULES)).toBeNull()
    expect(skippedUnder('fe', 'server/services', tree, RULES)).toBe('server/services/note.service.ts')
    expect(skippedUnder('fe', 'server/utils/page-window.ts', tree, RULES)).toBeNull()
    expect(skippedUnder('e2e', 'migrations', tree, RULES)).toBeNull()
    // Outside the tree, so a file or a folder: it is judged both ways.
    expect(skippedUnder('e2e', 'docs/adr', tree, RULES)).toBe('docs/adr')
    expect(skippedUnder('e2e', 'bin/lib/__tests__', tree, RULES)).toBe('bin/lib/__tests__')
    expect(skippedUnder('be', 'layers/admin', tree, RULES)).toBe('layers/admin')
    expect(skippedUnder('e2e', './', tree, RULES)).toBe('the whole repo')
  })
})

/**
 * The real tree costs seconds: one read from disk, a walk of each
 * suite, and the proof, which walks each suite again. Alone that is about
 * 5 s, and 9 s beside two more unit runs on two cores. Inside a case, under
 * vitest's 5 s default, the walk timed out in a full unit run. So the work
 * runs once, in a hook with its own limit, and each case reads the result.
 * The limit leaves room for a host ten times busier than that. A hook that
 * returns later still fails.
 */
const REAL_TREE_TIMEOUT_MS = 120_000

describe('the selection rules on the real tree', () => {
  const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
  let tree: SourceTree
  let reached: (suite: SkippableSuite) => ReadonlyMap<string, string | null>
  let failures: string[]

  beforeAll(() => {
    tree = readSourceTree(repoRoot)
    const walks = new Map(SKIPPABLE_SUITES.map(suite => [suite, importClosure(tree, suiteRoots(suite, tree)).reached]))
    reached = suite => walks.get(suite)!
    failures = proofFailures(tree)
  }, REAL_TREE_TIMEOUT_MS)

  it('reads the tree from disk: the anchors of each side are there', () => {
    for (const file of ['server/services/note.service.ts', 'app/pages/index.vue', 'layers/ui/nuxt.config.ts', 'test/server/services/note.service.test.ts', 'test/playwright/fixtures.ts'])
      expect(tree.has(file), file).toBe(true)
  })

  it('walks each suite far enough to mean something', () => {
    // The vitest config loads the Nuxt config, which imports the app's names for its allowed hosts.
    expect(reached('be').has('bin/lib/app.ts')).toBe(true)
    expect(reached('fe').has('bin/lib/app.ts')).toBe(true)
    // The wire types name the schemas of their bodies.
    expect(reached('fe').has('server/schemas/notes/fields.ts')).toBe(true)
    expect(reached('e2e').has('bin/lib/docker.ts')).toBe(true)
    expect(reached('e2e').has('test/server/factories/note.factory.ts')).toBe(true)
  })

  it('skips no suite that the changed files can reach', () => {
    // A failure names its own fix: an import to remove, a list in
    // `suite-selection.ts` to extend, or a `DISK_READS` entry to add.
    expect(failures).toEqual([])
  })

  it('never skips be and fe for one path, so each change runs a suite that loads the Nuxt config', () => {
    // The walk cannot follow that load, and `unit` loads no Nuxt: see the header of `suite-selection.ts`.
    const paths = [...tree.keys(), ...[...BE_SKIP_FOLDERS, ...FE_SKIP_FOLDERS].map(folder => `${folder}/any-file`)]
    expect(paths.filter(file => forcedBy('be', file) === null && forcedBy('fe', file) === null)).toEqual([])
  })

  it('names disk-read roots that exist', () => {
    const missing = DISK_READS.flatMap(entry => entry.roots
      .filter(root => !fs.existsSync(path.join(repoRoot, root)))
      .map(root => `${entry.file}: ${root}`))
    expect(missing).toEqual([])
  })

  it('keeps each list sorted and free of repeats', () => {
    for (const [name, list] of [...Object.entries(SELECTION_RULES), ['DISK_READS', DISK_READS.map(entry => entry.file)] as const])
      expect(list, name).toEqual([...new Set(list)].sort())
  })

  it('skips what the operator accepted, on real paths', () => {
    const skipped = (changed: string[]) => decideSuites(changed).filter(d => !d.run).map(d => d.suite)
    expect(skipped(['server/services/note.service.ts', 'test/server/services/note.service.test.ts'])).toEqual(['fe'])
    expect(skipped(['layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue'])).toEqual(['be'])
    expect(skipped(['docs/setup.md'])).toEqual(['e2e'])
    expect(skipped(['bin/check.ts'])).toEqual(['e2e'])
  })
})
