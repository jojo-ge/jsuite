// Edit a codebase's settings (?path=…). Today that is its hand-off prompt
// overrides — the layer between a project's own and the global defaults —
// merged per kind exactly like PATCH /api/prompts:
//   { prompts: { 'standard:local': '…' } }  sets one kind
//   { prompts: { 'standard:local': '' } }   drops it back to the global default
// and its verification rules (the Analytics tab's runner recognition):
//   { verificationRules: [{ id, category, pattern }] }  replaces the list
// and the whole-suite commands it requires of every ticket session, auto runs too:
//   { requiredInAuto: ['./tnt test-unit'] }  replaces the list; Gate health doesn't count them as wasted
// and its verify ceiling — the most any check jTicket asks for there may run:
//   { verifyCeiling: 'light' }  lint, typecheck and the changed tests only, never a whole suite
//   { verifyCeiling: 'full' }   the default: merge sweeps may run the codebase's whole gate
// The worktree guide has its own endpoint (/api/repos/worktree): an agent
// writes it, not this form.
import { VERIFY_CEILING_DEFAULT } from '../../../app/utils/runPlan'

export default defineEventHandler(async (event) => {
  const path = resolveRepoParam(loadStore(), getQuery(event).path)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?path=' })
  const body = await readBody<{ prompts?: unknown; verificationRules?: unknown; requiredInAuto?: unknown; verifyCeiling?: unknown }>(event)
  if (body?.prompts === undefined && body?.verificationRules === undefined && body?.requiredInAuto === undefined && body?.verifyCeiling === undefined) {
    throw createError({ statusCode: 400, statusMessage: 'prompts, verificationRules, requiredInAuto or verifyCeiling is required' })
  }
  if (body.requiredInAuto !== undefined) {
    const list = body.requiredInAuto
    // Said rather than dropped: a command that runs nothing would never match a run.
    const bad = Array.isArray(list) ? list.find((c) => !cleanRequiredCommands([c]).length) : list
    if (!Array.isArray(list) || bad !== undefined) throw createError({ statusCode: 400, statusMessage: `requiredInAuto is a list of commands that run something, e.g. ["./tnt test-unit"] — not ${JSON.stringify(bad)}` })
  }
  if (body.verifyCeiling !== undefined && body.verifyCeiling !== 'full' && body.verifyCeiling !== 'light') {
    throw createError({ statusCode: 400, statusMessage: "verifyCeiling is 'full' or 'light'" })
  }

  const store = loadStore()
  const repo = findKnownRepo(store, path)
  if (!repo) throw createError({ statusCode: 404, statusMessage: `not a known codebase: ${path}` })
  if (body.prompts !== undefined) repo.prompts = mergePromptOverrides(repo.prompts, body.prompts)
  if (body.verificationRules !== undefined) repo.verificationRules = cleanVerificationRules(body.verificationRules)
  if (body.requiredInAuto !== undefined) repo.requiredInAuto = cleanRequiredCommands(body.requiredInAuto)
  if (body.verifyCeiling === 'light') repo.verifyCeiling = 'light'
  else if (body.verifyCeiling === 'full') delete repo.verifyCeiling
  saveStore(store)
  return { path: repo.path, prompts: repo.prompts, verificationRules: repo.verificationRules, requiredInAuto: repo.requiredInAuto ?? [], verifyCeiling: repo.verifyCeiling ?? VERIFY_CEILING_DEFAULT }
})
