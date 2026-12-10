// What the session sweeper sees (server/utils/sessionSweep.ts): every pane
// holding a session jTicket tracks, whether its task is finished by jTicket's
// records, and what the sweeper will do with it and why — plus its last
// closes. Read-only: `POST` runs one pass now.
export default defineEventHandler(() => sweepView())
