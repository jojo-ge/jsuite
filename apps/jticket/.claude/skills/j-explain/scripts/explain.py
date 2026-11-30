#!/usr/bin/env python3
"""Publish a j-explain document into jTicket's document pool and open it in jTicket's reader.

Usage:
    explain.py <doc.json> [--replace] [--no-open] [--browser "Google Chrome"]
    explain.py --list

The doc is a j-explain JSON authoring payload (title, blocks, glossary — see the
skill's SKILL.md for the block vocabulary). It's stored as a document at
<.data root>/jexplain/<key>.json (the root is $JSUITE_DATA_DIR when set, else
the jSuite checkout's .data/); chart blocks with inline mermaid are materialised into the
shared chart pool (<.data root>/jchart/), where the user
can also open them in jTicket's chart editor (/charts/<key>).

Prints the reading URL (jTicket's /e/<key> reader) plus the data file paths to read the user's notes back
from without waiting for a paste.
"""
import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request

# Documents live in jTicket (its /api/documents serves the shared pool and /e/<key>
# reads one). The jSuite edge (https) is the address the user sees; the bare dev
# port is the fallback for when Caddy/Docker is down but jTicket itself is up.
# $JTICKET_URL (set for sessions a `jsuite sandbox` starts, and honoured by `jt`)
# overrides both, so a sandbox session publishes into the sandbox.
EDGE_BASE = "https://jticket.local"
DIRECT_BASE = "http://localhost:43000"
OVERRIDE_BASE = (os.environ.get("JTICKET_URL") or "").rstrip("/") or None

def jsuite_root():
    """The jSuite checkout: $JSUITE_ROOT, else the checkout this script lives in
    (`jsuite setup` links skills there), else what `jsuite root` prints."""
    if os.environ.get("JSUITE_ROOT"):
        return os.environ["JSUITE_ROOT"]
    here = os.path.dirname(os.path.realpath(__file__))
    while here != os.path.dirname(here):
        if os.path.isfile(os.path.join(here, "jsuite")) and os.path.isdir(os.path.join(here, "apps")):
            return here
        here = os.path.dirname(here)
    try:
        return subprocess.run(["jsuite", "root"], capture_output=True, text=True, timeout=5).stdout.strip() or None
    except OSError:
        return None


DATA_ROOT = os.environ.get("JSUITE_DATA_DIR") or os.path.join(jsuite_root() or "jsuite-not-found", ".data")
DATA_DIR = os.path.join(DATA_ROOT, "jexplain")
CHART_DATA_DIR = os.path.join(DATA_ROOT, "jchart")

# Preferred browser (macOS app name). Override with --browser or $JTICKET_BROWSER
# ($JEXPLAIN_BROWSER still works).
DEFAULT_BROWSER = "Arc"


def api(base, path, method="GET", payload=None, timeout=10):
    url = base + path
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        url, data=data, method=method,
        headers={"Content-Type": "application/json"} if data else {},
    )
    # The edge uses OrbStack's local CA, which Python's bundled CA store doesn't know
    # about. This only ever talks to localhost, so skip verification there.
    import ssl
    ctx = ssl._create_unverified_context() if url.startswith("https") else None
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
        return json.loads(r.read().decode() or "null")


def pick_base():
    """Return the first reachable base URL: $JTICKET_URL alone when set, else the edge, else the port."""
    for base in ((OVERRIDE_BASE,) if OVERRIDE_BASE else (EDGE_BASE, DIRECT_BASE)):
        try:
            api(base, "/api/documents", timeout=4)
            return base
        except Exception:
            continue
    return None


def not_running():
    print(
        f"error: jTicket isn't reachable at {OVERRIDE_BASE or EDGE_BASE}.\n"
        "  Start the suite with:  jsuite status, then jsuite start\n"
        f"  Then it serves at:     {EDGE_BASE}",
        file=sys.stderr,
    )
    return 2


def open_in_browser(url, browser=None):
    browser = browser or os.environ.get("JTICKET_BROWSER") or os.environ.get("JEXPLAIN_BROWSER") or DEFAULT_BROWSER
    if sys.platform == "darwin":
        subprocess.run(["open", "-a", browser, url] if browser else ["open", url], check=False)
    elif sys.platform.startswith("linux"):
        subprocess.run([browser, url] if browser else ["xdg-open", url], check=False)
    elif sys.platform.startswith("win"):
        subprocess.run(["cmd", "/c", "start", "", url], check=False)


def cmd_list(base):
    docs = api(base, "/api/documents") or []
    if not docs:
        print("no documents yet")
        return 0
    for d in docs:
        extras = []
        if d.get("chartCount"):
            extras.append(f"{d['chartCount']} chart(s)")
        if d.get("noteCount"):
            extras.append(f"{d['noteCount']} note(s)")
        suffix = ("  " + ", ".join(extras)) if extras else ""
        print(f"{d['key']:<40} {d['title']:<44} {d['blockCount']} blocks{suffix}")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source", nargs="?", help="path to the j-explain JSON payload")
    ap.add_argument("--replace", action="store_true",
                    help="overwrite the document with this key in place — keeps its notes, "
                         "and unchanged charts keep the user's hand edits")
    ap.add_argument("--list", action="store_true", help="list every document in the pool and exit")
    ap.add_argument("--no-open", action="store_true", help="publish but do not open a browser")
    ap.add_argument("--browser", default=None,
                    help="browser app to open in (e.g. 'Google Chrome'); falls back to $JTICKET_BROWSER")
    args = ap.parse_args()

    base = pick_base()
    if base is None:
        return not_running()

    if args.list:
        return cmd_list(base)

    if not args.source:
        ap.error("a JSON payload file is required (or pass --list)")
    if not os.path.isfile(args.source):
        print(f"error: no such file: {args.source}", file=sys.stderr)
        return 1

    with open(args.source, encoding="utf-8") as f:
        try:
            payload = json.load(f)
        except json.JSONDecodeError as e:
            print(f"error: payload is not valid JSON: {e}", file=sys.stderr)
            return 1

    if not isinstance(payload, dict) or not isinstance(payload.get("blocks"), list):
        print("error: payload must be an object with a `blocks` array", file=sys.stderr)
        return 1
    if args.replace:
        payload["replace"] = True

    try:
        res = api(base, "/api/documents", "POST", payload)
    except urllib.error.HTTPError as e:
        # The server refused the payload (e.g. a malformed source, named in the
        # message) — say what it said rather than calling it unreachable.
        try:
            body = json.loads(e.read().decode() or "null") or {}
        except Exception:
            body = {}
        msg = body.get("message") or body.get("statusMessage") or e.reason
        print(f"error: jTicket refused the document ({e.code}): {msg}", file=sys.stderr)
        return 1
    except urllib.error.URLError:
        return not_running()

    url = f"{base}{res['path']}"
    if not args.no_open:
        open_in_browser(url, args.browser)

    print(url)
    print(f"document:  {os.path.join(DATA_DIR, res['key'] + '.json')}")
    print(f"notes:     {os.path.join(DATA_DIR, res['key'] + '.notes.json')}")
    print(f"charts:    {CHART_DATA_DIR}/<chartKey>.json (keys in the document's chart blocks)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
