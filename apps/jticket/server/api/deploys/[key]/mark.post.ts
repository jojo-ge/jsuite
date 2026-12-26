// Answer a deploy: it went out, or it didn't.
//
// Body: { deployed: boolean, head?, note?, inspect?: false, notes?: false }
//   head  the commit that actually went out, when it isn't the audited one
//
// Gone out: every ticket open in the codebase's Post-deploy project becomes
// **due** for this deploy — the next audit will not start until they are
// closed — and two sessions start: its inspection (`deploy:inspect`) and its
// release notes (`deploy:notes`), unless turned off here. Not shipped:
// nothing becomes due and the next audit starts from the same base.
// The answer never waits on the sessions. 409 for a deploy that isn't the
// codebase's newest and was already answered.
// Returns { deploy, due, openPredeploy, inspection: {started, why, …}, releaseNotes: {…} }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  return answerDeploy(getRouterParam(event, 'key'), body)
})
