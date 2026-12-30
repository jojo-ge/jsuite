// Cut the project's integration branch: an EMPTY branch off its base — the
// repo's default branch, or the integration branch of the build it stacks on
// (identical to it at creation) — pushed to origin so the project's PRs
// can target it; a codebase with no origin gets it locally only, the answer's
// `pushWhy` saying so. The branch name is recorded on the project, which is what
// makes GET /api/projects/:id/github able to find the project's PRs.
//
// Idempotent: if the branch already exists locally or on origin it is adopted
// (recorded on the project) rather than re-cut, so a re-click after a partial
// failure — or wiring up a branch you cut by hand — does the right thing.
// The git work is server/utils/integrationCut.ts, shared with a plan's
// readying step.
//
// Body: { branch?: string, base?: string, connect?: boolean, slot?: string }  (all optional)
//   branch  — defaults to 'proj/<KEY>-<title-slug>'
//   base    — defaults to the repo's default branch; another build's
//             integration branch stacks this project on it. Recorded as
//             project.integrationBase ('' = default) — see app/utils/stacking.ts
//   connect — also dispatch the 'worktree:connect' session, which checks the
//             branch out where the codebase's worktree guide and the project's
//             variables say (server/utils/cutConnect.ts). Left out, it
//             connects; only false skips it — but a build with no slot in a
//             codebase that has slots is left unconnected: it takes a slot when
//             its run starts. It never fails the cut: the answer's `connect` is
//             { dispatched, why, agent }.
//   slot    — the slot to keep for this build (GET …/slot lists them): set as
//             the slot variable and connected after the cut. 400 for one that
//             can't be picked, before anything is cut.
//
// 409 when the project was deleted while the branch was being cut: the branch
// stays in git, recorded nowhere.
import { unknownSlotProblem } from '../../../../app/utils/fleetSlots'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody<{ branch?: string; base?: string; connect?: boolean; slot?: string }>(event)
  const target = findByRef(loadStore().projects, id)
  if (!target) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  const slot = String(body?.slot ?? '').trim()
  if (slot) {
    const read = await readSlots(target.repo)
    const choice = read.choose(loadStore(), { exclude: target.key })
    const problem = choice ? unknownSlotProblem(choice, slot) : `no slot can be picked: ${read.why}`
    if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  }

  const { record, ...answer } = await cutIntegrationBranch(target, { branch: body?.branch, base: body?.base })
  // The fleet read and the git take seconds and others save meanwhile: record
  // the cut on the store as it is now, never on the one the target came from.
  const store = loadStore()
  const project = store.projects.find((p) => p.id === target.id)
  if (!project) throw createError({ statusCode: 409, statusMessage: `${target.key} is gone` })
  applyCut(project, record, now())
  saveStore(store)
  if (slot) {
    const connect = await assignSlot(project, { slotVar: repoSlotVar(store, project.repo), value: slot, connect: body?.connect !== false }).then((r) => r.connect, (err) => ({ dispatched: false, why: String(err?.statusMessage ?? err) }))
    return { ...answer, connect: { agent: null, ...(connect ?? { dispatched: false, why: '' }) } }
  }

  // The cut put the branch nowhere; where it lives is the connect session's job.
  const connect = await connectAfterCut(store, project, typeof body?.connect === 'boolean' ? body.connect : undefined)

  return { ...answer, connect }
})
