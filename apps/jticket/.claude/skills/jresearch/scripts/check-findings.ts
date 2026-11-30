#!/usr/bin/env node
// check-findings — does a research ticket's findings document hold its sources?
//
//   node ~/.claude/skills/jresearch/scripts/check-findings.ts TICK-n
//   node ~/.claude/skills/jresearch/scripts/check-findings.ts DOC-n      (or a document key)
//
// With a ticket: reads it from jTicket, then its recorded findings document,
// and applies the findings gate — the very check jTicket applies when the
// ticket is marked done (findingsGate in apps/jticket/app/utils/researchTickets.ts,
// which runs the documents package's checkSources). With a doc: applies the
// sources check to that document alone, before it is recorded.
//
// Exit 0: it passes. Exit 1: it doesn't — the message says what is missing;
// fix the document and run it again. Exit 2: bad usage, or jTicket is not
// reachable. Base URL: $JTICKET_URL, default http://localhost:43000.
//
// Plain node (≥ 23.6 strips the types); no rule lives here — both checks are
// imported, so the script and the server can never disagree.
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { checkSources, type SourcedDocument } from '@jsuite/documents/sources'
import { findingsGate, type TicketFindingsDoc } from '../../../../app/utils/researchTickets.ts'

export interface CheckResult {
  /** 0 passes, 1 fails the check, 2 couldn't check. */
  exit: 0 | 1 | 2
  message: string
}

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** A ticket key (TICK-7, a shared project's ABC-7 — any case) or a ticket id (a UUID); DOC-n is a doc. */
const TICKET_REF = /^(?!doc-)[a-z][a-z0-9]*-\d+$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Check `ref` — a ticket key or id, or a doc key / document key — against jTicket at `base`. */
export async function checkFindings(ref: string, base: string, fetchFn: Fetch = fetch): Promise<CheckResult> {
  const root = base.replace(/\/+$/, '')
  const get = async (path: string): Promise<{ status: number; body: unknown }> => {
    const res = await fetchFn(`${root}${path}`)
    return { status: res.status, body: res.ok ? await res.json() : null }
  }
  try {
    if (!TICKET_REF.test(ref)) {
      const doc = await get(`/api/documents/${encodeURIComponent(ref)}`)
      if (doc.status === 404) return { exit: 1, message: `no document ${ref} in jTicket — publish the findings first (POST /api/docs)` }
      if (!doc.body) return { exit: 2, message: `jTicket answered ${doc.status} for document ${ref}` }
      const verdict = checkSources(doc.body as SourcedDocument)
      return verdict.ok
        ? { exit: 0, message: `${ref}: sources hold` }
        : { exit: 1, message: `${ref} fails the sources check: ${verdict.why}` }
    }
    // jTicket resolves keys as written: tick-7 is TICK-7.
    const key = /^[0-9a-f]{8}-/i.test(ref) ? ref : ref.toUpperCase()
    const ticket = await get(`/api/tickets/${encodeURIComponent(key)}`)
    if (ticket.status === 404) return { exit: 1, message: `no ticket ${ref} in jTicket — check the key` }
    if (!ticket.body) return { exit: 2, message: `jTicket answered ${ticket.status} for ticket ${ref}` }
    const t = ticket.body as { key: string; findingsDoc?: TicketFindingsDoc | null }
    let document: SourcedDocument | null = null
    const documentKey = t.findingsDoc?.documentKey
    if (documentKey) {
      const doc = await get(`/api/documents/${encodeURIComponent(documentKey)}`)
      if (doc.status !== 404 && !doc.body) return { exit: 2, message: `jTicket answered ${doc.status} for document ${documentKey}` }
      document = doc.body as SourcedDocument | null
    }
    const gate = findingsGate(t, document)
    return gate.ok
      ? { exit: 0, message: `${t.key}: findings ${t.findingsDoc?.docKey ?? ''} pass the sources check — it can be marked done` }
      : { exit: 1, message: gate.why }
  } catch (err) {
    return { exit: 2, message: `jTicket isn't reachable at ${root}: ${err instanceof Error ? err.message : String(err)}` }
  }
}

async function main(argv: string[]): Promise<number> {
  const ref = (argv[0] ?? '').trim()
  if (!ref || ref === '-h' || ref === '--help') {
    console.error('usage: check-findings.ts TICK-n | DOC-n | <document key>')
    return 2
  }
  const r = await checkFindings(ref, process.env.JTICKET_URL || 'http://localhost:43000')
  ;(r.exit === 0 ? console.log : console.error)(r.exit === 0 ? `ok — ${r.message}` : `FAIL — ${r.message}`)
  return r.exit
}

// Run as a script (also through the skill's symlink), not when imported by a test.
const invoked = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : ''
if (invoked === import.meta.url) process.exitCode = await main(process.argv.slice(2))
