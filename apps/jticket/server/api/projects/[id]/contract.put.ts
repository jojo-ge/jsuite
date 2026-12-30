// The /jcontract session's page: {session, why, decisions, clashes, base}
// (app/utils/contractPage.ts, readContractContent). 400 with `data.problems`
// while it isn't whole; 409 from any session but the one out.
export default defineEventHandler(async (event) => putContractPage(getRouterParam(event, 'id'), await readBody(event)))
