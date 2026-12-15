// Edit a codebase's settings (?path=…). Today that is its hand-off prompt
// overrides — the layer between a project's own and the global defaults —
// merged per kind exactly like PATCH /api/prompts:
//   { prompts: { 'standard:local': '…' } }  sets one kind
//   { prompts: { 'standard:local': '' } }   drops it back to the global default
// and its verification rules (the Analytics tab's runner recognition):
//   { verificationRules: [{ id, category, pattern }] }  replaces the list
// and its verify ceiling — the most any check jTicket asks for there may run:
//   { verifyCeiling: 'light' }  lint, typecheck and the changed tests only, never a whole suite
//   { verifyCeiling: 'full' }   the default: merge sweeps may run the codebase's whole gate
// The worktree guide has its own endpoint (/api/repos/worktree): an agent
// writes it, not this form.
import { VERIFY_CEILING_DEFAULT } from '../../../app/utils/runPlan'

export default defineEventHandler(async (event) => {
  const path = resolveRepoParam(loadStore(), getQuery(event).path)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?path=' })
  const body = await readBody<{ prompts?: unknown; verificationRules?: unknown; verifyCeiling?: unknown }>(event)
  if (body?.prompts === undefined && body?.verificationRules === undefined && body?.verifyCeiling === undefined) {
    throw createError({ statusCode: 400, statusMessage: 'prompts, verificationRules or verifyCeiling is required' })
  }
  if (body.verifyCeiling !== undefined && body.verifyCeiling !== 'full' && body.verifyCeiling !== 'light') {
    throw createError({ statusCode: 400, statusMessage: "verifyCeiling is 'full' or 'light'" })
  }

  const store = loadStore()
  const repo = findKnownRepo(store, path)
  if (!repo) throw createError({ statusCode: 404, statusMessage: `not a known codebase: ${path}` })
  if (body.prompts !== undefined) repo.prompts = mergePromptOverrides(repo.prompts, body.prompts)
  if (body.verificationRules !== undefined) repo.verificationRules = cleanVerificationRules(body.verificationRules)
  if (body.verifyCeiling === 'light') repo.verifyCeiling = 'light'
  else if (body.verifyCeiling === 'full') delete repo.verifyCeiling
  saveStore(store)
  return { path: repo.path, prompts: repo.prompts, verificationRules: repo.verificationRules, verifyCeiling: repo.verifyCeiling ?? VERIFY_CEILING_DEFAULT }
})
