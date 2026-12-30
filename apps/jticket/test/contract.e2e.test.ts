import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { contractContent } from '../tests/contractFixture'
import { api, ok } from './helpers'
import { startInstance, type Instance } from './harness/instance'

// The contract writer over HTTP, on the built server: a page is put, walked
// through, settled, written, approved and changed. No herdr here, so the
// session is written into the store by hand; how one is sent, reminded and
// replaced is tests/contractServer.test.ts.

let J: Instance
beforeAll(async () => { J = await startInstance({ label: 'contract', env: { JTICKET_ENGINES: 'off' } }) })
afterAll(async () => { await J?.dispose() })

const session = '0191e1c4-9d2c-7c1f-a6a1-0a1b2c3d4e5f'

it('a contract, from its page to its approval and a change after it', async () => {
  const project = await ok(J, 'POST', '/api/projects', { mode: 'standard', title: 'Contract A' })
  const file = async (title: string, labels: string[], blockedBy: string[] = []) => ok(J, 'POST', '/api/tickets', { projectId: project.id, title, labels, blockedBy, description: 'Write it.' })
  const decide = await file('Settle the decisions', ['hitl', 'contract:decisions'])
  const code = await file('Write the seams', ['afk'], [decide.id])
  const approval = await file('Approve the contract', ['hitl', 'contract:approval'], [code.id])
  const at = `/api/projects/${project.key}/contract`
  const act = (body: Record<string, unknown>) => ok(J, 'POST', `${at}/act`, body)
  const ticket = (key: string) => ok(J, 'GET', `/api/tickets/${key}`)
  const finish = (key: string) => api(J, 'PATCH', `/api/tickets/${key}`, { status: 'done' })

  const content = contractContent()
  for (const d of content.decisions) d.tickets = [code.key]
  expect((await api(J, 'PUT', at, { ...content, session })).status).toBe(409)
  const store = join(J.dataDir, 'jticket', 'jticket.json')
  const saved = JSON.parse(readFileSync(store, 'utf8'))
  saved.projects.find((p: { id: string }) => p.id === project.id).contract = { rev: 1, session: { agent: 'a', paneId: '', sessionId: session, startedAt: new Date().toISOString() } }
  writeFileSync(store, JSON.stringify(saved))
  const broken = await api(J, 'PUT', at, { ...content, session, decisions: [{ ...content.decisions[0], story: '' }], clashes: [] })
  expect([broken.status, broken.body.data.problems[0]]).toEqual([400, 'decisions.zone: needs an example: who it is about, and the story'])
  await ok(J, 'PUT', at, { ...content, session })

  // Neither ticket is closed past the page.
  expect([(await finish(decide.key)).status, (await finish(approval.key)).status]).toEqual([409, 409])
  const reading = async (body: Record<string, unknown>) => {
    const { asks } = await ok(J, 'GET', `${at}/asks`)
    return ok(J, 'POST', `${at}/reading`, { decision: asks[0].decision, ask: asks[0].ask, ...body })
  }
  await act({ decision: 'zone', do: 'say', text: 'what about summer time?' })
  await reading({ reply: 'Nobody has decided it: I added a question.', change: { decisions: [{ ...content.decisions[1], id: 'summer', title: 'Summer time' }] } })
  await act({ decision: 'summer', do: 'say', text: 'we never do this' })
  await reading({ reply: 'Then the clock of the place decides.', change: { drop: ['summer'] } })
  expect((await act({ decision: 'summer', do: 'leave' })).page.leftOut).toHaveLength(1)
  await act({ decision: 'zone', do: 'say', text: 'where they started' })
  await reading({ pick: 'start' })
  await act({ decision: 'zone', do: 'accept' })
  await act({ decision: 'zone', do: 'settle' })
  await act({ decision: 'late', do: 'pick', pick: 'arrived' })
  await act({ decision: 'late', do: 'accept' })
  expect((await act({ decision: 'late', do: 'settle' })).phase).toBe('writing')
  expect((await ticket(decide.key)).status).toBe('done')
  expect((await ticket(code.key)).description).toContain('The day ends where the draft was started.')

  expect((await finish(code.key)).status).toBe(200)
  expect((await ok(J, 'GET', at)).phase).toBe('approve')
  expect((await finish(approval.key)).status).toBe(200)
  expect((await ok(J, 'GET', at)).phase).toBe('approved')

  await act({ decision: 'zone', do: 'pick', pick: 'now' })
  const { changes, phase } = await act({ decision: 'zone', do: 'settle' })
  expect([phase, changes.length]).toEqual(['writing', 1])
  expect((await ticket(approval.key)).status).toBe('todo')
})
