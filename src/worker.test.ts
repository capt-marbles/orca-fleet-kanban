// Unit tests for Orca Fleet Kanban worker, CLI normalization, write actions, subtasks, and status bar.
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { formatStatusBarDisplay } from './fleet-model.ts'
import { cleanCliEnv, parseCliJsonOutput, type CliEnvelope, type OrcaCliRunner } from './orca-cli.ts'
import { createFleetWorker } from './worker.ts'
import * as mainWorker from './worker.ts'

const NOW = 1_797_614_500_000

function okEnv(result: unknown): CliEnvelope {
  return { ok: true, result, rawStdout: JSON.stringify({ ok: true, result }), rawStderr: '', exitCode: 0 }
}

function errEnv(code: string, message: string): CliEnvelope {
  return {
    ok: false,
    error: { code, message },
    rawStdout: JSON.stringify({ ok: false, error: { code, message } }),
    rawStderr: '',
    exitCode: 1
  }
}

interface FakeFleetFixtures {
  atlasVersion117?: number
  atlasStatus117?: string
  atlasVersion201?: number
  atlasStatus201?: string
  allowDirectWrites?: boolean
  createdTitles?: string[]
  pluginListKey?: string
}

function makeFakeCli(fixtures: FakeFleetFixtures = {}) {
  const calls: string[][] = []
  const cli: OrcaCliRunner = {
    async runJson(args) {
      calls.push([...args])
      const key = args.slice(0, 3).join(' ')

      if (key === 'bot list --json') {
        return okEnv({
          bots: [
            {
              id: 'bot-atlas',
              name: 'Atlas',
              agent: 'antigravity',
              paused: false,
              linked: [],
              specialty: 'Platform coordinator'
            },
            {
              id: 'bot-nova',
              name: 'Nova',
              agent: 'codex',
              paused: false,
              linked: ['Slack'],
              specialty: 'Docs & DX'
            }
          ]
        })
      }

      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
        const botIdx = args.indexOf('--bot')
        const botName = botIdx >= 0 ? args[botIdx + 1] : ''
        if (botName === 'Atlas') {
          const extraCreated = (fixtures.createdTitles ?? []).map((title, idx) => ({
            uid: `uid-created-${idx}`,
            number: 300 + idx,
            owner: { botId: 'bot-atlas', name: 'Atlas' },
            title,
            status: 'planned',
            chat: { id: 'chat-a', title: 'Home' },
            links: [],
            version: 1,
            createdAt: NOW,
            updatedAt: NOW,
            lastActivityAt: NOW
          }))
          return okEnv({
            items: [
              {
                uid: 'uid-117',
                number: 117,
                owner: { botId: 'bot-atlas', name: 'Atlas' },
                title: 'Pick deployment window',
                doneMeans: 'Owner picks a window',
                status: fixtures.atlasStatus117 ?? 'needs_you',
                chat: { id: 'chat-a', title: 'Home' },
                question: {
                  eventId: 'e100',
                  text: 'Pick window?',
                  gist: 'All tests passed.',
                  decisions: [
                    {
                      question: 'When should we deploy?',
                      replies: [
                        { label: 'Deploy now', recommended: true },
                        { label: 'Wait for Monday', recommended: false }
                      ]
                    }
                  ]
                },
                links: [],
                version: fixtures.atlasVersion117 ?? 3,
                createdAt: NOW - 5000,
                updatedAt: NOW - 1000,
                lastActivityAt: NOW - 1000
              },
              {
                uid: 'uid-186',
                number: 186,
                owner: { botId: 'bot-atlas', name: 'Atlas' },
                title: 'Build Fleet Kanban',
                doneMeans: 'All checks pass',
                status: 'in_progress',
                chat: { id: 'chat-a', title: 'Home' },
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_live_1',
                    title: 'Build Fleet Kanban',
                    state: 'working',
                    agent: 'antigravity',
                    startedAt: NOW - 60_000
                  }
                ],
                version: 2,
                createdAt: NOW - 60_000,
                updatedAt: NOW - 500,
                lastActivityAt: NOW - 500
              },
              {
                uid: 'uid-201',
                number: 201,
                owner: { botId: 'bot-atlas', name: 'Atlas' },
                title: 'Write release announcement',
                doneMeans: 'Draft reviewed',
                status: fixtures.atlasStatus201 ?? 'planned',
                chat: { id: 'chat-a', title: 'Home' },
                links: [],
                version: fixtures.atlasVersion201 ?? 1,
                createdAt: NOW - 120_000,
                updatedAt: NOW - 120_000,
                lastActivityAt: NOW - 120_000
              },
              ...extraCreated
            ]
          })
        }
        return okEnv({
          items: [
            {
              uid: 'uid-50',
              number: 50,
              owner: { botId: 'bot-nova', name: 'Nova' },
              title: 'Wait for staging soak',
              status: 'waiting',
              chat: { id: 'chat-n', title: 'Home' },
              wait: { text: 'Waiting for 12h soak to complete', at: NOW - 10_000 },
              links: [
                {
                  kind: 'automation',
                  ref: 'auto-1',
                  name: 'Check staging soak',
                  active: true,
                  wakesAt: NOW + 3_600_000
                }
              ],
              version: 4,
              createdAt: NOW - 20_000,
              updatedAt: NOW - 10_000,
              lastActivityAt: NOW - 10_000
            }
          ]
        })
      }

      if (args[0] === 'bot' && args[1] === 'work' && args[2] === 'list') {
        const botIdx = args.indexOf('--bot')
        const botName = botIdx >= 0 ? args[botIdx + 1] : ''
        if (botName === 'Atlas') {
          return okEnv({
            items: [
              {
                id: 'w-1',
                dispatchId: 'ctx_live_1',
                title: 'Build Fleet Kanban',
                agent: 'antigravity',
                state: 'working',
                workspace: 'fleet-kanban',
                startedAt: NOW - 60_000
              }
            ]
          })
        }
        return okEnv({ items: [] })
      }

      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
        return okEnv({
          item: { uid: 'uid-117', number: 117, status: 'needs_you', title: 'Pick deployment window' },
          events: [
            {
              id: 'e100',
              kind: 'commented',
              data: {
                ask: {
                  context: 'All 4 region tests green.',
                  questions: [
                    {
                      prompt: 'When should we deploy?',
                      recommended: 0,
                      options: [
                        { label: 'Deploy now', detail: 'Low traffic window' },
                        { label: 'Wait for Monday', detail: 'Full team online' }
                      ]
                    }
                  ]
                }
              }
            }
          ]
        })
      }

      if (
        args[0] === 'bot' &&
        args[1] === 'item' &&
        ['set', 'done', 'cancel', 'add'].includes(args[2])
      ) {
        if (fixtures.allowDirectWrites) {
          return okEnv({ ok: true })
        }
        return errEnv(
          'invalid_argument',
          "Only a bot writes items, from one of its own chats. Run this from the bot's chat; your owner changes items in Orca."
        )
      }

      if (args[0] === 'orchestration' && args[1] === 'send') {
        return okEnv({ id: 'msg_handoff_123' })
      }

      if (args[0] === 'plugin' && args[1] === 'list') {
        return okEnv({
          plugins: [{ pluginKey: fixtures.pluginListKey ?? 'local.fleet-kanban' }]
        })
      }

      if (args[0] === 'plugin' && args[1] === 'open') {
        return okEnv({ opened: true })
      }

      if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
        return okEnv({ opened: true })
      }

      return errEnv('not_found', `Unexpected CLI call: ${args.join(' ')}`)
    }
  }
  return { cli, calls }
}

describe('CLI helpers', () => {
  test('cleanCliEnv strips ORCA_SESSION_ID, ORCA_BOT_ID, and ORCA_CHAT_ID', () => {
    const cleaned = cleanCliEnv({
      PATH: '/usr/bin',
      ORCA_SESSION_ID: 's1',
      ORCA_BOT_ID: 'b1',
      ORCA_CHAT_ID: 'c1',
      HOME: '/tmp/test-home'
    })
    assert.equal(cleaned.PATH, '/usr/bin')
    assert.equal(cleaned.HOME, '/tmp/test-home')
    assert.equal('ORCA_SESSION_ID' in cleaned, false)
    assert.equal('ORCA_BOT_ID' in cleaned, false)
    assert.equal('ORCA_CHAT_ID' in cleaned, false)
  })

  test('parseCliJsonOutput parses JSON even when error text follows on subsequent lines', () => {
    const parsed = parseCliJsonOutput(
      '{"ok":false,"error":{"code":"not_found","message":"No item 999"}}\nerror: not_found: No item 999',
      '',
      1
    )
    assert.equal(parsed.ok, false)
    assert.equal(parsed.error?.code, 'not_found')
    assert.equal(parsed.error?.message, 'No item 999')
  })

  test('formatStatusBarDisplay chooses warning > accent > neutral tones accurately', () => {
    const warn = formatStatusBarDisplay({
      totalOpen: 5,
      needsYou: 2,
      inProgress: 3,
      waiting: 0,
      planned: 0,
      done: 1,
      canceled: 0,
      activeWorkers: 2,
      botCount: 2
    })
    assert.equal(warn.text, '2 Needs you · 3 active')
    assert.equal(warn.tone, 'warning')

    const active = formatStatusBarDisplay({
      totalOpen: 2,
      needsYou: 0,
      inProgress: 2,
      waiting: 0,
      planned: 0,
      done: 1,
      canceled: 0,
      activeWorkers: 1,
      botCount: 2
    })
    assert.equal(active.text, '2 active')
    assert.equal(active.tone, 'accent')

    const idle = formatStatusBarDisplay({
      totalOpen: 0,
      needsYou: 0,
      inProgress: 0,
      waiting: 0,
      planned: 0,
      done: 5,
      canceled: 0,
      activeWorkers: 0,
      botCount: 2
    })
    assert.equal(idle.text, 'Fleet idle')
    assert.equal(idle.tone, 'neutral')
  })
})

describe('Fleet worker integration', () => {
  test('aggregates bots, links active workers, enriches needs-you details, merges subtasks, and updates status bar', async () => {
    const fake = makeFakeCli()
    const host = mockHost({
      storage: {
        'subtasks.v1': {
          'uid-186': [
            { id: 's1', text: 'Worker tests', done: true, createdAt: NOW - 1000 },
            { id: 's2', text: 'Panel tests', done: false, createdAt: NOW - 500 }
          ]
        }
      },
      results: {
        'statusBar.update': { ok: true }
      }
    })

    let controller: ReturnType<typeof createFleetWorker> | undefined
    const worker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          controller = createFleetWorker(orca, {
            cli: fake.cli,
            now: () => NOW,
            enablePolling: false
          })
        },
        deactivate() {
          controller?.dispose()
        }
      },
      { host }
    )

    const board = await worker.request('fleet.getBoardState')
    assert.equal(board.bots.length, 2)
    assert.equal(board.summary.needsYou, 1)
    assert.equal(board.summary.inProgress, 1)
    assert.equal(board.summary.waiting, 1)
    assert.equal(board.summary.planned, 1)
    assert.equal(board.summary.activeWorkers, 1)

    // Needs you item enriched from `orca bot item show` with option details
    const needsItem = board.items.find((i) => i.number === 117)
    assert.ok(needsItem)
    assert.equal(needsItem.question?.context, 'All 4 region tests green.')
    assert.equal(needsItem.question?.decisions[0].options[0].detail, 'Low traffic window')
    assert.equal(needsItem.question?.decisions[0].options[0].recommended, true)

    // Active worker linked and subtasks merged with 1/2 progress
    const activeItem = board.items.find((i) => i.number === 186)
    assert.ok(activeItem)
    assert.equal(activeItem.activeWorkers.length, 1)
    assert.equal(activeItem.activeWorkers[0].workspace, 'fleet-kanban')
    assert.deepEqual(activeItem.subtaskProgress, { done: 1, total: 2 })

    // Status bar updated with warning tone
    const sbCalls = host.callsOf('statusBar.update')
    assert.equal(sbCalls.length, 1)
    assert.deepEqual(sbCalls[0], {
      id: 'fleet-kanban-status',
      text: '1 Needs you · 1 active',
      icon: 'blocks',
      tone: 'warning',
      tooltip:
        'Orca Fleet Kanban (2 bots) · 1 Needs you · 1 In progress (1 live workers) · 1 Waiting · 1 Planned · Click to open Fleet Kanban Board',
      visible: true
    })

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('blocks moving an item with open linked work to done until force=true is confirmed', async () => {
    const fake = makeFakeCli()
    const host = mockHost({ results: { 'statusBar.update': { ok: true } } })
    let controller: ReturnType<typeof createFleetWorker> | undefined
    const worker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          controller = createFleetWorker(orca, {
            cli: fake.cli,
            now: () => NOW,
            enablePolling: false
          })
        },
        deactivate() {
          controller?.dispose()
        }
      },
      { host }
    )

    await worker.request('fleet.getBoardState')

    // Moving item #186 (which has a live working dispatch) to done without force must refuse!
    const blocked = await worker.request('fleet.moveItem', {
      number: 186,
      uid: 'uid-186',
      botName: 'Atlas',
      expectedVersion: 2,
      toStatus: 'done'
    })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.requiresForce, true)
    assert.equal(blocked.openWork?.length, 1)

    // Explicit force=true proceeds via handoff fallback when standalone CLI restricts direct writes
    const forced = await worker.request('fleet.moveItem', {
      number: 186,
      uid: 'uid-186',
      botName: 'Atlas',
      expectedVersion: 2,
      toStatus: 'done',
      force: true,
      reason: 'Work verified manually'
    })
    assert.equal(forced.ok, true)
    assert.equal(forced.mode, 'handoff')
    assert.equal(forced.messageId, 'msg_handoff_123')
    assert.ok(
      fake.calls.some(
        (c) => c[0] === 'orchestration' && c[1] === 'send' && c.includes('--item') && c.includes('186')
      )
    )
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('runs planned items, answers needs-you, creates planned items, and reconciles pending state', async () => {
    const fixtures: FakeFleetFixtures = {}
    const fake = makeFakeCli(fixtures)
    const host = mockHost({ results: { 'statusBar.update': { ok: true } } })
    let controller: ReturnType<typeof createFleetWorker> | undefined
    const worker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          controller = createFleetWorker(orca, {
            cli: fake.cli,
            now: () => NOW,
            enablePolling: false
          })
        },
        deactivate() {
          controller?.dispose()
        }
      },
      { host }
    )

    // 1. Run planned item #201
    const runRes = await worker.request('fleet.runPlannedItem', {
      number: 201,
      uid: 'uid-201',
      botName: 'Atlas',
      title: 'Write release announcement',
      expectedVersion: 1
    })
    assert.equal(runRes.ok, true)
    assert.equal(runRes.mode, 'handoff')
    assert.equal(runRes.board?.items.find((i) => i.number === 201)?.pendingAction?.kind, 'run')

    // Once bot updates item #201 version to 2 and status to in_progress, pendingAction auto-clears
    fixtures.atlasVersion201 = 2
    fixtures.atlasStatus201 = 'in_progress'
    const refreshedAfterRun = await worker.request('fleet.getBoardState')
    assert.equal(refreshedAfterRun.items.find((i) => i.number === 201)?.pendingAction, null)

    // 2. Answer Needs you item #117
    const ansRes = await worker.request('fleet.answerNeedsYou', {
      number: 117,
      uid: 'uid-117',
      botName: 'Atlas',
      title: 'Pick deployment window',
      expectedVersion: 3,
      answer: 'Deploy now',
      questionPrompt: 'When should we deploy?'
    })
    assert.equal(ansRes.ok, true)
    assert.equal(ansRes.board?.items.find((i) => i.number === 117)?.pendingAction?.kind, 'answer')

    // 3. Create planned item -> appears in pendingCreations -> reconciles once real item appears
    const createRes = await worker.request('fleet.createPlannedItem', {
      botName: 'Atlas',
      title: 'Audit Grafana alerts',
      doneMeans: 'All alert thresholds documented',
      runImmediately: false
    })
    assert.equal(createRes.ok, true)
    assert.equal(createRes.board?.pendingCreations.length, 1)
    assert.equal(createRes.board?.pendingCreations[0].title, 'Audit Grafana alerts')

    fixtures.createdTitles = ['Audit Grafana alerts']
    const reconciledBoard = await worker.request('fleet.getBoardState')
    assert.equal(reconciledBoard.pendingCreations.length, 0)
    assert.ok(reconciledBoard.items.some((i) => i.title === 'Audit Grafana alerts'))

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('manages persistent subtasks and broadcasts fleet.boardUpdated', async () => {
    const fake = makeFakeCli()
    const host = mockHost({ results: { 'statusBar.update': { ok: true } } })
    let controller: ReturnType<typeof createFleetWorker> | undefined
    const worker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          controller = createFleetWorker(orca, {
            cli: fake.cli,
            now: () => NOW,
            enablePolling: false
          })
        },
        deactivate() {
          controller?.dispose()
        }
      },
      { host }
    )

    await worker.request('fleet.getBoardState')
    const added = await worker.request('fleet.addSubtask', { uid: 'uid-186', text: 'Ship docs' })
    assert.equal(added.subtasks.length, 1)
    assert.equal(added.subtasks[0].done, false)

    const toggled = await worker.request('fleet.toggleSubtask', {
      uid: 'uid-186',
      subtaskId: added.subtasks[0].id
    })
    assert.equal(toggled.subtasks[0].done, true)
    assert.deepEqual(
      toggled.board?.items.find((i) => i.uid === 'uid-186')?.subtaskProgress,
      { done: 1, total: 1 }
    )

    const deleted = await worker.request('fleet.deleteSubtask', {
      uid: 'uid-186',
      subtaskId: added.subtasks[0].id
    })
    assert.equal(deleted.subtasks.length, 0)
    assert.ok(worker.posts.some((p) => p.event === 'fleet.boardUpdated'))
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('openBoard uses editor.open when workspace matches, else falls back to plugin open', async () => {
    const fake = makeFakeCli({ pluginListKey: 'local.fleet-kanban' })
    let ensuredPath = ''
    const host = mockHost({
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-orca',
              kind: 'folder',
              name: '.orca',
              path: '/tmp/test-home/.orca',
              branch: null,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'editor.open': { opened: true }
      }
    })

    let controller: ReturnType<typeof createFleetWorker> | undefined
    const worker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          controller = createFleetWorker(orca, {
            cli: fake.cli,
            boardFilePath: '/tmp/test-home/.orca/fleet-kanban.orcaboard',
            ensureBoardFile: async (p) => {
              ensuredPath = p
            },
            enablePolling: false
          })
        },
        deactivate() {
          controller?.dispose()
        }
      },
      { host }
    )

    const result = await worker.command('orca-fleet-kanban.openBoard')
    assert.equal(ensuredPath, '/tmp/test-home/.orca/fleet-kanban.orcaboard')
    assert.ok(typeof result === 'string' && result.includes('Opened Fleet Kanban Board'))
    assert.equal(host.callsOf('editor.open').length, 1)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()

    // Fallback path when no workspace matches ~/.orca
    const fallbackHost = mockHost({
      results: {
        'workspace.list': { workspaces: [], truncated: false }
      }
    })
    let fbController: ReturnType<typeof createFleetWorker> | undefined
    const fbWorker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          fbController = createFleetWorker(orca, {
            cli: fake.cli,
            boardFilePath: '/tmp/test-home/.orca/fleet-kanban.orcaboard',
            ensureBoardFile: async () => {},
            enablePolling: false
          })
        },
        deactivate() {
          fbController?.dispose()
        }
      },
      { host: fallbackHost }
    )
    const fbRes = await fbWorker.request('fleet.openBoard')
    assert.equal(fbRes.opened, true)
    assert.equal(fbRes.method, 'plugin.open')
    assert.ok(fake.calls.some((c) => c[0] === 'plugin' && c[1] === 'open' && c[2] === 'local.fleet-kanban'))
    assert.deepEqual(fbWorker.refusals, [])
    await fbWorker.deactivate()
  })

  test('serves warmed lastBoardState immediately on forceRefresh=false and pushes fleet.boardUpdated on fleet.refresh', async () => {
    let clock = NOW
    const fixtures: FakeFleetFixtures = {}
    const fake = makeFakeCli(fixtures)
    const host = mockHost({ results: { 'statusBar.update': { ok: true } } })

    let controller: ReturnType<typeof createFleetWorker> | undefined
    const worker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          controller = createFleetWorker(orca, {
            cli: fake.cli,
            now: () => clock,
            enablePolling: false
          })
        },
        deactivate() {
          controller?.dispose()
        }
      },
      { host }
    )

    // Warm the cache once
    const initial = await worker.request('fleet.getBoardState', {
      includeDone: true,
      forceRefresh: false
    })
    assert.equal(initial.summary.needsYou, 1)
    const callsAfterWarm = fake.calls.length
    assert.ok(callsAfterWarm > 0)

    // Even 15 seconds later, forceRefresh: false returns the warmed lastBoardState with ZERO CLI calls
    clock += 15_000
    const cached = await worker.request('fleet.getBoardState', {
      includeDone: true,
      forceRefresh: false
    })
    assert.equal(fake.calls.length, callsAfterWarm)
    assert.equal(cached.generatedAt, NOW)

    // Background fleet.refresh fetches fresh CLI state and broadcasts fleet.boardUpdated
    fixtures.atlasStatus117 = 'in_progress'
    fixtures.atlasVersion117 = 4
    const refreshed = await worker.request('fleet.refresh')
    assert.ok(fake.calls.length > callsAfterWarm)
    assert.equal(refreshed.generatedAt, NOW + 15_000)
    assert.equal(refreshed.summary.needsYou, 0)
    const pushed = worker.posts.filter((p) => p.event === 'fleet.boardUpdated')
    assert.equal(pushed.length, 1)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('default exported worker activates and deactivates cleanly', async () => {
    const worker = await mountWorker(mainWorker)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})
