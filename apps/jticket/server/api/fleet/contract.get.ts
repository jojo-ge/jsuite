// The fleet contract, as markdown: what a codebase's `state`, `run` and
// `locks` commands must do, and the JSON they print. The fleet setup session
// reads this first; it is the one place the shape is written down for agents.
import { FLEET_CONTRACT } from '../../../app/utils/fleet'
import { FLEET_LOCKS_CONTRACT } from '../../../app/utils/fleetLocks'

export default defineEventHandler((event) => {
  setHeader(event, 'content-type', 'text/markdown; charset=utf-8')
  return `${FLEET_CONTRACT}\n${FLEET_LOCKS_CONTRACT}`
})
