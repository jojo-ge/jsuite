// The Contract tab's button: send the agent that prepares the decisions — or,
// after a problem, another one. A run that reaches the contract sends its own.
export default defineEventHandler((event) => prepareContract(getRouterParam(event, 'id')))
