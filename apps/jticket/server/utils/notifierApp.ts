// The notifier app: notifier/main.swift built into
// .data/jticket/notifier/jTicket.app, wearing a jTicket mark as its icon — so
// a system notification says "jTicket" beside the logo, and a click on it goes
// somewhere (notify.ts runs the binary). Built here, on the first use and
// again whenever the source or the mark changes, with what macOS ships:
// swiftc (the Xcode command line tools), sips, iconutil, codesign.
//
// Two things macOS insists on, both learned the hard way: the app must be
// signed (ad hoc will do), and it must sit somewhere stable — one run from a
// temp directory is refused notifications outright. `.data` is stable.
//
// Without swiftc, or off macOS, there is no app and notify.ts falls back to
// osascript (Script Editor's name and icon, no click).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { appDataFile, suiteRoot } from '@jsuite/data'
import { findLogo, logoAppIcon } from '../../app/utils/logos'

const run = promisify(execFile)

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
/** A failed build is not tried again for this long — a missing compiler won't appear between two notifications. */
const RETRY_MS = 10 * 60_000

export interface NotifierApp {
  /** The executable inside the bundle — run once per notification. */
  bin: string
  app: string
}

export interface NotifierAppState {
  ready: boolean
  building: boolean
  /** Why there is no app, when a build failed. */
  error: string
}

const sourceDir = () => join(suiteRoot(), 'apps', 'jticket', 'notifier')
const outDir = () => dirname(appDataFile('jticket', 'notifier', 'build.json'))

let current: { hash: string; app: NotifierApp } | null = null
let building: { hash: string; done: Promise<NotifierApp | null> } | null = null
let failed: { hash: string; at: number; error: string } | null = null

export function notifierAppState(): NotifierAppState {
  return { ready: !!current, building: !!building, error: failed?.error ?? '' }
}

/** The app wearing the mark `logoId` — built first when it isn't there, or is stale. Null when it can't be built. */
export async function notifierApp(logoId = ''): Promise<NotifierApp | null> {
  if (process.platform !== 'darwin') return null
  let hash: string
  let icon: string
  try {
    icon = logoAppIcon(findLogo(logoId))
    const src = sourceDir()
    hash = createHash('sha1').update(readFileSync(join(src, 'main.swift'))).update(readFileSync(join(src, 'Info.plist'))).update(icon).digest('hex')
  } catch (err) {
    failed = { hash: '', at: Date.now(), error: `the notifier's source is missing: ${(err as Error).message}` }
    return null
  }
  if (current?.hash === hash && existsSync(current.app.bin)) return current.app
  if (building?.hash === hash) return building.done
  if (failed?.hash === hash && Date.now() - failed.at < RETRY_MS) return null

  const dir = outDir()
  const app: NotifierApp = { app: join(dir, 'jTicket.app'), bin: join(dir, 'jTicket.app', 'Contents', 'MacOS', 'jticket-notifier') }
  const stamp = join(dir, 'build.json')
  try {
    if (JSON.parse(readFileSync(stamp, 'utf8')).hash === hash && existsSync(app.bin)) {
      current = { hash, app }
      return app
    }
  } catch { /* never built, or the stamp is unreadable: build */ }

  const done = build(dir, app, icon)
    .then(() => {
      writeFileSync(stamp, `${JSON.stringify({ hash, builtAt: new Date().toISOString() })}\n`)
      current = { hash, app }
      failed = null
      console.log('[jticket] notifier app built:', app.app)
      return app
    })
    .catch((err) => {
      const error = String(err?.stderr || err?.message || err).trim().slice(0, 500)
      failed = { hash, at: Date.now(), error }
      console.error('[jticket] notifier app: build failed, notifications fall back to osascript —', error)
      return null
    })
    .finally(() => {
      if (building?.hash === hash) building = null
    })
  building = { hash, done }
  return done
}

async function build(dir: string, app: NotifierApp, icon: string): Promise<void> {
  const tmp = join(dir, 'build-tmp')
  rmSync(tmp, { recursive: true, force: true })
  const bundle = join(tmp, 'jTicket.app')
  const macos = join(bundle, 'Contents', 'MacOS')
  const resources = join(bundle, 'Contents', 'Resources')
  const iconset = join(tmp, 'jticket.iconset')
  for (const d of [macos, resources, iconset]) mkdirSync(d, { recursive: true })

  const src = sourceDir()
  const bin = join(macos, 'jticket-notifier')
  await run('swiftc', ['-O', '-o', bin, join(src, 'main.swift')], { timeout: 5 * 60_000 })

  // The icon: the mark rasterised once (by the binary itself), then every size macOS asks an .icns for.
  const svg = join(tmp, 'icon.svg')
  const png = join(tmp, 'icon.png')
  writeFileSync(svg, icon)
  await run(bin, ['--render-icon', svg, png, '1024'], { timeout: 30_000 })
  for (const size of [16, 32, 128, 256, 512]) {
    await run('sips', ['-z', String(size), String(size), png, '--out', join(iconset, `icon_${size}x${size}.png`)], { timeout: 30_000 })
    await run('sips', ['-z', String(size * 2), String(size * 2), png, '--out', join(iconset, `icon_${size}x${size}@2x.png`)], { timeout: 30_000 })
  }
  await run('iconutil', ['-c', 'icns', iconset, '-o', join(resources, 'jticket.icns')], { timeout: 30_000 })

  writeFileSync(join(bundle, 'Contents', 'Info.plist'), readFileSync(join(src, 'Info.plist')))
  await run('codesign', ['--force', '--sign', '-', bundle], { timeout: 60_000 })

  rmSync(app.app, { recursive: true, force: true })
  renameSync(bundle, app.app)
  rmSync(tmp, { recursive: true, force: true })
  // Tell LaunchServices where the bundle is: the notification daemon looks the app up by its identifier.
  await run(LSREGISTER, ['-f', app.app], { timeout: 30_000 }).catch(() => {})
}
