// What a deploy's window changed — the release notes' raw material: every
// commit on the deployed branch's own line, every pull request merged in the
// window with the jTicket project it carried and the tickets that project
// finished by then, and the commits pushed straight to the branch. Read from
// git and gh now; `problem` says so when git doesn't have the window.
export default defineEventHandler(async (event) => {
  const store = loadStore()
  return deployChanges(store, deployByRef(store, getRouterParam(event, 'key')))
})
