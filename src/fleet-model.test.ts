// Unit tests for pure fleet-model helpers: filtering, open linked work detection, and question parsing.
import { assert, describe, test } from 'orca/testing'
import {
  extractQuestion,
  filterKanbanItems,
  findOpenLinkedWork,
  fromCliStatus,
  toCliStatus
} from './fleet-model.ts'
import type { KanbanItem } from './protocol.ts'

const NOW = 1_797_614_500_000

function makeItem(overrides: Partial<KanbanItem>): KanbanItem {
  return {
    uid: 'uid-1',
    number: 1,
    botId: 'b1',
    botName: 'Atlas',
    botAgent: 'antigravity',
    title: 'Default item',
    description: null,
    doneMeans: null,
    status: 'in_progress',
    chatId: 'c1',
    chatTitle: 'Home',
    question: null,
    waitingNote: null,
    waitingAt: null,
    closeNote: null,
    links: [],
    activeWorkers: [],
    subtasks: [],
    subtaskProgress: { done: 0, total: 0 },
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    closedAt: null,
    pendingAction: null,
    ...overrides
  }
}

describe('fleet-model pure helpers', () => {
  test('status CLI/JSON round-trip conversions work cleanly', () => {
    assert.equal(toCliStatus('needs_you'), 'needs-you')
    assert.equal(toCliStatus('in_progress'), 'in-progress')
    assert.equal(fromCliStatus('needs-you'), 'needs_you')
    assert.equal(fromCliStatus('in-progress'), 'in_progress')
    assert.equal(fromCliStatus('cancelled'), 'canceled')
  })

  test('findOpenLinkedWork detects live dispatches, active automations, and open/draft PRs with deduplication', () => {
    const item = makeItem({
      activeWorkers: [
        {
          id: 'w1',
          dispatchId: 'ctx_1',
          title: 'Active work',
          agent: 'codex',
          state: 'working',
          botName: 'Atlas'
        }
      ],
      links: [
        { kind: 'dispatch', ref: 'ctx_1', state: 'working', agent: 'codex', title: 'Active work' },
        { kind: 'dispatch', ref: 'ctx_done', state: 'completed', agent: 'codex', title: 'Old work' },
        { kind: 'automation', ref: 'auto_1', active: true, title: 'Check CI' },
        { kind: 'pr', ref: 'pr:acme/app#42', state: 'draft', pr: 'https://github.com/acme/app/pull/42' },
        { kind: 'pr', ref: 'pr:acme/app#41', state: 'merged', pr: 'https://github.com/acme/app/pull/41' }
      ]
    })

    const open = findOpenLinkedWork(item)
    assert.equal(open.length, 3)
    assert.deepEqual(
      open.map((x) => x.kind),
      ['dispatch', 'automation', 'pr']
    )
  })

  test('extractQuestion falls back to list decisions when item show has no ask event', () => {
    const q = extractQuestion(
      {
        uid: 'u1',
        number: 12,
        title: 'Pick color',
        status: 'needs_you',
        question: {
          eventId: 'e5',
          gist: 'Need a palette choice',
          text: 'Need a palette choice',
          decisions: [
            {
              question: 'Which palette?',
              replies: [
                { label: 'Amber dark', recommended: true },
                { label: 'Slate light', recommended: false }
              ]
            }
          ]
        }
      },
      null
    )
    assert.ok(q)
    assert.equal(q.decisions.length, 1)
    assert.equal(q.decisions[0].options[0].recommended, true)
    assert.equal(q.decisions[0].options[1].label, 'Slate light')
  })

  test('filterKanbanItems filters by bot, showDone, and search across number, title, waitingNote, and subtasks', () => {
    const items = [
      makeItem({
        uid: 'u1',
        number: 101,
        botName: 'Atlas',
        title: 'Benchmarks',
        subtasks: [{ id: 's1', text: 'Verify ARM64 throughput', done: false, createdAt: NOW }]
      }),
      makeItem({
        uid: 'u2',
        number: 102,
        botName: 'Nova',
        status: 'waiting',
        title: 'Provision node',
        waitingNote: 'Waiting on staging quota'
      }),
      makeItem({
        uid: 'u3',
        number: 103,
        botName: 'Atlas',
        status: 'done',
        title: 'Old completed item'
      })
    ]

    // Default hides done items
    assert.equal(filterKanbanItems(items, { showDone: false }).length, 2)
    assert.equal(filterKanbanItems(items, { showDone: true }).length, 3)

    // Filter by bot
    assert.deepEqual(
      filterKanbanItems(items, { botName: 'Nova', showDone: true }).map((i) => i.number),
      [102]
    )

    // Search matches subtask text, waitingNote, and #number
    assert.deepEqual(
      filterKanbanItems(items, { search: 'arm64', showDone: false }).map((i) => i.number),
      [101]
    )
    assert.deepEqual(
      filterKanbanItems(items, { search: 'staging', showDone: false }).map((i) => i.number),
      [102]
    )
    assert.deepEqual(
      filterKanbanItems(items, { search: '#103', showDone: true }).map((i) => i.number),
      [103]
    )
  })
})
