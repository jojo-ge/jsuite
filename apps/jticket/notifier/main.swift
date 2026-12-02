// jTicket's notifier: a tiny macOS app whose only job is to post a system
// notification under jTicket's own name and icon, and to act on the click.
// osascript's `display notification` can do neither — it posts as Script
// Editor, and a click opens Script Editor.
//
// The server builds this into .data/jticket/notifier/jTicket.app
// (server/utils/notifierApp.ts) and runs the binary once per notification:
//
//   jticket-notifier --title T [--subtitle S] [--body B] [--group G] [--sound]
//                    [--url U [--alt-origin O] | --post U [--post-body JSON]]
//                    [--wait SECONDS]
//   jticket-notifier --open URL [--alt-origin O]
//
// It posts, prints one JSON line ({"ok":true} or {"ok":false,"why":…}) and
// exits. The notification outlives it: a click makes macOS launch the app
// again with no arguments, the delegate below receives the click, and it
// either shows `url` in the browser or POSTs `post` (to jTicket itself — the
// "go to herdr" endpoint — so no browser tab opens), then exits.
//
// `url` goes to the jTicket tab the human already has open, when the default
// browser is one AppleScript can reach (Arc, Safari, the Chromium family):
// that tab is pointed at the URL and brought to the front (showInOpenTab).
// Handing the URL to macOS instead opens a new tab — or, in Arc, a separate
// Little Arc window — every time. `--alt-origin` names a second origin a
// jTicket tab may be on (the bare host port); a tab keeps the origin it has.
// The first such click makes macOS ask whether jTicket may control the
// browser; refused, or with no jTicket tab open, the URL is opened as usual.
//
//   jticket-notifier --render-icon in.svg out.png SIZE
//
// rasterises the logo for the app's own icon (the build's one use of it).
import AppKit
import UserNotifications

func say(_ ok: Bool, _ why: String = "") -> Never {
  let line = ok ? "{\"ok\":true}" : "{\"ok\":false,\"why\":\"\(why.replacingOccurrences(of: "\"", with: "'"))\"}"
  print(line)
  exit(ok ? 0 : 2)
}

/** `--name value` pairs; `--sound` alone is a flag. A value is taken as it comes, so a title may start with dashes. */
func parse(_ argv: [String]) -> [String: String] {
  var out: [String: String] = [:]
  var i = 0
  while i < argv.count {
    let name = argv[i].hasPrefix("--") ? String(argv[i].dropFirst(2)) : ""
    if name == "sound" {
      out[name] = "1"
    } else if !name.isEmpty && i + 1 < argv.count {
      out[name] = argv[i + 1]
      i += 1
    }
    i += 1
  }
  return out
}

let argv = Array(CommandLine.arguments.dropFirst())

if argv.first == "--render-icon" {
  guard argv.count == 4, let size = Int(argv[3]), let image = NSImage(contentsOfFile: argv[1]) else { say(false, "usage: --render-icon in.svg out.png SIZE") }
  guard
    let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
  else { say(false, "no bitmap") }
  rep.size = NSSize(width: size, height: size)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  image.draw(in: NSRect(x: 0, y: 0, width: size, height: size), from: .zero, operation: .copy, fraction: 1)
  NSGraphicsContext.restoreGraphicsState()
  guard let png = rep.representation(using: .png, properties: [:]) else { say(false, "no png") }
  do { try png.write(to: URL(fileURLWithPath: argv[2])) } catch { say(false, "\(error.localizedDescription)") }
  say(true)
}

let args = parse(argv)

// ── A click's URL, in the tab that is already open ──────────────────────────

/** How each scriptable browser brings tab `t` (number TI) of window `w` to the front. */
func selectTabLine(_ bundleId: String) -> String? {
  switch bundleId {
  case "company.thebrowser.Browser": return "tell t to select"
  case "com.apple.Safari", "com.apple.SafariTechnologyPreview": return "set current tab of w to t"
  case "com.google.Chrome", "com.google.Chrome.canary", "com.brave.Browser", "com.microsoft.edgemac", "com.vivaldi.Vivaldi", "org.chromium.Chromium", "com.operasoftware.Opera":
    return "set active tab index of w to TI"
  default: return nil
  }
}

func appleScript(_ source: String) -> String? {
  var error: NSDictionary?
  let result = NSAppleScript(source: source)?.executeAndReturnError(&error)
  return error == nil ? (result?.stringValue ?? "") : nil
}

/** A string as an AppleScript literal. */
func quoted(_ s: String) -> String {
  "\"" + s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
}

/** `https://host:port` of a URL, or nil. */
func origin(of url: URL) -> String? {
  guard let scheme = url.scheme, let host = url.host else { return nil }
  return "\(scheme)://\(host)" + (url.port.map { ":\($0)" } ?? "")
}

/**
 * Show `url` in a tab of the default browser that is already on jTicket — the
 * one already at that very URL, else the first one on any of the origins.
 * False when there is none, the browser isn't scriptable or running, or macOS
 * wouldn't let this app control it: the caller opens the URL the plain way.
 * `dryRun` only says which tab it would be (`--find-tab URL`, for checking by
 * hand — run it through `open`, so macOS sees the app and not your terminal).
 */
func showInOpenTab(_ url: URL, altOrigin: String?, dryRun: Bool = false) -> Bool {
  guard
    let browser = NSWorkspace.shared.urlForApplication(toOpen: url),
    let bundleId = Bundle(url: browser)?.bundleIdentifier,
    let select = selectTabLine(bundleId),
    !NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).isEmpty,
    let own = origin(of: url)
  else { return false }
  let path = String(url.absoluteString.dropFirst(own.count))
  let origins = [own] + (altOrigin.map { [$0] } ?? [])

  // Every tab as "window<TAB>tab<TAB>url" — one Apple event per window. (`tab` itself is the browser's word for a tab in there.)
  guard
    let listing = appleScript(
      """
      tell application id \(quoted(bundleId))
        set out to ""
        set sep to character id 9
        set wi to 0
        repeat with w in windows
          set wi to wi + 1
          try
            set urls to URL of tabs of w
            set ti to 0
            repeat with u in urls
              set ti to ti + 1
              set out to out & wi & sep & ti & sep & u & linefeed
            end repeat
          end try
        end repeat
        return out
      end tell
      """)
  else { return false }

  var pick: (window: Int, tab: Int, target: String, there: Bool)?
  for line in listing.split(separator: "\n") {
    let parts = line.split(separator: "\t", maxSplits: 2).map(String.init)
    guard parts.count == 3, let wi = Int(parts[0]), let ti = Int(parts[1]) else { continue }
    guard let o = origins.first(where: { parts[2] == $0 || parts[2].hasPrefix($0 + "/") }) else { continue }
    let target = o + path
    if parts[2] == target {
      pick = (wi, ti, target, true)
      break
    }
    if pick == nil { pick = (wi, ti, target, false) }
  }
  guard let tab = pick else { return false }
  if dryRun {
    print("window \(tab.window) tab \(tab.tab) -> \(tab.target)\(tab.there ? " (already there)" : "")")
    return true
  }

  return appleScript(
    """
    tell application id \(quoted(bundleId))
      set w to window \(tab.window)
      set t to tab \(tab.tab) of w
      \(tab.there ? "" : "set URL of t to \(quoted(tab.target))")
      \(select.replacingOccurrences(of: "TI", with: String(tab.tab)))
      try
        set index of w to 1
      end try
      activate
    end tell
    """) != nil
}

final class Delegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  /** A click is being acted on — it may wait on macOS asking to control the browser. */
  var handling = false

  func applicationDidFinishLaunching(_ note: Notification) {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    guard let title = args["title"] else {
      // Launched by a click on a notification: the response arrives right
      // after launch. Nothing came — opened by hand — so just leave.
      DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if !self.handling { exit(0) } }
      return
    }
    center.requestAuthorization(options: [.alert, .sound]) { granted, error in
      guard granted else { say(false, "macOS does not allow jTicket to send notifications - turn on Allow notifications under System Settings, Notifications, jTicket") }
      let content = UNMutableNotificationContent()
      content.title = title
      if let s = args["subtitle"] { content.subtitle = s }
      if let b = args["body"] { content.body = b }
      if let g = args["group"] { content.threadIdentifier = g }
      if args["sound"] != nil { content.sound = .default }
      var info: [String: String] = [:]
      for key in ["url", "alt-origin", "post", "post-body"] { if let v = args[key] { info[key] = v } }
      content.userInfo = info
      center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
        if let error { say(false, error.localizedDescription) }
        say(true)
      }
    }
    // The first notification makes macOS ask whether jTicket may send any.
    // Never hang the server's queue on a prompt nobody answers.
    let wait = Double(args["wait"] ?? "") ?? 15
    DispatchQueue.main.asyncAfter(deadline: .now() + wait) { say(false, "macOS is still asking whether jTicket may send notifications - answer its prompt") }
  }

  /** Shown even if this app happens to be frontmost (it never is: it has no window). */
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list, .sound])
  }

  /** The click. */
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let info = response.notification.request.content.userInfo
    handling = true
    let leave = {
      done()
      exit(0)
    }
    if let post = info["post"] as? String, let url = URL(string: post) {
      var req = URLRequest(url: url, timeoutInterval: 10)
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = ((info["post-body"] as? String) ?? "{}").data(using: .utf8)
      URLSession.shared.dataTask(with: req) { _, _, _ in DispatchQueue.main.async(execute: leave) }.resume()
      return
    }
    if let raw = info["url"] as? String, let url = URL(string: raw) {
      DispatchQueue.main.async {
        if !showInOpenTab(url, altOrigin: info["alt-origin"] as? String) { NSWorkspace.shared.open(url) }
        leave()
      }
      return
    }
    leave()
  }
}

// `--open URL`: show it in the jTicket tab already open, else open it the usual
// way — the herdr plugin's open action and link handler (DOC-92). Launched
// through `open -a`, so macOS asks about controlling the browser for jTicket.
if let raw = args["open"], let url = URL(string: raw) {
  if !showInOpenTab(url, altOrigin: args["alt-origin"]) { NSWorkspace.shared.open(url) }
  exit(0)
}

if let raw = args["find-tab"], let url = URL(string: raw) {
  if !showInOpenTab(url, altOrigin: args["alt-origin"], dryRun: true) { print("no open tab to use") }
  exit(0)
}

let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
