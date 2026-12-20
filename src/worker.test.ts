// Unit tests for Orca Fleet Kanban worker, CLI normalization, write actions, subtasks, and status bar.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { formatStatusBarDisplay } from './fleet-model.ts'
import {
  cleanCliEnv,
  parseCliJsonOutput,
  withEnvironmentArgs,
  type CliEnvelope,
  type OrcaCliRunner
} from './orca-cli.ts'
import {
  createFleetWorker,
  findBotHomeDir,
  findBotWorkspaceId,
  selectBotHomeChatId,
  toStrictJsonValue
} from './worker.ts'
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

function assertStrictJsonValue(value: unknown, path = '$'): void {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path} must be a finite number`)
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertStrictJsonValue(value[i], `${path}[${i}]`)
    }
    return
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assert.notEqual(v, undefined, `${path}.${k} must not be undefined`)
      assertStrictJsonValue(v, `${path}.${k}`)
    }
    return
  }
  assert.fail(`${path} has non-JSON type ${typeof value}`)
}

interface FakeFleetFixtures {
  atlasVersion117?: number
  atlasStatus117?: string
  atlasVersion201?: number
  atlasStatus201?: string
  allowDirectWrites?: boolean
  orchestrationSendError?: string
  createdTitles?: string[]
  pluginListKey?: string
}

function makeFakeCli(fixtures: FakeFleetFixtures = {}) {
  const calls: string[][] = []
  const cli: OrcaCliRunner = {
    async runJson(args) {
      calls.push([...args])

      if (args[0] === 'bot' && args[1] === 'list') {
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
        if (fixtures.orchestrationSendError) {
          return errEnv('invalid_argument', fixtures.orchestrationSendError)
        }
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

      if (args[0] === 'bot' && args[1] === 'chats') {
        return okEnv({ chats: [{ id: 'chat-a', kind: 'home', title: 'Home' }] })
      }

      return errEnv('not_found', `Unexpected CLI call: ${args.join(' ')}`)
    }
  }
  return { cli, calls }
}

describe('CLI helpers', () => {
  test('cleanCliEnv strips ORCA_SESSION_ID, ORCA_BOT_ID, ORCA_CHAT_ID, and ORCA_TERMINAL_HANDLE', () => {
    const cleaned = cleanCliEnv({
      PATH: '/usr/bin',
      ORCA_SESSION_ID: 's1',
      ORCA_BOT_ID: 'b1',
      ORCA_CHAT_ID: 'c1',
      ORCA_TERMINAL_HANDLE: 'term_1',
      HOME: '/tmp/test-home'
    })
    assert.equal(cleaned.PATH, '/usr/bin')
    assert.equal(cleaned.HOME, '/tmp/test-home')
    assert.equal('ORCA_SESSION_ID' in cleaned, false)
    assert.equal('ORCA_BOT_ID' in cleaned, false)
    assert.equal('ORCA_CHAT_ID' in cleaned, false)
    assert.equal('ORCA_TERMINAL_HANDLE' in cleaned, false)
  })

  test('withEnvironmentArgs appends --environment before --json only when non-empty', () => {
    assert.deepEqual(withEnvironmentArgs(['bot', 'list', '--json'], ''), ['bot', 'list', '--json'])
    assert.deepEqual(withEnvironmentArgs(['bot', 'list', '--json'], '   '), [
      'bot',
      'list',
      '--json'
    ])
    assert.deepEqual(withEnvironmentArgs(['bot', 'list', '--json'], '  studio-host  '), [
      'bot',
      'list',
      '--environment',
      'studio-host',
      '--json'
    ])
  })

  test('toStrictJsonValue strips undefined keys recursively and normalizes non-finite numbers', () => {
    const cleaned = toStrictJsonValue({
      ok: true,
      missing: undefined,
      nested: { a: 1, b: undefined, c: Number.NaN, d: Number.POSITIVE_INFINITY },
      list: [1, undefined, { keep: 'yes', drop: undefined }]
    })
    assertStrictJsonValue(cleaned)
    assert.deepEqual(cleaned, {
      ok: true,
      nested: { a: 1, c: null, d: null },
      list: [1, null, { keep: 'yes' }]
    })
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

  test('openBoard picks deepest local workspace, calls workspace.open before editor.open, and re-queries after plugin open fallback', async () => {
    const fake = makeFakeCli({ pluginListKey: 'local.fleet-kanban' })
    let ensuredPath = ''
    const host = mockHost({
      settings: { orcaEnvironment: 'remote-studio' },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-home',
              kind: 'folder',
              name: 'test-home',
              path: '/tmp/test-home',
              branch: null,
              hostId: 'local'
            },
            {
              id: 'ws-orca',
              kind: 'folder',
              name: '.orca',
              path: '/tmp/test-home/.orca',
              branch: null,
              hostId: 'local'
            },
            {
              id: 'ws-remote',
              kind: 'folder',
              name: '.orca',
              path: '/tmp/test-home/.orca',
              branch: null,
              hostId: 'ssh:remote'
            }
          ],
          truncated: false
        },
        'workspace.open': { opened: true },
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

    // workspace.open MUST be called BEFORE editor.open for the deepest local workspace (ws-orca, not ws-home or ws-remote)
    const openMethods = host.calls
      .filter((c) => c.method === 'workspace.open' || c.method === 'editor.open')
      .map((c) => c.method)
    assert.deepEqual(openMethods, ['workspace.open', 'editor.open'])
    assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-orca' }])
    assert.deepEqual(host.callsOf('editor.open'), [
      { workspaceId: 'ws-orca', path: 'fleet-kanban.orcaboard' }
    ])
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()

    // Fallback path when no workspace matches initially: runs local `plugin open` (NEVER with --environment),
    // re-queries `workspace.list`, then calls `workspace.open` BEFORE `editor.open`.
    let listCalls = 0
    const fallbackHost = mockHost({
      settings: { orcaEnvironment: 'remote-studio' },
      results: {
        'workspace.list': () => {
          listCalls += 1
          if (listCalls === 1) {
            return { workspaces: [], truncated: false }
          }
          return {
            workspaces: [
              {
                id: 'ws-orca-new',
                kind: 'folder',
                name: '.orca',
                path: '/tmp/test-home/.orca',
                branch: null,
                hostId: null
              }
            ],
            truncated: false
          }
        },
        'workspace.open': { opened: true },
        'editor.open': { opened: true }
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
    assertStrictJsonValue(fbRes)
    assert.equal(fbRes.opened, true)
    assert.equal(fbRes.method, 'plugin.open')

    const pluginOpenCall = fake.calls.find((c) => c[0] === 'plugin' && c[1] === 'open')
    assert.ok(pluginOpenCall)
    assert.equal(pluginOpenCall.includes('--environment'), false)
    const pluginListCall = fake.calls.find((c) => c[0] === 'plugin' && c[1] === 'list')
    assert.ok(pluginListCall)
    assert.equal(pluginListCall.includes('--environment'), false)

    assert.equal(listCalls, 2)
    const fbOpenMethods = fallbackHost.calls
      .filter((c) => c.method === 'workspace.open' || c.method === 'editor.open')
      .map((c) => c.method)
    assert.deepEqual(fbOpenMethods, ['workspace.open', 'editor.open'])
    assert.deepEqual(fallbackHost.callsOf('workspace.open'), [{ workspaceId: 'ws-orca-new' }])
    assert.deepEqual(fallbackHost.callsOf('editor.open'), [
      { workspaceId: 'ws-orca-new', path: 'fleet-kanban.orcaboard' }
    ])
    assert.deepEqual(fbWorker.refusals, [])
    await fbWorker.deactivate()
  })

  test('propagates orcaEnvironment to all bot/item/chat CLI calls when set, omits when blank, and never passes to local plugin open', async () => {
    // 1. Blank setting -> zero --environment flags
    const localFake = makeFakeCli({ allowDirectWrites: true })
    const localHost = mockHost({
      settings: { orcaEnvironment: '   ' },
      results: { 'statusBar.update': { ok: true } }
    })
    let localCtrl: ReturnType<typeof createFleetWorker> | undefined
    const localWorker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          localCtrl = createFleetWorker(orca, {
            cli: localFake.cli,
            now: () => NOW,
            enablePolling: false
          })
        },
        deactivate() {
          localCtrl?.dispose()
        }
      },
      { host: localHost }
    )
    const localBoard = await localWorker.request('fleet.getBoardState')
    assert.equal(localBoard.environment, null)
    assert.ok(localFake.calls.length > 0)
    assert.equal(
      localFake.calls.some((c) => c.includes('--environment')),
      false
    )
    await localWorker.deactivate()

    // 2. Non-empty setting -> every bot/item/chat/orchestration call carries --environment <name>
    const remoteFake = makeFakeCli({ allowDirectWrites: true })
    const remoteHost = mockHost({
      settings: { orcaEnvironment: '  studio-host  ' },
      results: {
        'statusBar.update': { ok: true },
        'workspace.list': { workspaces: [], truncated: false }
      }
    })
    let remoteCtrl: ReturnType<typeof createFleetWorker> | undefined
    const remoteWorker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          remoteCtrl = createFleetWorker(orca, {
            cli: remoteFake.cli,
            boardFilePath: '/tmp/test-home/.orca/fleet-kanban.orcaboard',
            ensureBoardFile: async () => {},
            now: () => NOW,
            enablePolling: false
          })
        },
        deactivate() {
          remoteCtrl?.dispose()
        }
      },
      { host: remoteHost }
    )

    const remoteBoard = await remoteWorker.request('fleet.getBoardState')
    assert.equal(remoteBoard.environment, 'studio-host')
    const sbCalls = remoteHost.callsOf('statusBar.update') as Array<{ tooltip: string }>
    assert.ok(sbCalls[0]?.tooltip.includes('Env: studio-host'))

    await remoteWorker.request('fleet.answerNeedsYou', {
      number: 117,
      uid: 'uid-117',
      botName: 'Atlas',
      title: 'Pick deployment window',
      expectedVersion: 3,
      answer: 'Deploy now'
    })
    await remoteWorker.request('fleet.openBotChat', { botName: 'Atlas' })
    await remoteWorker.request('fleet.openBoard')

    const botAndOrchCalls = remoteFake.calls.filter(
      (c) => c[0] === 'bot' || c[0] === 'orchestration'
    )
    assert.ok(botAndOrchCalls.length >= 6)
    for (const call of botAndOrchCalls) {
      const idx = call.indexOf('--environment')
      assert.ok(idx >= 0, `Expected --environment in ${call.join(' ')}`)
      assert.equal(call[idx + 1], 'studio-host')
    }

    const localPluginCalls = remoteFake.calls.filter((c) => c[0] === 'plugin')
    assert.ok(localPluginCalls.length >= 2)
    for (const call of localPluginCalls) {
      assert.equal(
        call.includes('--environment'),
        false,
        `Local plugin call must not include --environment: ${call.join(' ')}`
      )
    }

    assert.deepEqual(remoteWorker.refusals, [])
    await remoteWorker.deactivate()
  })

  test('live-updates orcaEnvironment when settings change via orca.settings.onDidChange', async () => {
    const fake = makeFakeCli()
    const host = mockHost({
      settings: { orcaEnvironment: '' },
      results: { 'statusBar.update': { ok: true } }
    })
    let workerApi: OrcaWorkerApi | undefined
    let controller: ReturnType<typeof createFleetWorker> | undefined
    const worker = await mountWorker(
      {
        default(orca: OrcaWorkerApi) {
          workerApi = orca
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

    const initial = await worker.request('fleet.getBoardState')
    assert.equal(initial.environment, null)

    const callsBefore = fake.calls.length
    await workerApi!.settings.set('orcaEnvironment', 'paired-studio')
    // Allow async onDidChange refresh to settle
    await new Promise((resolve) => setTimeout(resolve, 20))

    const updated = await worker.request('fleet.getBoardState', { forceRefresh: false })
    assert.equal(updated.environment, 'paired-studio')
    const newBotCalls = fake.calls.slice(callsBefore).filter((c) => c[0] === 'bot')
    assert.ok(newBotCalls.length > 0)
    for (const call of newBotCalls) {
      const idx = call.indexOf('--environment')
      assert.ok(idx >= 0, `Expected --environment after settings change in ${call.join(' ')}`)
      assert.equal(call[idx + 1], 'paired-studio')
    }

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('every fleet.* RPC handler returns strictly valid JSON with no undefined keys', async () => {
    const fake = makeFakeCli()
    const host = mockHost({
      results: {
        'statusBar.update': { ok: true },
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
        'workspace.open': { opened: true },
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
            ensureBoardFile: async () => {},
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

    assertStrictJsonValue(await worker.request('fleet.getBoardState'))
    assertStrictJsonValue(await worker.request('fleet.refresh'))
    assertStrictJsonValue(
      await worker.request('fleet.moveItem', {
        number: 186,
        uid: 'uid-186',
        botName: 'Atlas',
        expectedVersion: 2,
        toStatus: 'done'
      })
    )
    assertStrictJsonValue(
      await worker.request('fleet.runPlannedItem', {
        number: 201,
        uid: 'uid-201',
        botName: 'Atlas',
        title: 'Write release announcement',
        expectedVersion: 1
      })
    )
    assertStrictJsonValue(
      await worker.request('fleet.answerNeedsYou', {
        number: 117,
        uid: 'uid-117',
        botName: 'Atlas',
        title: 'Pick deployment window',
        expectedVersion: 3,
        answer: 'Deploy now'
      })
    )
    assertStrictJsonValue(
      await worker.request('fleet.createPlannedItem', {
        botName: 'Atlas',
        title: 'Audit metrics'
      })
    )
    const added = await worker.request('fleet.addSubtask', { uid: 'uid-186', text: 'Verify JSON' })
    assertStrictJsonValue(added)
    assertStrictJsonValue(
      await worker.request('fleet.toggleSubtask', { uid: 'uid-186', subtaskId: added.subtasks[0].id })
    )
    assertStrictJsonValue(
      await worker.request('fleet.deleteSubtask', { uid: 'uid-186', subtaskId: added.subtasks[0].id })
    )
    assertStrictJsonValue(await worker.request('fleet.openBoard'))
    assertStrictJsonValue(await worker.request('fleet.openBotChat', { botName: 'Atlas', chatId: 'chat-a' }))

    for (const post of worker.posts) {
      assertStrictJsonValue(post.payload)
    }
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('standalone worker never spoofs --from and returns clean Open Chat fallback on terminal-handle errors', async () => {
    const fake = makeFakeCli({
      orchestrationSendError: 'Cannot determine sender: pass --from or set ORCA_TERMINAL_HANDLE'
    })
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
    const ans = await worker.request('fleet.answerNeedsYou', {
      number: 117,
      uid: 'uid-117',
      botName: 'Atlas',
      title: 'Pick deployment window',
      expectedVersion: 3,
      answer: 'Deploy now'
    })
    assertStrictJsonValue(ans)
    assert.equal(ans.ok, false)
    assert.equal(ans.mode, 'chat_required')
    assert.equal(ans.requiresChat, true)
    assert.equal(ans.botName, 'Atlas')
    assert.equal(ans.chatId, 'chat-a')
    assert.equal(ans.chatOpened, true)
    assert.equal(ans.message.includes('ORCA_TERMINAL_HANDLE'), false)
    assert.ok(ans.message.includes('Open Chat'))

    // Automatically focused the bot's chat via `bot chats open --focus`
    assert.ok(
      fake.calls.some(
        (c) =>
          c[0] === 'bot' &&
          c[1] === 'chats' &&
          c[2] === 'open' &&
          c[3] === 'chat-a' &&
          c.includes('--focus')
      )
    )

    // Never spoof --from on any orchestration call
    for (const call of fake.calls.filter((c) => c[0] === 'orchestration')) {
      assert.equal(call.includes('--from'), false)
    }

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('openBotChat matches bot folder via bot.json/id, calls workspace.open before bot chats open --focus, and picks home:true chat', async () => {
    const tempBotsRoot = await mkdtemp(join(tmpdir(), 'fleet-kanban-bots-'))
    try {
      const customDir = join(tempBotsRoot, 'alt-slug-dir')
      await mkdir(customDir, { recursive: true })
      await writeFile(
        join(customDir, 'bot.json'),
        JSON.stringify({ id: 'bot-atlas', name: 'Atlas', agent: 'antigravity' }),
        'utf8'
      )

      const resolvedDir = await findBotHomeDir(tempBotsRoot, {
        botName: 'Atlas',
        botId: 'bot-atlas'
      })
      assert.equal(resolvedDir, customDir)

      // selectBotHomeChatId prefers open `home: true` over closed or non-home chats
      assert.equal(
        selectBotHomeChatId([
          { id: 'chat-task-1', title: 'Task run', home: false, closed: false },
          { id: 'chat-home-real', title: 'Home', home: true, closed: false }
        ]),
        'chat-home-real'
      )

      // findBotWorkspaceId matches by exact path OR folder:<botId>
      assert.equal(
        findBotWorkspaceId(
          [
            {
              id: 'folder:other',
              kind: 'folder',
              name: 'other',
              path: '/tmp/other',
              hostId: 'local'
            },
            {
              id: 'folder:bot-atlas',
              kind: 'folder',
              name: 'alt-slug-dir',
              path: customDir,
              hostId: 'local'
            }
          ],
          { botName: 'Atlas', botId: 'bot-atlas', botHomeDir: resolvedDir, botsRootDir: tempBotsRoot }
        ),
        'folder:bot-atlas'
      )

      const timeline: string[] = []
      const cli: OrcaCliRunner = {
        async runJson(args) {
          if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
            timeline.push(`cli:chats-open:${args[3]}`)
            if (args[3] === 'chat-stale') {
              return errEnv('not_found', 'Chat not found')
            }
            return okEnv({ opened: true })
          }
          if (args[0] === 'bot' && args[1] === 'chats') {
            timeline.push('cli:chats-list')
            return okEnv({
              chats: [
                { id: 'chat-bg', title: 'Background run', home: false, closed: false },
                { id: 'chat-home-1', title: 'Home', home: true, closed: false }
              ]
            })
          }
          return makeFakeCli().cli.runJson(args)
        }
      }

      const host = mockHost({
        results: {
          'statusBar.update': { ok: true },
          'workspace.list': {
            workspaces: [
              {
                id: 'folder:bot-atlas-ws',
                kind: 'folder',
                name: 'alt-slug-dir',
                path: customDir,
                branch: null,
                hostId: 'local'
              }
            ],
            truncated: false
          },
          'workspace.open': (params: { workspaceId: string }) => {
            timeline.push(`host:workspace.open:${params.workspaceId}`)
            return { opened: true }
          }
        }
      })

      let controller: ReturnType<typeof createFleetWorker> | undefined
      const worker = await mountWorker(
        {
          default(orca: OrcaWorkerApi) {
            controller = createFleetWorker(orca, {
              cli,
              botsRootDir: tempBotsRoot,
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

      // 1. Omitted chatId resolves home:true chat AND opens workspace BEFORE `bot chats open --focus`
      const openRes = await worker.request('fleet.openBotChat', {
        botName: 'Atlas',
        botId: 'bot-atlas'
      })
      assertStrictJsonValue(openRes)
      assert.equal(openRes.opened, true)
      assert.equal(openRes.workspaceId, 'folder:bot-atlas-ws')
      assert.equal(openRes.chatId, 'chat-home-1')
      assert.deepEqual(timeline, [
        'host:workspace.open:folder:bot-atlas-ws',
        'cli:chats-list',
        'cli:chats-open:chat-home-1'
      ])

      // 2. Stale chatId automatically falls back to Home Chat
      timeline.length = 0
      const retryRes = await worker.request('fleet.openBotChat', {
        botName: 'Atlas',
        botId: 'bot-atlas',
        chatId: 'chat-stale'
      })
      assertStrictJsonValue(retryRes)
      assert.equal(retryRes.opened, true)
      assert.equal(retryRes.chatId, 'chat-home-1')
      assert.deepEqual(timeline, [
        'host:workspace.open:folder:bot-atlas-ws',
        'cli:chats-open:chat-stale',
        'cli:chats-list',
        'cli:chats-open:chat-home-1'
      ])

      assert.deepEqual(worker.refusals, [])
      await worker.deactivate()
    } finally {
      await rm(tempBotsRoot, { recursive: true, force: true })
    }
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
