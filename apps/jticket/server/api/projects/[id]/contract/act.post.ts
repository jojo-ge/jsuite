// One act of the operator's on one decision: {decision, do, …}, with `do` one
// of say {text}, ask {text}, unsay, pick {pick}, choose, accept, gap {gap,
// value}, acceptGap {gap}, reopenGap {gap}, edit, settle {small?}, keepClash
// {clash}, leave, stay, bringBack, note {text}
// (ContractAct, app/utils/contractPage.ts). The last one settled closes the
// contract's decisions ticket. Answers with the whole contract.
export default defineEventHandler(async (event) => actOnContract(getRouterParam(event, 'id'), await readBody(event)))
