// Run one pass of the session sweeper now (it runs by itself every minute):
// closes what is due — in dry mode, only says what it would close — and
// answers with those sessions and the view after.
export default defineEventHandler(async () => {
  const closed = await sweepSessions()
  return { closed, ...sweepView() }
})
