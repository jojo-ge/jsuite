// The operator's own words that wait to be read, each with its question and
// the answers it already has — for the /jcontract session.
export default defineEventHandler((event) => contractAsks(getRouterParam(event, 'id')))
