// One act of the operator's on one decision: {decision, do, …}, with `do` one
// of say {text}, pick {pick}, choose, accept, gap {gap, value}, reopenGap
// {gap}, edit, settle {small?}, keepClash {clash}, note {text}
// (ContractAct, app/utils/contractPage.ts). The last one settled closes the
// contract's decisions ticket. Answers with the whole contract.
export default defineEventHandler(async (event) => actOnContract(getRouterParam(event, 'id'), await readBody(event)))
