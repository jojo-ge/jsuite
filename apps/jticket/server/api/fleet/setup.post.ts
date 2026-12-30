// Dispatch a codebase's fleet setup into Herdr (?repo=): a single-pane
// 'fleet setup' tab in the codebase's own workspace, running claude with the
// setup prompt. HITL by nature — it asks the human before it adds a command
// to the repo — so it always gets its own tab. Created --no-focus.
//
// Body: { prompt: string }  (built by the client — the 'fleet:setup' kind,
// resolved through the codebase → global → built-in layers)
import { basename } from 'node:path'

export default defineEventHandler(async (event) => {
  const store = loadStore()
  const path = fleetRepoParam(store, getQuery(event).repo)
  const body = await readBody<{ prompt?: string }>(event)
  const prompt = (body?.prompt ?? '').trim()
  if (!prompt) throw createError({ statusCode: 400, statusMessage: 'prompt is required' })

  const repo = findKnownRepo(store, path)!
  const cwd = resolveRepoDir(repo.path)
  const label = repo.slug || basename(repo.path)

  // One whole workspace → pane → claude sequence under the suite-wide herdr lock.
  return withHerdrLock(async () => {
    const { workspaceId, freshTab } = await ensureHerdrWorkspace(label, cwd)
    let tabId: string, paneId: string
    if (freshTab) {
      await herdrJson(['tab', 'rename', freshTab.tabId, 'fleet setup'])
      ;({ tabId, paneId } = freshTab)
    } else {
      ;({ tabId, paneId } = await createJobTab(workspaceId, 'fleet setup', cwd))
    }
    await renamePane(paneId, `fleet setup · ${label}`)
    const sessionId = newSessionId()
    const agent = await startClaudeIn(paneId, 'fleet-setup', prompt, { args: ['--session-id', sessionId], cwd })
    try {
      recordSession(sessionRow({ id: sessionId, role: 'worktree', projectId: '', projectKey: '', repo: cwd, cwd, agent }))
    } catch {
      /* analytics never fails a dispatch */
    }

    return { workspaceId, tabId, paneId, agent, workspace: label, sessionId }
  })
})
