// The slots a graph's run can use, for the Run graph modal's pickers: every
// slot of the codebase with its state and why — what the graph's own builds
// left in one doesn't count against it — the one to preselect, whether two of
// its builds can ever be ready at once (`forks`: what a second slot is for),
// and what a run that is on keeps now (`chosen`), with why its slot is gone
// when it is (`lost`). Runs the codebase's fleet state command.
export default defineEventHandler((event) => graphSlotsView(getRouterParam(event, 'id')))
