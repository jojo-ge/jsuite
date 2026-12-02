# jTicket's herdr plugin

herdr's half of the herdr ⇄ jTicket surface (spec: DOC-92). jTicket itself
watches herdr over its socket and writes its state into herdr's pane and
workspace metadata; this plugin is what you press inside herdr: jump to what's
waiting on you, see it all in a popup, open a pane's ticket in the browser, or
adopt a claude session you started by hand.

It is a thin client. Every script asks a jTicket endpoint what to do and shows
the answer; no decision is made here. Node ESM, no npm deps, no build step.

## Linking

`./jsuite setup` asks whether to link it (`./jsuite herdr --herdr-plugin` links
it on its own); both run `herdr plugin link` on this directory, which needs
herdr ≥ 0.9.5. herdr's plugin registry is global, so one link serves every herdr
session; sessions already running pick it up when they restart.

Bind the actions to keys in `~/.config/herdr/config.toml` (`./jsuite herdr
--theme=herdr` writes the suggested set; see `config.example.toml`):

```toml
[[keys.command]]
key = "prefix+i"
type = "plugin_action"
command = "jticket.inbox"
```

## Which jTicket

herdr runs every plugin with the session's socket in `HERDR_SOCKET_PATH`.
jTicket writes `sessions.json` into the plugin's config dir
(`herdr plugin config-dir jticket`), mapping each socket it watches to its URL:

```json
{ "/Users/me/.config/herdr/sessions/jticket/herdr.sock": { "url": "http://localhost:43000", "session": "jticket" } }
```

A sandbox jTicket adds its `jsuite-sandbox` entry and removes it on exit. A
session with no entry gets "jTicket isn't watching this herdr session" and no
call. Only when `sessions.json` doesn't exist at all does `JTICKET_URL` stand in.

## What it declares

| Entry | Kind | Calls |
| --- | --- | --- |
| `bin/hello.mjs` | startup | `POST /api/herdr/hello {socket}` — herdr restarted; jTicket re-asserts its metadata and view |
| `open` | action | `GET /api/herdr/context?socket=&pane=` → `{url?, message?}`, then `POST /api/herdr/open {url}` |
| `open-link` | action (link handler `jticket-link`) | `POST /api/herdr/open {url}` with the Ctrl-clicked URL |
| `next-waiting` | action | `POST /api/herdr/next-waiting {socket, from}` → `{ok, message}`; jTicket focuses the pane |
| `view` | action | `POST /api/herdr/view {socket, cycle: true}` → `{view: {label}, message?}` |
| `inbox` | action → popup | `GET /api/herdr/inbox?socket=`; `POST /api/herdr/inbox/act {socket, rowId, action}` → `{ok, message, close?}` |
| `track` | action → popup | `GET /api/herdr/track?socket=&pane=`; `POST /api/herdr/track {socket, pane, as, …}` → `{ok, message}` |

Actions answer with a herdr toast. The popups get the pane they were opened on
as `JTICKET_PANE` (a popup has no `HERDR_PANE_ID` of its own).

`lib/jticket.mjs` resolves the jTicket and makes the calls; `lib/tui.mjs` is the
popups' terminal UI, in jTicket's ink-and-iris colours.
