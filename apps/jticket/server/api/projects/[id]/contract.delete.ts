// Stop the session on a build's contract. What is prepared and answered stays.
export default defineEventHandler((event) => cancelContract(getRouterParam(event, 'id')))
