// The fleet contract, as markdown: what a codebase's `state` and `run`
// commands must do, and the JSON `state` prints. The fleet setup session
// reads this first; it is the one place the shape is written down for agents.
import { FLEET_CONTRACT } from '../../../app/utils/fleet'

export default defineEventHandler((event) => {
  setHeader(event, 'content-type', 'text/markdown; charset=utf-8')
  return FLEET_CONTRACT
})
