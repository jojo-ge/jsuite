// Gate health's figures alone (?repo=, &days= 7 | 14 | 30, default 14): a row
// per gate — runs, passed, failed, unknown, red rate, typical (median) and
// slow (p90) duration, whole and filtered runs, minutes in all and per
// ticket, wasted runs, late catches, top failure causes — and the last 50
// gate runs, joined to the lock history. Read from the verification runs of
// the codebase's sessions (its own verification rules decide each command's
// gate, as on Analytics), the run journal's merge reports and the fleet's
// lock history. The page asks for this apart from the issue list, so the
// list never waits on it. app/utils/gateFigures.ts.
export default defineEventHandler(async (event) => {
  const store = loadStore()
  const q = getQuery(event)
  const repo = resolveRepoParam(store, q.repo)
  if (!repo) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  const { all: _runs, ...figures } = await gateFiguresFor(store, repo, gateWindow(q.days))
  return figures
})
