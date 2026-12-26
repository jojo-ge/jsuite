// A stand-in for `jsuite stub new` (TICK-1724): a long "install" — a child of
// its own, which writes its pid to <pidFile> and never ends — and then, were
// it ever to get there, its "up", which writes <upFile>. The child shares the
// wizard's output, as the real wizard's steps do (stdio: 'inherit').
//
//   node fake-wizard.mjs <pidFile> <upFile> [1 = the child ignores SIGTERM]
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const [pidFile, upFile, ignoreTerm] = process.argv.slice(2)
const install = [
  `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
  ignoreTerm === '1' ? `process.on('SIGTERM', () => {})` : '',
  'setInterval(() => {}, 1000)',
].join(';')
process.stdout.write('→ install\n')
spawnSync(process.execPath, ['-e', install], { stdio: 'inherit' })
process.stdout.write('→ up\n')
writeFileSync(upFile, 'up ran\n')
