// Component tests for the Fleet Kanban right-sidebar panel (src/panel.tsx).
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel.tsx'
import type { BoardState } from './protocol.ts'

const NOW = 1_797_614_500_000

function makeSampleBoard(): BoardState {
  return {
    generatedAt: NOW,
    bots: [
      {
        id: 'bot-atlas',
        name: 'Atlas',
        agent: 'antigravity',
        paused: false,
        linked: [],
        specialty: 'Platform coordinator',
        openCount: 3,
        needsYouCount: 1,
        inProgressCount: 1,
        waitingCount: 0,
        plannedCount: 1,
        doneCount: 2,
        activeWorkerCount: 1
      },
      {
        id: 'bot-nova',
        name: 'Nova',
        agent: 'codex',
        paused: false,
        linked: [],
        specialty: 'Docs & DX',
        openCount: 1,
        needsYouCount: 0,
        inProgressCount: 0,
        waitingCount: 1,
        plannedCount: 0,
        doneCount: 10,
        activeWorkerCount: 0
      }
    ],
    items: [
      {
        uid: 'uid-117',
        number: 117,
        botId: 'bot-atlas',
        botName: 'Atlas',
        botAgent: 'antigravity',
        title: 'Choose deploy window',
        description: null,
        doneMeans: 'Owner picks deploy window',
        status: 'needs_you',
        chatId: 'chat-a',
        chatTitle: 'Home',
        question: {
          eventId: 'e10',
          context: 'All smoke tests passed.',
          text: 'When should we deploy?',
          gist: 'All smoke tests passed.',
          decisions: [
            {
              prompt: 'When should we deploy?',
              options: [
                { label: 'Deploy now', recommended: true },
                { label: 'Wait until Monday', recommended: false }
              ]
            }
          ]
        },
        waitingNote: null,
        waitingAt: null,
        closeNote: null,
        links: [],
        activeWorkers: [],
        subtasks: [],
        subtaskProgress: { done: 0, total: 0 },
        version: 3,
        createdAt: NOW - 10_000,
        updatedAt: NOW - 1_000,
        lastActivityAt: NOW - 1_000,
        closedAt: null,
        pendingAction: null
      },
      {
        uid: 'uid-186',
        number: 186,
        botId: 'bot-atlas',
        botName: 'Atlas',
        botAgent: 'antigravity',
        title: 'Build Fleet Kanban',
        description: null,
        doneMeans: 'All checks pass',
        status: 'in_progress',
        chatId: 'chat-a',
        chatTitle: 'Home',
        question: null,
        waitingNote: null,
        waitingAt: null,
        closeNote: null,
        links: [],
        activeWorkers: [
          {
            id: 'w-1',
            dispatchId: 'ctx_1',
            title: 'Build Fleet Kanban',
            agent: 'antigravity',
            state: 'working',
            workspace: 'fleet-kanban',
            botName: 'Atlas'
          }
        ],
        subtasks: [
          { id: 's1', text: 'Worker', done: true, createdAt: NOW - 2000 },
          { id: 's2', text: 'Editor', done: false, createdAt: NOW - 1000 }
        ],
        subtaskProgress: { done: 1, total: 2 },
        version: 2,
        createdAt: NOW - 20_000,
        updatedAt: NOW - 500,
        lastActivityAt: NOW - 500,
        closedAt: null,
        pendingAction: null
      },
      {
        uid: 'uid-50',
        number: 50,
        botId: 'bot-nova',
        botName: 'Nova',
        botAgent: 'codex',
        title: 'Staging soak test',
        description: null,
        doneMeans: '12h soak clean',
        status: 'waiting',
        chatId: 'chat-n',
        chatTitle: 'Home',
        question: null,
        waitingNote: 'Waiting on 12h soak window',
        waitingAt: NOW - 30_000,
        closeNote: null,
        links: [],
        activeWorkers: [],
        subtasks: [],
        subtaskProgress: { done: 0, total: 0 },
        version: 4,
        createdAt: NOW - 40_000,
        updatedAt: NOW - 30_000,
        lastActivityAt: NOW - 30_000,
        closedAt: null,
        pendingAction: null
      },
      {
        uid: 'uid-201',
        number: 201,
        botId: 'bot-atlas',
        botName: 'Atlas',
        botAgent: 'antigravity',
        title: 'Draft release notes',
        description: null,
        doneMeans: 'Changelog ready',
        status: 'planned',
        chatId: 'chat-a',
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
        createdAt: NOW - 50_000,
        updatedAt: NOW - 50_000,
        lastActivityAt: NOW - 50_000,
        closedAt: null,
        pendingAction: null
      }
    ],
    pendingCreations: [],
    summary: {
      totalOpen: 4,
      needsYou: 1,
      inProgress: 1,
      waiting: 1,
      planned: 1,
      done: 12,
      canceled: 0,
      activeWorkers: 1,
      botCount: 2
    },
    warnings: []
  }
}

let panel: TestPanel | undefined
afterEach(async () => {
  await panel?.unmount()
  panel = undefined
})

test('renders Needs you triage first, supports quick reply, Run planned, Open Full Board, and live updates', async () => {
  const board = makeSampleBoard()
  const calls: Array<{ name: string; input: unknown }> = []

  const host = mockHost({
    requests: {
      'fleet.getBoardState': () => board,
      'fleet.openBoard': () => {
        calls.push({ name: 'fleet.openBoard', input: null })
        return { opened: true, path: '/tmp/test-home/.orca/fleet-kanban.orcaboard', method: 'editor.open' }
      },
      'fleet.answerNeedsYou': (input) => {
        calls.push({ name: 'fleet.answerNeedsYou', input })
        return {
          ok: true,
          mode: 'handoff',
          message: 'Sent your answer to Atlas for item #117.',
          board: {
            ...board,
            items: board.items.map((i) =>
              i.number === 117 ? { ...i, status: 'in_progress' as const } : i
            ),
            summary: { ...board.summary, needsYou: 0, inProgress: 2 }
          }
        }
      },
      'fleet.runPlannedItem': (input) => {
        calls.push({ name: 'fleet.runPlannedItem', input })
        return {
          ok: true,
          mode: 'handoff',
          message: 'Woke Atlas to run item #201.',
          board
        }
      },
      'fleet.createPlannedItem': (input) => {
        calls.push({ name: 'fleet.createPlannedItem', input })
        return {
          ok: true,
          mode: 'handoff',
          message: 'Queued new planned task "Ship v2" for Atlas.',
          board
        }
      }
    }
  })

  panel = await mount(panelModule, { host })

  // Dedicated Needs you section & recommended option button visible immediately
  assert.ok(panel.find({ text: 'Choose deploy window' }))
  assert.ok(panel.find({ role: 'button', text: 'Deploy now (Recommended)' }))

  // Open Full Board button calls fleet.openBoard
  await panel.press({ role: 'button', text: 'Open Full Board' })
  assert.equal(calls.filter((c) => c.name === 'fleet.openBoard').length, 1)

  // Clicking quick-reply option sends answerNeedsYou
  await panel.press({ role: 'button', text: 'Deploy now (Recommended)' })
  const answerCall = calls.find((c) => c.name === 'fleet.answerNeedsYou')
  assert.ok(answerCall)
  assert.equal((answerCall.input as { answer: string }).answer, 'Deploy now')

  // Switch to Planned tab and click Run
  await panel.select({ label: 'Fleet status' }, 'planned')
  assert.ok(panel.find({ text: 'Draft release notes' }))
  await panel.press({ role: 'button', text: 'Run' })
  const runCall = calls.find((c) => c.name === 'fleet.runPlannedItem')
  assert.ok(runCall)
  assert.equal((runCall.input as { number: number }).number, 201)

  // Live worker push updates board state
  await panel.post('fleet.boardUpdated', {
    ...board,
    items: [
      ...board.items,
      {
        ...board.items[3],
        uid: 'uid-999',
        number: 999,
        title: 'Freshly pushed planned task'
      }
    ],
    summary: { ...board.summary, planned: 2, totalOpen: 5 }
  })
  assert.ok(panel.find({ text: 'Freshly pushed planned task' }))

  // Filter by bot hides unrelated bot items
  await panel.select({ label: 'Filter by bot' }, 'Nova')
  assert.equal(panel.find({ text: 'Draft release notes' }), null)
  await panel.select({ label: 'Fleet status' }, 'waiting')
  assert.ok(panel.find({ text: 'Staging soak test' }))

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('quick-add planned task form queues task for selected bot', async () => {
  const board = makeSampleBoard()
  let createdPayload: unknown = null

  const host = mockHost({
    requests: {
      'fleet.getBoardState': () => board,
      'fleet.createPlannedItem': (input) => {
        createdPayload = input
        return {
          ok: true,
          mode: 'handoff',
          message: 'Queued new planned task "Audit SSL certs" for Atlas.',
          board
        }
      }
    }
  })

  panel = await mount(panelModule, { host })
  await panel.toggle({ label: '+ New Planned Task' })
  await panel.type({ label: 'Task title' }, 'Audit SSL certs')
  await panel.type({ label: 'Done means' }, 'All certs >30d valid')
  await panel.press({ role: 'button', text: 'Create Planned Task' })

  assert.ok(createdPayload)
  assert.equal((createdPayload as { title: string }).title, 'Audit SSL certs')
  assert.equal((createdPayload as { botName: string }).botName, 'Atlas')
  assert.equal((createdPayload as { doneMeans: string }).doneMeans, 'All certs >30d valid')
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('wraps long 90-120 char Needs you option labels outside buttons while keeping short options as compact buttons', async () => {
  const longOption1 =
    'Yes — implement locally for oidc_only (Staging & Prod) and defer legacy SSO fallback until Q3'
  const longOption2 =
    'Fix all 3 (JSON error body on /live & /ready, skip drain alerts, and emit structured HTTP 503 diagnostics)'
  assert.ok(longOption1.length >= 90 && longOption1.length <= 120)
  assert.ok(longOption2.length >= 90 && longOption2.length <= 120)

  const base = makeSampleBoard()
  const board: BoardState = {
    ...base,
    items: [
      {
        ...base.items[0],
        uid: 'uid-170',
        number: 170,
        botName: 'Aria',
        title: 'Confirm OIDC local rollout scope',
        question: {
          eventId: 'e170',
          context: 'OIDC override ready.',
          text: 'How should we proceed?',
          gist: 'OIDC override ready.',
          decisions: [
            {
              prompt: 'How should we proceed?',
              options: [
                {
                  label: longOption1,
                  detail: 'Keeps legacy SSO untouched.',
                  recommended: true
                },
                {
                  label: longOption2,
                  recommended: false
                },
                {
                  label: 'ops@example.com',
                  recommended: true
                },
                {
                  label: 'Approve both',
                  recommended: false
                },
                {
                  label: 'Not yet',
                  recommended: false
                }
              ]
            }
          ]
        }
      },
      ...base.items.slice(1)
    ]
  }

  const sentAnswers: Array<{ answer: string; number: number }> = []
  const host = mockHost({
    requests: {
      'fleet.getBoardState': () => board,
      'fleet.answerNeedsYou': (input) => {
        const req = input as { answer: string; number: number }
        sentAnswers.push({ answer: req.answer, number: req.number })
        return {
          ok: true,
          mode: 'handoff',
          message: `Sent your answer to Aria for item #${req.number}.`,
          board
        }
      }
    }
  })

  panel = await mount(panelModule, { host })

  // Short options (<= 34 chars including "(Recommended)") remain crisp compact Buttons
  assert.ok(panel.find({ role: 'button', text: 'ops@example.com (Recommended)' }))
  assert.ok(panel.find({ role: 'button', text: 'Approve both' }))
  assert.ok(panel.find({ role: 'button', text: 'Not yet' }))

  // Long options render their FULL text in wrapped Text nodes (never inside a Button label!)
  assert.ok(panel.find({ text: longOption1 }))
  assert.ok(panel.find({ text: 'Keeps legacy SSO untouched.' }))
  assert.ok(panel.find({ text: longOption2 }))
  assert.equal(panel.find({ role: 'button', text: longOption1 }), null)
  assert.equal(panel.find({ role: 'button', text: longOption2 }), null)

  // Every Button in the entire rendered tree stays within SHORT_OPTION_MAX_CHARS
  const allButtons = panel.findAll({ role: 'button' })
  assert.ok(allButtons.length > 0)
  for (const btn of allButtons) {
    assert.ok(
      btn.text.length <= panelModule.SHORT_OPTION_MAX_CHARS,
      `Button "${btn.text}" (${btn.text.length} chars) exceeds max ${panelModule.SHORT_OPTION_MAX_CHARS}`
    )
  }

  // Clicking compact "Choose 1" / "Choose 2" sends the FULL unwrapped option label to worker
  await panel.press({ role: 'button', text: 'Choose 1' })
  assert.equal(sentAnswers.length, 1)
  assert.equal(sentAnswers[0].number, 170)
  assert.equal(sentAnswers[0].answer, longOption1)

  await panel.press({ role: 'button', text: 'Choose 2' })
  assert.equal(sentAnswers.length, 2)
  assert.equal(sentAnswers[1].answer, longOption2)

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('shows Env badge when monitoring a paired remote environment and Open Chat fallback notice on chat_required replies', async () => {
  const board: BoardState = {
    ...makeSampleBoard(),
    environment: 'studio-host'
  }
  const openedChats: unknown[] = []
  const host = mockHost({
    requests: {
      'fleet.getBoardState': () => board,
      'fleet.answerNeedsYou': () => ({
        ok: false,
        mode: 'chat_required',
        requiresChat: true,
        botName: 'Atlas',
        chatId: 'chat-a',
        message:
          "Replying to item #117 directly isn't permitted from a standalone worker. Use Open Chat to answer Atlas.",
        board
      }),
      'fleet.openBotChat': (input) => {
        openedChats.push(input)
        return { opened: true }
      }
    }
  })

  panel = await mount(panelModule, { host })
  assert.ok(panel.find({ text: 'Env: studio-host' }))

  await panel.press({ role: 'button', text: 'Deploy now (Recommended)' })
  assert.ok(panel.find({ text: /Complete in Bot Chat/ }))
  assert.ok(
    panel.find({
      text: "Replying to item #117 directly isn't permitted from a standalone worker. Use Open Chat to answer Atlas."
    })
  )

  const openChatButtons = panel.findAll({ role: 'button', text: 'Open Chat' })
  assert.ok(openChatButtons.length >= 1)
  await panel.press(openChatButtons[0])
  assert.deepEqual(openedChats, [{ botName: 'Atlas', botId: 'bot-atlas', chatId: 'chat-a' }])

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('clicking sidebar card titles expands details, clicking long option links submits, Wake works, and Open Chat errors surface loudly', async () => {
  const longOption =
    'Ship staged rollout across primary clusters first and monitor error budgets for 30 minutes before expanding'
  const base = makeSampleBoard()
  const board: BoardState = {
    ...base,
    items: [
      {
        ...base.items[0],
        description: 'Detailed deployment verification notes.',
        question: {
          ...base.items[0].question!,
          decisions: [
            {
              prompt: 'How should we roll out?',
              options: [{ label: longOption, recommended: true }]
            }
          ]
        }
      },
      ...base.items.slice(1)
    ]
  }

  const calls: Array<{ name: string; input: unknown }> = []
  const host = mockHost({
    requests: {
      'fleet.getBoardState': () => board,
      'fleet.answerNeedsYou': (input) => {
        calls.push({ name: 'fleet.answerNeedsYou', input })
        return {
          ok: true,
          mode: 'handoff',
          message: 'Sent your answer to Atlas for item #117.',
          board
        }
      },
      'fleet.moveItem': (input) => {
        calls.push({ name: 'fleet.moveItem', input })
        return {
          ok: true,
          mode: 'handoff',
          message: 'Sent transition (in-progress) to Nova for item #50.',
          board
        }
      },
      'fleet.openBotChat': (input) => {
        calls.push({ name: 'fleet.openBotChat', input })
        return { opened: false, error: 'Bot chat window not reachable' }
      }
    }
  })

  panel = await mount(panelModule, { host })

  // 1. Clicking Needs you card title Link expands inline details (description + done means)
  assert.equal(panel.find({ text: 'Detailed deployment verification notes.' }), null)
  await panel.press({ role: 'link', text: 'Choose deploy window' })
  assert.ok(panel.find({ text: 'Detailed deployment verification notes.' }))
  assert.ok(panel.find({ text: 'Owner picks deploy window' }))

  // Clicking Hide collapses it back
  await panel.press({ role: 'button', text: 'Hide' })
  assert.equal(panel.find({ text: 'Detailed deployment verification notes.' }), null)

  // 2. Clicking the long option text Link itself submits answerNeedsYou
  await panel.press({ role: 'link', text: longOption })
  const ansCall = calls.find((c) => c.name === 'fleet.answerNeedsYou')
  assert.ok(ansCall)
  assert.equal((ansCall.input as { answer: string }).answer, longOption)

  // 3. Clicking compact Active card title Link expands its subtasks & details
  await panel.press({ role: 'link', text: 'Build Fleet Kanban' })
  assert.ok(panel.find({ text: 'All checks pass' }))
  assert.ok(panel.find({ text: '✓ Worker' }))

  // 4. Waiting tab Wake button triggers fleet.moveItem with wake: true
  await panel.select({ label: 'Fleet status' }, 'waiting')
  await panel.press({ role: 'button', text: 'Wake' })
  const wakeCall = calls.find((c) => c.name === 'fleet.moveItem')
  assert.ok(wakeCall)
  assert.equal((wakeCall.input as { toStatus: string; wake: boolean }).toStatus, 'in-progress')
  assert.equal((wakeCall.input as { wake: boolean }).wake, true)

  // 5. Open Chat error surfaces visibly both in top callout and inline on the card
  const chatButtons = panel.findAll({ role: 'button', text: 'Chat' })
  assert.ok(chatButtons.length >= 1)
  await panel.press(chatButtons[0])
  assert.ok(panel.find({ text: 'Bot chat window not reachable' }))

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('sidebar renders inline Queued / Dispatched badges, marks submitted action, and keeps Open Chat available', async () => {
  const initialBoard = makeSampleBoard()
  const host = mockHost({
    requests: {
      'fleet.getBoardState': () => initialBoard,
      'fleet.answerNeedsYou': () => {
        const nextBoard = makeSampleBoard()
        nextBoard.items[0].dispatchState = {
          requestId: 'req-sb-1',
          kind: 'answer',
          status: 'dispatched',
          ts: NOW,
          appliedAt: NOW,
          answer: 'Deploy now',
          result: 'Sent to Atlas',
          error: null,
          runId: 'run-sb-1'
        }
        return {
          ok: true,
          mode: 'dispatched',
          dispatched: true,
          queued: true,
          requestId: 'req-sb-1',
          runId: 'run-sb-1',
          message: 'Queued → Dispatched reply to Atlas for item #117.',
          board: nextBoard
        }
      },
      'fleet.runPlannedItem': () => {
        const nextBoard = makeSampleBoard()
        nextBoard.items[3].dispatchState = {
          requestId: 'req-sb-2',
          kind: 'run',
          status: 'queued',
          ts: NOW,
          appliedAt: null,
          answer: null,
          result: null,
          error: null,
          runId: 'run-sb-2'
        }
        return {
          ok: true,
          mode: 'dispatched',
          dispatched: true,
          queued: true,
          requestId: 'req-sb-2',
          runId: 'run-sb-2',
          message: 'Queued → Dispatched Run to Atlas for item #201.',
          board: nextBoard
        }
      }
    }
  })

  panel = await mount(panelModule, { host })

  await panel.press({ role: 'button', text: 'Deploy now (Recommended)' })
  assert.ok(panel.find({ text: 'Dispatched' }))
  assert.ok(panel.find({ text: 'Dispatched to Atlas · "Deploy now"' }))
  assert.ok(panel.find({ role: 'button', text: 'Deploy now (Dispatched ✓)' }))
  assert.ok(panel.find({ role: 'button', text: 'Open Chat' }))

  await panel.select({ label: 'Fleet status' }, 'planned')
  await panel.press({ role: 'button', text: 'Run' })
  assert.ok(panel.find({ text: 'Queued' }))
  assert.ok(panel.find({ text: 'Queued → Dispatched to Atlas' }))

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})
