import { describe, expect, it } from 'vitest'
import { agentPaneKey, agentStatusSubscriptions, applyAgentList, applyHerdrEvent, mirrorAgents, mirrorFromSnapshot, mirrorKnowsAgents, mirrorWorkspaces } from '../app/utils/herdrMirror'

// jTicket's live copy of a herdr session (DOC-92): a snapshot, then herdr's
// pushed events. The payloads below are herdr 0.9.5's, captured from a live
// test session.

const snapshot = {
  type: 'session_snapshot',
  snapshot: {
    focused_pane_id: 'w1:p1',
    workspaces: [{ workspace_id: 'w1', number: 1, label: 'Solo seasons', focused: true, agent_status: 'idle' }],
    tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1', number: 1, label: 'PROJ-1', focused: true }],
    panes: [
      { pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1', focused: true, cwd: '/code/app', terminal_title_stripped: 'zsh', agent_status: 'unknown' },
      { pane_id: 'w1:p2', workspace_id: 'w1', tab_id: 'w1:t1', focused: false, cwd: '/code/app', terminal_title_stripped: 'Ok', agent_status: 'idle' },
    ],
    agents: [{ pane_id: 'w1:p2', name: 'tick-7', agent: 'claude', agent_status: 'working', workspace_id: 'w1', tab_id: 'w1:t1', state_change_seq: 6, terminal_title_stripped: 'Ok' }],
  },
}

describe('mirrorFromSnapshot', () => {
  it('takes workspaces, tabs and panes, with the agents list filling in who runs where', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    expect(Object.keys(m.workspaces)).toEqual(['w1'])
    expect(m.tabs['w1:t1']?.label).toBe('PROJ-1')
    expect(m.panes['w1:p1']).toMatchObject({ agent: '', status: 'unknown' })
    expect(m.panes['w1:p2']).toMatchObject({ agent: 'claude', name: 'tick-7', status: 'working', seq: 6 })
    expect(m.focusedPaneId).toBe('w1:p1')
  })

  it('reads the session id only from an id-kind agent_session', () => {
    const m = mirrorFromSnapshot('jticket', {
      snapshot: {
        panes: [
          { pane_id: 'a', agent_session: { agent: 'claude', kind: 'id', source: 'herdr:claude', value: 'S1' } },
          { pane_id: 'b', agent_session: { agent: 'claude', kind: 'path', source: 'herdr:claude', value: '/x.jsonl' } },
        ],
      },
    })
    expect(m.panes.a?.agentSessionId).toBe('S1')
    expect(m.panes.b?.agentSessionId).toBe('')
  })
})

describe('applyHerdrEvent', () => {
  it('follows a pane through creation, metadata, a status change and closing', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    expect(applyHerdrEvent(m, 'pane_created', { pane: { pane_id: 'w1:p3', workspace_id: 'w1', tab_id: 'w1:t1', cwd: '/tmp', agent_status: 'unknown' } })).toBe(true)
    expect(applyHerdrEvent(m, 'pane_agent_detected', { agent: 'claude', pane_id: 'w1:p3' })).toBe(true)
    expect(applyHerdrEvent(m, 'pane.agent_status_changed', { agent: 'claude', agent_status: 'blocked', pane_id: 'w1:p3' })).toBe(true)
    expect(m.panes['w1:p3']).toMatchObject({ agent: 'claude', status: 'blocked' })
    // pane_updated carries the whole pane; what it leaves out is kept.
    applyHerdrEvent(m, 'pane_updated', { pane: { pane_id: 'w1:p3', workspace_id: 'w1', tab_id: 'w1:t1', title: 'TICK-7 · x', tokens: { ticket: 'TICK-7' } } })
    expect(m.panes['w1:p3']).toMatchObject({ agent: 'claude', status: 'blocked', title: 'TICK-7 · x', tokens: { ticket: 'TICK-7' } })
    expect(applyHerdrEvent(m, 'pane_closed', { pane_id: 'w1:p3', workspace_id: 'w1' })).toBe(true)
    expect(m.panes['w1:p3']).toBeUndefined()
  })

  it('drops a tab with its last pane — herdr closes it and sends no tab close', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    applyHerdrEvent(m, 'tab_created', { tab: { tab_id: 'w1:t2', workspace_id: 'w1', label: 'PROJ-1 · merge' } })
    applyHerdrEvent(m, 'pane_created', { pane: { pane_id: 'w1:p3', workspace_id: 'w1', tab_id: 'w1:t2', cwd: '/tmp', agent_status: 'unknown' } })
    applyHerdrEvent(m, 'pane_closed', { pane_id: 'w1:p3', workspace_id: 'w1' })
    expect(m.tabs['w1:t2']).toBeUndefined()
    // A tab that still holds a pane stays.
    applyHerdrEvent(m, 'pane_closed', { pane_id: 'w1:p1', workspace_id: 'w1' })
    expect(m.tabs['w1:t1']?.label).toBe('PROJ-1')
  })

  it('an exited pane keeps its place but loses its agent', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    applyHerdrEvent(m, 'pane_exited', { pane_id: 'w1:p2', workspace_id: 'w1' })
    expect(m.panes['w1:p2']).toMatchObject({ agent: '', name: '', status: 'unknown' })
  })

  it('a moved pane takes its new id and keeps what was known about it', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    m.panes['w1:p2']!.tokens = { session: 'S1' }
    applyHerdrEvent(m, 'pane_moved', { move_result: { previous_pane_id: 'w1:p2', pane: { pane_id: 'w2:p1', workspace_id: 'w2', tab_id: 'w2:t1' } } })
    expect(m.panes['w1:p2']).toBeUndefined()
    expect(m.panes['w2:p1']).toMatchObject({ agent: 'claude', name: 'tick-7', tokens: { session: 'S1' }, workspaceId: 'w2' })
  })

  it('closing a workspace takes its tabs and panes with it (herdr sends no close for them)', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    applyHerdrEvent(m, 'workspace_closed', { workspace_id: 'w1', workspace: { workspace_id: 'w1' } })
    expect(m.workspaces).toEqual({})
    expect(m.tabs).toEqual({})
    expect(m.panes).toEqual({})
  })

  it('renames, metadata and tabs', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    applyHerdrEvent(m, 'workspace_renamed', { label: 'renamed', workspace_id: 'w1' })
    applyHerdrEvent(m, 'workspace_metadata_updated', { workspace: { workspace_id: 'w1', label: 'renamed', tokens: { project: 'PROJ-1' } } })
    applyHerdrEvent(m, 'tab_created', { tab: { tab_id: 'w1:t2', workspace_id: 'w1', label: 't2' } })
    applyHerdrEvent(m, 'tab_renamed', { label: 'PROJ-1 · merge', tab_id: 'w1:t2', workspace_id: 'w1' })
    expect(m.workspaces.w1).toMatchObject({ label: 'renamed', tokens: { project: 'PROJ-1' } })
    expect(m.tabs['w1:t2']?.label).toBe('PROJ-1 · merge')
  })

  it('changes nothing for unknown events or things it never saw', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    expect(applyHerdrEvent(m, 'layout_updated', {})).toBe(false)
    expect(applyHerdrEvent(m, 'pane_closed', { pane_id: 'nope' })).toBe(false)
    expect(applyHerdrEvent(m, 'pane.agent_status_changed', { pane_id: 'nope', agent_status: 'idle' })).toBe(false)
  })
})

describe('the per-pane status subscriptions', () => {
  it('cover exactly the agent panes, keyed so an unchanged set resubscribes nothing', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    expect(agentStatusSubscriptions(m)).toEqual([{ type: 'pane.agent_status_changed', pane_id: 'w1:p2' }])
    const key = agentPaneKey(m)
    applyHerdrEvent(m, 'pane_updated', { pane: { pane_id: 'w1:p2', title: 'x' } })
    expect(agentPaneKey(m)).toBe(key)
    applyHerdrEvent(m, 'pane_agent_detected', { agent: 'claude', pane_id: 'w1:p1' })
    expect(agentPaneKey(m)).not.toBe(key)
  })
})

// herdr's events carry panes, and a pane object has no name — only an agent
// object does. A session dispatched after the snapshot is therefore nameless
// in the mirror until `agent.list` is read, and the watchdog, which looks a
// ticket's session up by name, once took every such session for a gone one.
describe('agent names', () => {
  // What a dispatch looks like from the socket: the pane, then the agent in it.
  const dispatched = () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    applyHerdrEvent(m, 'pane_created', { pane: { pane_id: 'w1:p3', workspace_id: 'w1', tab_id: 'w1:t1', cwd: '/code/app', agent_status: 'unknown' } })
    applyHerdrEvent(m, 'pane_agent_detected', { agent: 'claude', pane_id: 'w1:p3' })
    applyHerdrEvent(m, 'pane.agent_status_changed', { agent: 'claude', agent_status: 'working', pane_id: 'w1:p3' })
    return m
  }
  const listed = [
    { pane_id: 'w1:p2', name: 'tick-7', agent: 'claude', agent_status: 'working', workspace_id: 'w1', tab_id: 'w1:t1' },
    { pane_id: 'w1:p3', name: 'tick-8', agent: 'claude', agent_status: 'working', workspace_id: 'w1', tab_id: 'w1:t1' },
  ]

  it('a snapshot knows every agent it listed', () => {
    expect(mirrorKnowsAgents(mirrorFromSnapshot('jticket', snapshot))).toBe(true)
  })

  it('an agent started since is not known by name until the list is read', () => {
    const m = dispatched()
    expect(mirrorKnowsAgents(m)).toBe(false)
    expect(mirrorAgents(m).map((a) => a.name)).toEqual(['tick-7', ''])
    expect(applyAgentList(m, listed)).toBe(true)
    expect(mirrorKnowsAgents(m)).toBe(true)
    expect(mirrorAgents(m).map((a) => a.name)).toEqual(['tick-7', 'tick-8'])
    // Read again with nothing new: nothing changes.
    expect(applyAgentList(m, listed)).toBe(false)
  })

  it('an agent herdr lists with no name is known to have none', () => {
    const m = dispatched()
    applyAgentList(m, [{ pane_id: 'w1:p3', name: null, agent: 'claude', agent_status: 'idle', workspace_id: 'w1', tab_id: 'w1:t1' }])
    expect(mirrorKnowsAgents(m)).toBe(true)
    expect(m.panes['w1:p3']).toMatchObject({ name: '', status: 'idle' })
  })

  it('a pane event leaves a name that was read alone', () => {
    const m = dispatched()
    applyAgentList(m, listed)
    applyHerdrEvent(m, 'pane_updated', { pane: { pane_id: 'w1:p3', workspace_id: 'w1', tab_id: 'w1:t1', title: 'TICK-8 · x' } })
    expect(m.panes['w1:p3']).toMatchObject({ name: 'tick-8', title: 'TICK-8 · x' })
    expect(mirrorKnowsAgents(m)).toBe(true)
  })

  it('a new agent in a pane is not the one whose name was held', () => {
    const m = dispatched()
    applyAgentList(m, listed)
    applyHerdrEvent(m, 'pane_agent_detected', { agent: 'claude', pane_id: 'w1:p3' })
    expect(m.panes['w1:p3']?.name).toBe('')
    expect(mirrorKnowsAgents(m)).toBe(false)
  })

  it('the list never brings back a pane that closed while it was being read', () => {
    const m = dispatched()
    applyHerdrEvent(m, 'pane_closed', { pane_id: 'w1:p3', workspace_id: 'w1' })
    expect(applyAgentList(m, listed)).toBe(false)
    expect(m.panes['w1:p3']).toBeUndefined()
  })
})

describe('reading the mirror the old ways', () => {
  it('lists agents as `herdr agent list` did', () => {
    expect(mirrorAgents(mirrorFromSnapshot('jticket', snapshot))).toEqual([{ name: 'tick-7', agent_status: 'working', terminal_title_stripped: 'Ok', pane_id: 'w1:p2', agent: 'claude' }])
  })

  it('rolls workspaces and tabs up to their most urgent agent status', () => {
    const m = mirrorFromSnapshot('jticket', snapshot)
    expect(mirrorWorkspaces(m)).toEqual([
      { workspaceId: 'w1', label: 'Solo seasons', focused: true, agentStatus: 'working', tabs: [{ tabId: 'w1:t1', label: 'PROJ-1', paneCount: 2, agentStatus: 'working', focused: true }] },
    ])
    applyHerdrEvent(m, 'pane.agent_status_changed', { pane_id: 'w1:p2', agent_status: 'blocked' })
    expect(mirrorWorkspaces(m)[0]?.agentStatus).toBe('blocked')
  })
})
