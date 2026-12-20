// Trusted Node worker for Orca Fleet Kanban: CLI aggregation, live write actions, subtasks, and status bar.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import {
  appendActionQueueRequest,
  AutomationTriggerCoalescer,
  DEFAULT_ACTION_QUEUE_DIR,
  extractAutomationRunId,
  findRecentDuplicateRequest,
  generateRequestId,
  readActionQueueConfig,
  readActionQueueSnapshot,
  resolveItemDispatchState,
  TRIGGER_COALESCE_MS,
  type ActionQueueConfig,
  type ActionQueueKind,
  type ActionQueueRequest,
  type ActionQueueSnapshot,
  type SshExecRunner
} from './action-queue.ts'
import { DEFAULT_BOARD_DOC } from './board-sync.ts'
import {
  buildBoardState,
  findOpenLinkedWork,
  formatStatusBarDisplay,
  fromCliStatus,
  parseBotItemListResult,
  parseBotListResult,
  parseWorkListResult,
  type RawItemRecord,
  type RawItemShowResult
} from './fleet-model.ts'
import {
  buildAnswerNeedsYouHandoff,
  buildCreateItemHandoff,
  buildMoveItemHandoff,
  buildRunPlannedHandoff,
  createProcessOrcaCli,
  extractHandoffMessageId,
  isBotChatOnlyWriteError,
  isStandaloneActionNotPermittedError,
  withEnvironmentArgs,
  type CliEnvelope,
  type OrcaCliRunner
} from './orca-cli.ts'
import type {
  ActionResult,
  ActiveWorker,
  AnswerNeedsYouInput,
  BoardState,
  CreateItemResult,
  CreatePlannedItemInput,
  KanbanItem,
  MoveItemInput,
  MoveItemResult,
  OpenBoardResult,
  OpenBotChatResult,
  PendingAction,
  PendingCreatedItem,
  RunPlannedItemInput,
  Subtask
} from './protocol.ts'

const STORAGE_SUBTASKS = 'subtasks.v1'
const STORAGE_PENDING_ACTIONS = 'pendingActions.v1'
const STORAGE_PENDING_CREATIONS = 'pendingCreations.v1'
const SETTING_ORCA_ENVIRONMENT = 'orcaEnvironment'
const STATUS_BAR_ID = 'fleet-kanban-status'
const OPEN_BOARD_COMMAND = 'orca-fleet-kanban.openBoard'
const DEFAULT_PLUGIN_KEY = 'local.fleet-kanban'

export interface FleetWorkerDeps {
  cli?: OrcaCliRunner
  boardFilePath?: string
  botsRootDir?: string
  actionQueueDir?: string
  sshRunner?: SshExecRunner
  triggerCoalesceMs?: number
  ensureBoardFile?: (path: string) => Promise<void>
  now?: () => number
  enablePolling?: boolean
  pollIntervalMs?: number
  initialPollDelayMs?: number
}

interface TimerHandle {
  unref?: () => void
}

async function defaultEnsureBoardFile(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  try {
    await stat(filePath)
  } catch {
    await writeFile(filePath, `${JSON.stringify(DEFAULT_BOARD_DOC, null, 2)}\n`, 'utf8')
  }
}

function asSubtasksMap(raw: JsonValue | null): Record<string, Subtask[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, Subtask[]> = {}
  for (const [uid, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue
    out[uid] = list
      .filter((entry): entry is Record<string, JsonValue> => Boolean(entry && typeof entry === 'object' && !Array.isArray(entry)))
      .map((entry) => ({
        id: typeof entry.id === 'string' ? entry.id : `st-${Math.random().toString(36).slice(2, 9)}`,
        text: typeof entry.text === 'string' ? entry.text : '',
        done: Boolean(entry.done),
        createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0
      }))
      .filter((entry) => entry.text.length > 0)
  }
  return out
}

/**
 * Recursively coerces any value into strict JSON (stripping `undefined`, functions, and symbols
 * from object keys and normalizing non-finite numbers to `null`) so Orca's RPC bridge never rejects
 * a handler result with "answered with a non-JSON value".
 */
export function toStrictJsonValue(value: unknown): JsonValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (Array.isArray(value)) {
    return value.map((item) => toStrictJsonValue(item))
  }
  if (typeof value === 'object') {
    const out: Record<string, JsonValue> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined || typeof val === 'function' || typeof val === 'symbol') {
        continue
      }
      out[key] = toStrictJsonValue(val)
    }
    return out
  }
  return null
}

function toPlainJson<T>(value: T): T {
  return toStrictJsonValue(value) as unknown as T
}

function normalizeEnvironmentSetting(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

function asPendingActionsMap(raw: JsonValue | null): Record<string, PendingAction> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, PendingAction> = {}
  for (const [uid, val] of Object.entries(raw)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue
    const rec = val as Record<string, JsonValue>
    const kind = rec.kind === 'answer' || rec.kind === 'run' ? rec.kind : 'move'
    const entry: PendingAction = {
      kind,
      sentAt: typeof rec.sentAt === 'number' ? rec.sentAt : 0,
      baseVersion: typeof rec.baseVersion === 'number' ? rec.baseVersion : 0,
      messageId: typeof rec.messageId === 'string' ? rec.messageId : null
    }
    if (typeof rec.targetStatus === 'string') {
      entry.targetStatus = fromCliStatus(rec.targetStatus)
    }
    if (typeof rec.note === 'string') {
      entry.note = rec.note
    }
    out[uid] = entry
  }
  return out
}

function asPendingCreationsList(raw: JsonValue | null): PendingCreatedItem[] {
  if (!Array.isArray(raw)) return []
  const out: PendingCreatedItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, JsonValue>
    if (typeof rec.botName !== 'string' || typeof rec.title !== 'string') continue
    const item: PendingCreatedItem = {
      id: typeof rec.id === 'string' ? rec.id : `pc-${Math.random().toString(36).slice(2, 9)}`,
      botName: rec.botName,
      title: rec.title,
      runImmediately: Boolean(rec.runImmediately),
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : 0,
      messageId: typeof rec.messageId === 'string' ? rec.messageId : null
    }
    if (typeof rec.description === 'string') item.description = rec.description
    if (typeof rec.doneMeans === 'string') item.doneMeans = rec.doneMeans
    out.push(item)
  }
  return out
}

function isPathInsideWorkspace(workspacePath: string, filePath: string): boolean {
  const ws = resolve(workspacePath)
  const target = resolve(filePath)
  return target === ws || target.startsWith(`${ws}/`) || target.startsWith(`${ws}\\`)
}

function findDeepestLocalWorkspace(
  workspaces: ReadonlyArray<{ id: string; path: string; hostId: string | null }>,
  filePath: string
): { id: string; relPath: string } | null {
  let best: { id: string; relPath: string; rootLen: number } | null = null
  const resolvedTarget = resolve(filePath)
  for (const ws of workspaces) {
    if (ws.hostId !== null && ws.hostId !== 'local') continue
    if (!isPathInsideWorkspace(ws.path, resolvedTarget)) continue
    const resolvedRoot = resolve(ws.path)
    const relPath = relative(resolvedRoot, resolvedTarget).replace(/\\/g, '/')
    if (!relPath || relPath.startsWith('..')) continue
    if (!best || resolvedRoot.length > best.rootLen) {
      best = { id: ws.id, relPath, rootLen: resolvedRoot.length }
    }
  }
  return best ? { id: best.id, relPath: best.relPath } : null
}

function slugifyBotName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export async function findBotHomeDir(
  botsRootDir: string,
  target: { botName: string; botId?: string | null }
): Promise<string | null> {
  const normalizedName = target.botName.trim().toLowerCase()
  const normalizedId = (target.botId ?? '').trim()
  const slug = slugifyBotName(target.botName)
  let entries: Array<{ name: string; isDirectory(): boolean }>
  try {
    entries = await readdir(botsRootDir, { withFileTypes: true })
  } catch {
    return null
  }

  let nameMatch: string | null = null
  let dirMatch: string | null = null

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dirPath = resolve(botsRootDir, entry.name)
    const entryLower = entry.name.toLowerCase()
    if (!dirMatch && (entryLower === normalizedName || (slug && entryLower === slug))) {
      dirMatch = dirPath
    }
    try {
      const raw = await readFile(join(dirPath, 'bot.json'), 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const fileId = typeof parsed.id === 'string' ? parsed.id.trim() : ''
      const fileName = typeof parsed.name === 'string' ? parsed.name.trim().toLowerCase() : ''
      if (normalizedId && fileId && fileId === normalizedId) {
        return dirPath
      }
      if (!nameMatch && normalizedName && fileName === normalizedName) {
        nameMatch = dirPath
      }
    } catch {
      // ignore folders without valid bot.json
    }
  }

  return nameMatch ?? dirMatch
}

export function findBotWorkspaceId(
  workspaces: ReadonlyArray<{
    id: string
    kind?: string
    name?: string
    path: string
    hostId: string | null
  }>,
  target: {
    botName: string
    botId?: string | null
    botHomeDir?: string | null
    botsRootDir?: string | null
  }
): string | null {
  const localWorkspaces = workspaces.filter(
    (ws) => ws.hostId === null || ws.hostId === 'local'
  )
  const resolvedHome = target.botHomeDir ? resolve(target.botHomeDir) : null
  if (resolvedHome) {
    const byPath = localWorkspaces.find((ws) => resolve(ws.path) === resolvedHome)
    if (byPath) return byPath.id
  }

  const botId = (target.botId ?? '').trim()
  if (botId) {
    const byId = localWorkspaces.find(
      (ws) =>
        ws.id === botId ||
        ws.id === `folder:${botId}` ||
        ws.id === `bot:${botId}` ||
        ws.id.endsWith(`:${botId}`)
    )
    if (byId) return byId.id
  }

  const normalizedName = target.botName.trim().toLowerCase()
  const slug = slugifyBotName(target.botName)
  const resolvedBotsRoot = target.botsRootDir ? resolve(target.botsRootDir) : null

  if (resolvedBotsRoot) {
    const inBotsRoot = localWorkspaces.find((ws) => {
      if (!isPathInsideWorkspace(resolvedBotsRoot, ws.path)) return false
      const wsName = (ws.name ?? '').trim().toLowerCase()
      const wsDir = basename(resolve(ws.path)).toLowerCase()
      return (
        wsName === normalizedName ||
        wsDir === normalizedName ||
        (slug.length > 0 && wsDir === slug)
      )
    })
    if (inBotsRoot) return inBotsRoot.id
  }

  const byFolderName = localWorkspaces.find(
    (ws) =>
      (ws.kind === 'folder' || !ws.kind) &&
      (ws.name ?? '').trim().toLowerCase() === normalizedName
  )
  return byFolderName ? byFolderName.id : null
}

export function selectBotHomeChatId(chats: unknown): string {
  if (!Array.isArray(chats) || chats.length === 0) return ''
  const records = chats.filter(
    (c): c is Record<string, unknown> =>
      Boolean(c && typeof c === 'object' && typeof (c as Record<string, unknown>).id === 'string')
  )
  if (records.length === 0) return ''
  const isHome = (c: Record<string, unknown>) => c.home === true || c.kind === 'home'
  const isOpen = (c: Record<string, unknown>) => c.closed !== true

  const match =
    records.find((c) => isHome(c) && isOpen(c)) ??
    records.find((c) => isHome(c)) ??
    records.find((c) => isOpen(c)) ??
    records[0]
  return typeof match.id === 'string' ? match.id.trim() : ''
}

function makeHostError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string }
  err.code = code
  return err
}

export interface FleetWorkerController {
  refreshBoard(forceRefresh?: boolean): Promise<BoardState>
  openBoard(): Promise<OpenBoardResult>
  dispose(): void
}

let activeController: FleetWorkerController | null = null

export function createFleetWorker(
  orca: OrcaWorkerApi,
  deps: FleetWorkerDeps = {}
): FleetWorkerController {
  const cli = deps.cli ?? createProcessOrcaCli()
  const now = deps.now ?? (() => Date.now())
  const boardFilePath = deps.boardFilePath ?? join(homedir(), '.orca', 'fleet-kanban.orcaboard')
  const botsRootDir = deps.botsRootDir ?? join(homedir(), '.orca', 'bots')
  const actionQueueDir = deps.actionQueueDir ?? DEFAULT_ACTION_QUEUE_DIR
  const sshRunner = deps.sshRunner
  const triggerCoalesceMs = deps.triggerCoalesceMs ?? TRIGGER_COALESCE_MS
  const ensureBoardFile = deps.ensureBoardFile ?? defaultEnsureBoardFile
  const pollIntervalMs = deps.pollIntervalMs ?? 20_000
  const initialPollDelayMs = deps.initialPollDelayMs ?? 600

  let lastBoardState: BoardState | null = null
  let inFlightRefresh: Promise<BoardState> | null = null
  let lastStatusSignature = ''
  let disposed = false
  let initTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let activeEnvironment = ''
  let environmentPromise: Promise<string> | null = null
  const runIdByRequestId = new Map<string, string>()

  const triggerCoalescer = new AutomationTriggerCoalescer({
    coalesceMs: triggerCoalesceMs,
    now,
    runAutomation: async (automationId) => {
      const env = await runBotCliJson(['automations', 'run', automationId, '--json'])
      if (!env.ok) {
        return {
          ok: false,
          runId: null,
          error: env.error?.message ?? `Failed to trigger responder automation ${automationId}`
        }
      }
      return {
        ok: true,
        runId: extractAutomationRunId(env)
      }
    }
  })

  async function readConfiguredEnvironment(): Promise<string> {
    try {
      const value = await orca.settings.get(SETTING_ORCA_ENVIRONMENT)
      activeEnvironment = normalizeEnvironmentSetting(value)
    } catch {
      activeEnvironment = ''
    }
    return activeEnvironment
  }

  async function getActiveEnvironment(): Promise<string> {
    if (!environmentPromise) {
      environmentPromise = readConfiguredEnvironment()
    }
    return environmentPromise
  }

  async function runBotCliJson(
    args: readonly string[],
    options?: { timeoutMs?: number }
  ): Promise<CliEnvelope> {
    const envName = await getActiveEnvironment()
    return cli.runJson(withEnvironmentArgs(args, envName), options)
  }

  async function updateStatusBar(board: BoardState): Promise<void> {
    if (disposed || !orca.host.has('statusBar.update')) return
    const display = formatStatusBarDisplay(board.summary, board.environment)
    const sig = `${display.text}|${display.tone}|${display.tooltip}`
    if (sig === lastStatusSignature) return
    lastStatusSignature = sig
    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        text: display.text,
        icon: 'blocks',
        tone: display.tone,
        tooltip: display.tooltip,
        visible: true
      })
    } catch (err) {
      orca.log(`statusBar.update skipped: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  function broadcastBoard(board: BoardState): void {
    if (disposed) return
    try {
      orca.panels.post('fleet.boardUpdated', toPlainJson(board))
    } catch (err) {
      orca.log(`panels.post skipped: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function readSubtasksMap(): Promise<Record<string, Subtask[]>> {
    return asSubtasksMap(await orca.storage.get(STORAGE_SUBTASKS))
  }

  async function writeSubtasksMap(map: Record<string, Subtask[]>): Promise<void> {
    await orca.storage.set(STORAGE_SUBTASKS, toPlainJson(map) as unknown as JsonValue)
  }

  async function readPendingActions(): Promise<Record<string, PendingAction>> {
    return asPendingActionsMap(await orca.storage.get(STORAGE_PENDING_ACTIONS))
  }

  async function writePendingActions(map: Record<string, PendingAction>): Promise<void> {
    await orca.storage.set(STORAGE_PENDING_ACTIONS, toPlainJson(map) as unknown as JsonValue)
  }

  async function readPendingCreations(): Promise<PendingCreatedItem[]> {
    return asPendingCreationsList(await orca.storage.get(STORAGE_PENDING_CREATIONS))
  }

  async function writePendingCreations(list: PendingCreatedItem[]): Promise<void> {
    await orca.storage.set(STORAGE_PENDING_CREATIONS, toPlainJson(list) as unknown as JsonValue)
  }

  async function aggregateBoardState(): Promise<BoardState> {
    const envName = await getActiveEnvironment()
    const warnings: string[] = []
    const botsEnv = await runBotCliJson(['bot', 'list', '--json'])
    if (!botsEnv.ok) {
      warnings.push(`Failed to list bots: ${botsEnv.error?.message ?? 'unknown error'}`)
    }
    const bots = botsEnv.ok ? parseBotListResult(botsEnv.result) : []

    const rawItemsByBot: Record<string, RawItemRecord[]> = {}
    const workByBot: Record<string, ActiveWorker[]> = {}

    await Promise.all(
      bots.map(async (bot) => {
        const [itemsEnv, workEnv] = await Promise.all([
          runBotCliJson(['bot', 'item', 'list', '--bot', bot.name, '--all', '--limit', '50', '--json']),
          runBotCliJson(['bot', 'work', 'list', '--bot', bot.name, '--json'])
        ])

        if (itemsEnv.ok) {
          rawItemsByBot[bot.name] = parseBotItemListResult(itemsEnv.result)
        } else {
          rawItemsByBot[bot.name] = []
          warnings.push(`Items unavailable for ${bot.name}: ${itemsEnv.error?.message ?? 'error'}`)
        }

        if (workEnv.ok) {
          workByBot[bot.name] = parseWorkListResult(workEnv.result, bot.name)
        } else {
          workByBot[bot.name] = []
        }
      })
    )

    // Fetch full details (`orca bot item show <n> --json`) for every open needs_you item.
    const needsYouNumbers = new Set<number>()
    for (const rawList of Object.values(rawItemsByBot)) {
      for (const rawItem of rawList) {
        if (fromCliStatus(rawItem.status) === 'needs_you') {
          needsYouNumbers.add(rawItem.number)
        }
      }
    }

    const showDetailsByNumber: Record<number, RawItemShowResult> = {}
    await Promise.all(
      Array.from(needsYouNumbers).map(async (num) => {
        const showEnv = await runBotCliJson(['bot', 'item', 'show', String(num), '--json'])
        if (showEnv.ok && showEnv.result && typeof showEnv.result === 'object') {
          showDetailsByNumber[num] = showEnv.result as RawItemShowResult
        }
      })
    )

    const [subtasksByUid, pendingActions, pendingCreations, queueSnapshot] = await Promise.all([
      readSubtasksMap(),
      readPendingActions(),
      readPendingCreations(),
      (async (): Promise<ActionQueueSnapshot | null> => {
        try {
          const cfg = await readActionQueueConfig(actionQueueDir)
          if (!cfg.responderAutomationId && !cfg.remoteHost) {
            return await readActionQueueSnapshot({ queueDir: actionQueueDir })
          }
          return await readActionQueueSnapshot({
            queueDir: actionQueueDir,
            remoteHost: cfg.remoteHost,
            sshRunner
          })
        } catch (err) {
          orca.log(
            `action queue read skipped: ${err instanceof Error ? err.message : String(err)}`
          )
          return null
        }
      })()
    ])

    const currentNow = now()
    const { board, reconciledPendingActions, reconciledPendingCreations } = buildBoardState({
      bots,
      rawItemsByBot,
      showDetailsByNumber,
      workByBot,
      subtasksByUid,
      pendingActions,
      pendingCreations,
      warnings,
      environment: envName || null,
      now: currentNow
    })

    if (queueSnapshot) {
      for (const item of board.items) {
        const dispatchState = resolveItemDispatchState(item, queueSnapshot, currentNow)
        if (dispatchState) {
          const knownRunId = runIdByRequestId.get(dispatchState.requestId) ?? null
          item.dispatchState = knownRunId ? { ...dispatchState, runId: knownRunId } : dispatchState
        } else {
          item.dispatchState = null
        }
      }
    }

    // Persist reconciled optimistic state if entries cleared.
    if (Object.keys(reconciledPendingActions).length !== Object.keys(pendingActions).length) {
      await writePendingActions(reconciledPendingActions)
    }
    if (reconciledPendingCreations.length !== pendingCreations.length) {
      await writePendingCreations(reconciledPendingCreations)
    }

    const cleanBoard = toPlainJson(board)
    lastBoardState = cleanBoard
    await updateStatusBar(cleanBoard)
    return cleanBoard
  }

  async function refreshBoard(forceRefresh = true): Promise<BoardState> {
    if (!forceRefresh && lastBoardState) {
      return lastBoardState
    }
    if (!inFlightRefresh) {
      inFlightRefresh = aggregateBoardState().finally(() => {
        inFlightRefresh = null
      })
    }
    return inFlightRefresh
  }

  async function handleBackgroundRefresh(): Promise<BoardState> {
    const board = await refreshBoard(true)
    broadcastBoard(board)
    return board
  }

  async function resolveCurrentItem(number: number, uid: string): Promise<KanbanItem | null> {
    const existing = lastBoardState?.items.find((item) => item.uid === uid || item.number === number)
    if (existing) return existing
    const board = await refreshBoard(true)
    return board.items.find((item) => item.uid === uid || item.number === number) ?? null
  }

  async function sendHandoffToBot(params: {
    botName: string
    itemNumber?: number
    subject: string
    body: string
  }): Promise<{ ok: boolean; messageId: string | null; error?: string }> {
    // Never pass or spoof `--from` from a standalone worker (no ORCA_TERMINAL_HANDLE).
    const args = ['orchestration', 'send', '--to', `bot:${params.botName}`, '--type', 'handoff']
    if (typeof params.itemNumber === 'number') {
      args.push('--item', String(params.itemNumber))
    }
    args.push('--subject', params.subject, '--body', params.body, '--json')
    const env = await runBotCliJson(args)
    if (!env.ok) {
      return {
        ok: false,
        messageId: null,
        error: env.error?.message ?? 'Failed to send handoff to bot'
      }
    }
    return {
      ok: true,
      messageId: extractHandoffMessageId(env)
    }
  }

  function formatDispatchedMessage(
    kind: ActionQueueKind,
    botName: string,
    itemNumber: number,
    deduped: boolean
  ): string {
    const prefix = deduped ? 'Already queued → Dispatched' : 'Queued → Dispatched'
    switch (kind) {
      case 'answer':
        return `${prefix} reply to ${botName} for item #${itemNumber}.`
      case 'run':
        return `${prefix} Run to ${botName} for item #${itemNumber}.`
      case 'wake':
        return `${prefix} Wake to ${botName} for item #${itemNumber}.`
    }
  }

  async function dispatchViaActionQueue(params: {
    config: ActionQueueConfig
    kind: ActionQueueKind
    uid: string
    itemNumber: number
    botName: string
    title: string
    answer: string
    question: string
    itemVersion: number
    questionEventId?: string | null
  }): Promise<ActionResult> {
    const currentNow = now()
    const snapshot = await readActionQueueSnapshot({
      queueDir: actionQueueDir,
      remoteHost: params.config.remoteHost,
      sshRunner
    })

    const existing = findRecentDuplicateRequest(
      snapshot,
      {
        botName: params.botName,
        itemNumber: params.itemNumber,
        kind: params.kind,
        answer: params.answer,
        itemVersion: params.itemVersion
      },
      currentNow
    )

    if (existing) {
      const board = await refreshBoard(true)
      broadcastBoard(board)
      return {
        ok: true,
        mode: 'dispatched',
        dispatched: true,
        queued: true,
        deduped: true,
        requestId: existing.id,
        runId: runIdByRequestId.get(existing.id) ?? null,
        message: formatDispatchedMessage(params.kind, params.botName, params.itemNumber, true),
        board
      }
    }

    const request: ActionQueueRequest = {
      id: generateRequestId(currentNow),
      ts: currentNow,
      kind: params.kind,
      itemNumber: params.itemNumber,
      botName: params.botName,
      title: params.title,
      answer: params.answer,
      question: params.question,
      itemVersion: params.itemVersion
    }
    if (params.questionEventId) {
      request.questionEventId = params.questionEventId
    }

    await appendActionQueueRequest({
      queueDir: actionQueueDir,
      request,
      remoteHost: params.config.remoteHost,
      sshRunner
    })

    const triggerRes = await triggerCoalescer.trigger(params.config.responderAutomationId)
    if (triggerRes.runId) {
      runIdByRequestId.set(request.id, triggerRes.runId)
    }

    const board = await refreshBoard(true)
    const targetItem = board.items.find(
      (item) =>
        item.uid === params.uid ||
        (item.number === params.itemNumber &&
          item.botName.toLowerCase() === params.botName.toLowerCase())
    )
    if (targetItem && !targetItem.dispatchState) {
      targetItem.dispatchState = {
        requestId: request.id,
        kind: params.kind,
        status: 'queued',
        ts: request.ts,
        appliedAt: null,
        answer: request.answer || null,
        result: null,
        error: null,
        runId: triggerRes.runId
      }
    }
    broadcastBoard(board)

    if (!triggerRes.ok) {
      return {
        ok: false,
        mode: 'dispatched',
        dispatched: false,
        queued: true,
        requestId: request.id,
        runId: null,
        message: `Queued ${params.kind} for #${params.itemNumber}, but failed to trigger responder automation: ${triggerRes.error ?? 'unknown error'}`,
        board
      }
    }

    return {
      ok: true,
      mode: 'dispatched',
      dispatched: true,
      queued: true,
      requestId: request.id,
      runId: triggerRes.runId,
      message: formatDispatchedMessage(params.kind, params.botName, params.itemNumber, false),
      board
    }
  }

  async function handleMoveItem(input: MoveItemInput): Promise<MoveItemResult> {
    if (!input || typeof input.number !== 'number' || !input.botName || !input.toStatus) {
      throw makeHostError('invalid_params', 'number, botName, and toStatus are required')
    }

    const targetStatus = fromCliStatus(input.toStatus)
    const currentForWake =
      input.toStatus === 'in-progress'
        ? lastBoardState?.items.find((item) => item.uid === input.uid || item.number === input.number)
        : undefined
    if (input.toStatus === 'in-progress' && (input.wake || currentForWake?.status === 'waiting')) {
      const queueConfig = await readActionQueueConfig(actionQueueDir)
      if (queueConfig.responderAutomationId) {
        return dispatchViaActionQueue({
          config: queueConfig,
          kind: 'wake',
          uid: input.uid,
          itemNumber: input.number,
          botName: input.botName,
          title: currentForWake?.title ?? `Item #${input.number}`,
          answer: input.note?.trim() ?? '',
          question: currentForWake?.waitingNote ?? '',
          itemVersion: input.expectedVersion
        })
      }
    }
    if (targetStatus === 'done' && !input.force) {
      const current = await resolveCurrentItem(input.number, input.uid)
      if (current) {
        const openWork = findOpenLinkedWork(current)
        if (openWork.length > 0) {
          return {
            ok: false,
            mode: 'blocked',
            requiresForce: true,
            openWork,
            message: `Item #${input.number} still has ${openWork.length} open linked work item(s). Confirm force-close with a reason to proceed.`
          }
        }
      }
    }

    // Attempt direct CLI write first (works if host allows owner CLI writes; otherwise cleanly falls back to bot handoff).
    let directArgs: string[]
    if (input.toStatus === 'done') {
      directArgs = ['bot', 'item', 'done', String(input.number)]
      if (input.note) directArgs.push('--note', input.note)
      if (input.force) {
        directArgs.push('--force', '--reason', input.reason || 'Confirmed on Fleet Kanban')
      }
      directArgs.push('--json')
    } else if (input.toStatus === 'canceled') {
      directArgs = [
        'bot',
        'item',
        'cancel',
        String(input.number),
        '--reason',
        input.reason || 'Canceled from Fleet Kanban'
      ]
      if (input.force) directArgs.push('--force')
      directArgs.push('--json')
    } else {
      directArgs = [
        'bot',
        'item',
        'set',
        String(input.number),
        '--expected-version',
        String(input.expectedVersion),
        '--status',
        input.toStatus
      ]
      if (input.toStatus === 'waiting') {
        directArgs.push('--note', input.note || 'Paused via Fleet Kanban')
      } else if (input.note) {
        directArgs.push('--comment', input.note)
      }
      directArgs.push('--json')
    }

    const directEnv = await runBotCliJson(directArgs)
    if (directEnv.ok) {
      if (input.toStatus === 'in-progress' && input.wake) {
        const wakePayload = buildRunPlannedHandoff({
          number: input.number,
          title: `Item #${input.number}`,
          expectedVersion: input.expectedVersion
        })
        const wakeSent = await sendHandoffToBot({
          botName: input.botName,
          itemNumber: input.number,
          subject: wakePayload.subject,
          body: wakePayload.body
        })
        if (!wakeSent.ok) {
          orca.log(`wake handoff skipped after direct move: ${wakeSent.error ?? 'unavailable'}`)
        }
      }
      const board = await refreshBoard(true)
      broadcastBoard(board)
      return {
        ok: true,
        mode: 'direct',
        message: `Moved item #${input.number} to ${input.toStatus}.`,
        board
      }
    }

    // If direct `done` refused specifically because of open linked work, surface structured force confirmation!
    const errText = (directEnv.error?.message ?? '').toLowerCase()
    if (
      input.toStatus === 'done' &&
      !input.force &&
      (errText.includes('--force') || errText.includes('open') || errText.includes('linked')) &&
      !isBotChatOnlyWriteError(directEnv)
    ) {
      return {
        ok: false,
        mode: 'blocked',
        requiresForce: true,
        openWork: [
          {
            kind: 'dispatch',
            ref: `item-${input.number}`,
            label: directEnv.error?.message ?? 'Open linked work requires --force confirmation'
          }
        ],
        message: directEnv.error?.message ?? 'Open linked work requires confirmation'
      }
    }

    if (!isBotChatOnlyWriteError(directEnv)) {
      throw makeHostError(
        directEnv.error?.code === 'conflict' ? 'conflict' : 'action_failed',
        directEnv.error?.message ?? `Failed to move item #${input.number}`
      )
    }

    // Documented standalone fallback: Orca restricts direct `bot item` writes to a bot's own chat,
    // so try an owner handoff to the owning bot; if standalone orchestration is not permitted,
    // surface a clean inline Open Chat fallback instead of a raw terminal-handle error.
    const handoff = buildMoveItemHandoff({
      number: input.number,
      expectedVersion: input.expectedVersion,
      toStatus: input.toStatus,
      note: input.note,
      reason: input.reason,
      force: input.force,
      wake: input.wake
    })
    const sent = await sendHandoffToBot({
      botName: input.botName,
      itemNumber: input.number,
      subject: handoff.subject,
      body: handoff.body
    })
    if (!sent.ok) {
      if (isStandaloneActionNotPermittedError(sent.error)) {
        const current = lastBoardState?.items.find(
          (item) => item.uid === input.uid || item.number === input.number
        )
        return buildChatRequiredResult({
          botName: input.botName,
          botId: current?.botId ?? null,
          chatId: current?.chatId ?? null,
          actionLabel: `Moving item #${input.number} to ${input.toStatus}`
        })
      }
      throw makeHostError('action_failed', sent.error ?? 'Failed to wake owning bot')
    }

    const pending = await readPendingActions()
    const pendingEntry: PendingAction = {
      kind: input.wake ? 'run' : 'move',
      targetStatus,
      sentAt: now(),
      baseVersion: input.expectedVersion,
      messageId: sent.messageId
    }
    const noteText = input.note ?? input.reason
    if (noteText) pendingEntry.note = noteText
    pending[input.uid] = pendingEntry
    await writePendingActions(pending)

    const board = await refreshBoard(true)
    broadcastBoard(board)
    return {
      ok: true,
      mode: 'handoff',
      messageId: sent.messageId,
      message: `Sent transition (${input.toStatus}) to ${input.botName} for item #${input.number}.`,
      board
    }
  }

  async function handleRunPlannedItem(input: RunPlannedItemInput): Promise<ActionResult> {
    if (!input || typeof input.number !== 'number' || !input.botName) {
      throw makeHostError('invalid_params', 'number and botName are required')
    }

    const queueConfig = await readActionQueueConfig(actionQueueDir)
    if (queueConfig.responderAutomationId) {
      return dispatchViaActionQueue({
        config: queueConfig,
        kind: 'run',
        uid: input.uid,
        itemNumber: input.number,
        botName: input.botName,
        title: input.title,
        answer: '',
        question: '',
        itemVersion: input.expectedVersion
      })
    }

    // Try direct set first if permitted, then attempt wake handoff when supported.
    const directEnv = await runBotCliJson([
      'bot',
      'item',
      'set',
      String(input.number),
      '--expected-version',
      String(input.expectedVersion),
      '--status',
      'in-progress',
      '--json'
    ])
    const directWorked = directEnv.ok
    if (!directWorked && !isBotChatOnlyWriteError(directEnv)) {
      throw makeHostError(
        directEnv.error?.code === 'conflict' ? 'conflict' : 'action_failed',
        directEnv.error?.message ?? `Failed to start item #${input.number}`
      )
    }

    const handoff = buildRunPlannedHandoff({
      number: input.number,
      title: input.title,
      expectedVersion: input.expectedVersion,
      doneMeans: input.doneMeans
    })
    const sent = await sendHandoffToBot({
      botName: input.botName,
      itemNumber: input.number,
      subject: handoff.subject,
      body: handoff.body
    })
    if (!sent.ok) {
      if (directWorked && isStandaloneActionNotPermittedError(sent.error)) {
        orca.log(`run handoff skipped after direct set: ${sent.error ?? 'unavailable'}`)
        const board = await refreshBoard(true)
        broadcastBoard(board)
        return {
          ok: true,
          mode: 'direct',
          messageId: null,
          message: `Moved item #${input.number} to in-progress.`,
          board
        }
      }
      if (!directWorked && isStandaloneActionNotPermittedError(sent.error)) {
        const current = lastBoardState?.items.find(
          (item) => item.uid === input.uid || item.number === input.number
        )
        return buildChatRequiredResult({
          botName: input.botName,
          botId: current?.botId ?? null,
          chatId: current?.chatId ?? null,
          actionLabel: `Starting item #${input.number} directly`
        })
      }
      throw makeHostError('action_failed', sent.error ?? `Failed to wake ${input.botName}`)
    }

    if (!directWorked) {
      const pending = await readPendingActions()
      pending[input.uid] = {
        kind: 'run',
        targetStatus: 'in_progress',
        sentAt: now(),
        baseVersion: input.expectedVersion,
        messageId: sent.messageId
      }
      await writePendingActions(pending)
    }

    const board = await refreshBoard(true)
    broadcastBoard(board)
    return {
      ok: true,
      mode: directWorked ? 'direct' : 'handoff',
      messageId: sent.messageId,
      message: `Woke ${input.botName} to run item #${input.number}.`,
      board
    }
  }

  async function handleAnswerNeedsYou(input: AnswerNeedsYouInput): Promise<ActionResult> {
    const answer = (input?.answer ?? '').trim()
    if (!input || typeof input.number !== 'number' || !input.botName || !answer) {
      throw makeHostError('invalid_params', 'number, botName, and non-empty answer are required')
    }

    const queueConfig = await readActionQueueConfig(actionQueueDir)
    if (queueConfig.responderAutomationId) {
      const current = lastBoardState?.items.find(
        (item) => item.uid === input.uid || item.number === input.number
      )
      return dispatchViaActionQueue({
        config: queueConfig,
        kind: 'answer',
        uid: input.uid,
        itemNumber: input.number,
        botName: input.botName,
        title: input.title,
        answer,
        question:
          input.questionPrompt ??
          current?.question?.decisions[0]?.prompt ??
          current?.question?.text ??
          '',
        itemVersion: input.expectedVersion,
        questionEventId: current?.question?.eventId ?? null
      })
    }

    const directEnv = await runBotCliJson([
      'bot',
      'item',
      'set',
      String(input.number),
      '--expected-version',
      String(input.expectedVersion),
      '--status',
      'in-progress',
      '--comment',
      answer,
      '--json'
    ])
    const directWorked = directEnv.ok
    if (!directWorked && !isBotChatOnlyWriteError(directEnv)) {
      throw makeHostError(
        directEnv.error?.code === 'conflict' ? 'conflict' : 'action_failed',
        directEnv.error?.message ?? `Failed to answer item #${input.number}`
      )
    }

    const handoff = buildAnswerNeedsYouHandoff({
      number: input.number,
      title: input.title,
      expectedVersion: input.expectedVersion,
      answer,
      questionPrompt: input.questionPrompt
    })
    const sent = await sendHandoffToBot({
      botName: input.botName,
      itemNumber: input.number,
      subject: handoff.subject,
      body: handoff.body
    })
    if (!sent.ok) {
      if (directWorked && isStandaloneActionNotPermittedError(sent.error)) {
        orca.log(`answer handoff skipped after direct set: ${sent.error ?? 'unavailable'}`)
        const board = await refreshBoard(true)
        broadcastBoard(board)
        return {
          ok: true,
          mode: 'direct',
          messageId: null,
          message: `Recorded your answer on item #${input.number}.`,
          board
        }
      }
      if (!directWorked && isStandaloneActionNotPermittedError(sent.error)) {
        const current = lastBoardState?.items.find(
          (item) => item.uid === input.uid || item.number === input.number
        )
        return buildChatRequiredResult({
          botName: input.botName,
          botId: current?.botId ?? null,
          chatId: current?.chatId ?? null,
          actionLabel: `Replying to item #${input.number} directly`
        })
      }
      throw makeHostError('action_failed', sent.error ?? `Failed to deliver answer to ${input.botName}`)
    }

    if (!directWorked) {
      const pending = await readPendingActions()
      pending[input.uid] = {
        kind: 'answer',
        targetStatus: 'in_progress',
        note: answer,
        sentAt: now(),
        baseVersion: input.expectedVersion,
        messageId: sent.messageId
      }
      await writePendingActions(pending)
    }

    const board = await refreshBoard(true)
    broadcastBoard(board)
    return {
      ok: true,
      mode: directWorked ? 'direct' : 'handoff',
      messageId: sent.messageId,
      message: `Sent your answer to ${input.botName} for item #${input.number}.`,
      board
    }
  }

  async function handleCreatePlannedItem(input: CreatePlannedItemInput): Promise<CreateItemResult> {
    const botName = (input?.botName ?? '').trim()
    const title = (input?.title ?? '').trim()
    if (!botName || !title) {
      throw makeHostError('invalid_params', 'botName and title are required')
    }

    const cliStatus = input.runImmediately ? 'in-progress' : 'planned'
    const directArgs = [
      'bot',
      'item',
      'add',
      '--title',
      title,
      '--for',
      `bot:${botName}`,
      '--status',
      cliStatus
    ]
    if (input.description?.trim()) {
      directArgs.push('--description', input.description.trim())
    }
    if (input.doneMeans?.trim()) {
      directArgs.push('--done-means', input.doneMeans.trim())
    }
    directArgs.push('--json')

    const directEnv = await runBotCliJson(directArgs)
    if (directEnv.ok) {
      const board = await refreshBoard(true)
      broadcastBoard(board)
      return {
        ok: true,
        mode: 'direct',
        message: `Created ${cliStatus} item "${title}" for ${botName}.`,
        board
      }
    }

    if (!isBotChatOnlyWriteError(directEnv)) {
      throw makeHostError(
        'action_failed',
        directEnv.error?.message ?? `Failed to create item for ${botName}`
      )
    }

    const handoff = buildCreateItemHandoff({
      title,
      description: input.description?.trim() || undefined,
      doneMeans: input.doneMeans?.trim() || undefined,
      runImmediately: Boolean(input.runImmediately)
    })
    const sent = await sendHandoffToBot({
      botName,
      subject: handoff.subject,
      body: handoff.body
    })
    if (!sent.ok) {
      if (isStandaloneActionNotPermittedError(sent.error)) {
        const botRec = lastBoardState?.bots.find(
          (b) => b.name.toLowerCase() === botName.toLowerCase()
        )
        return buildChatRequiredResult({
          botName,
          botId: botRec?.id ?? null,
          chatId: null,
          actionLabel: `Creating item "${title}" directly`
        })
      }
      throw makeHostError('action_failed', sent.error ?? `Failed to send task to ${botName}`)
    }

    const pendingCreation: PendingCreatedItem = {
      id: `pc-${now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      botName,
      title,
      runImmediately: Boolean(input.runImmediately),
      createdAt: now(),
      messageId: sent.messageId
    }
    if (input.description?.trim()) pendingCreation.description = input.description.trim()
    if (input.doneMeans?.trim()) pendingCreation.doneMeans = input.doneMeans.trim()
    const existingPending = await readPendingCreations()
    existingPending.unshift(pendingCreation)
    await writePendingCreations(existingPending)

    const board = await refreshBoard(true)
    broadcastBoard(board)
    return {
      ok: true,
      mode: 'handoff',
      messageId: sent.messageId,
      pendingCreation,
      message: `Queued new ${cliStatus} task "${title}" for ${botName}.`,
      board
    }
  }

  function applySubtasksToCachedBoard(uid: string, subtasks: Subtask[]): BoardState | null {
    if (!lastBoardState) return null
    const done = subtasks.filter((s) => s.done).length
    const nextItems = lastBoardState.items.map((item) =>
      item.uid === uid
        ? {
            ...item,
            subtasks: subtasks.map((s) => ({ ...s })),
            subtaskProgress: { done, total: subtasks.length }
          }
        : item
    )
    lastBoardState = {
      ...lastBoardState,
      items: nextItems
    }
    return lastBoardState
  }

  async function handleAddSubtask(input: { uid: string; text: string }) {
    const uid = (input?.uid ?? '').trim()
    const text = (input?.text ?? '').trim()
    if (!uid || !text) {
      throw makeHostError('invalid_params', 'uid and non-empty text are required')
    }
    const map = await readSubtasksMap()
    const list = map[uid] ? [...map[uid]] : []
    list.push({
      id: `st-${now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      text,
      done: false,
      createdAt: now()
    })
    map[uid] = list
    await writeSubtasksMap(map)
    const board = applySubtasksToCachedBoard(uid, list)
    if (board) broadcastBoard(board)
    return { uid, subtasks: list, board }
  }

  async function handleToggleSubtask(input: { uid: string; subtaskId: string }) {
    const uid = (input?.uid ?? '').trim()
    const subtaskId = (input?.subtaskId ?? '').trim()
    if (!uid || !subtaskId) {
      throw makeHostError('invalid_params', 'uid and subtaskId are required')
    }
    const map = await readSubtasksMap()
    const list = (map[uid] ?? []).map((st) =>
      st.id === subtaskId ? { ...st, done: !st.done } : st
    )
    map[uid] = list
    await writeSubtasksMap(map)
    const board = applySubtasksToCachedBoard(uid, list)
    if (board) broadcastBoard(board)
    return { uid, subtasks: list, board }
  }

  async function handleDeleteSubtask(input: { uid: string; subtaskId: string }) {
    const uid = (input?.uid ?? '').trim()
    const subtaskId = (input?.subtaskId ?? '').trim()
    if (!uid || !subtaskId) {
      throw makeHostError('invalid_params', 'uid and subtaskId are required')
    }
    const map = await readSubtasksMap()
    const list = (map[uid] ?? []).filter((st) => st.id !== subtaskId)
    if (list.length > 0) {
      map[uid] = list
    } else {
      delete map[uid]
    }
    await writeSubtasksMap(map)
    const board = applySubtasksToCachedBoard(uid, list)
    if (board) broadcastBoard(board)
    return { uid, subtasks: list, board }
  }

  async function resolvePluginKey(): Promise<string> {
    const env = await cli.runJson(['plugin', 'list', '--json'])
    if (env.ok && env.result && typeof env.result === 'object') {
      const plugins = (env.result as { plugins?: unknown }).plugins
      if (Array.isArray(plugins)) {
        for (const p of plugins) {
          if (!p || typeof p !== 'object') continue
          const rec = p as Record<string, unknown>
          const key = typeof rec.pluginKey === 'string' ? rec.pluginKey : typeof rec.key === 'string' ? rec.key : ''
          if (key.endsWith('.fleet-kanban')) return key
        }
      }
    }
    return DEFAULT_PLUGIN_KEY
  }

  async function openInMatchingLocalWorkspace(): Promise<boolean> {
    if (!orca.host.has('workspace.list') || !orca.host.has('editor.open')) {
      return false
    }
    const wsResult = await orca.host.call('workspace.list')
    const match = findDeepestLocalWorkspace(wsResult.workspaces, boardFilePath)
    if (!match) return false

    if (orca.host.has('workspace.open')) {
      await orca.host.call('workspace.open', { workspaceId: match.id })
    }
    await orca.host.call('editor.open', {
      workspaceId: match.id,
      path: match.relPath
    })
    return true
  }

  async function openBoard(): Promise<OpenBoardResult> {
    try {
      await ensureBoardFile(boardFilePath)
    } catch (err) {
      return {
        opened: false,
        path: boardFilePath,
        method: 'failed',
        error: `Could not create ${boardFilePath}: ${err instanceof Error ? err.message : String(err)}`
      }
    }

    // Prefer native host APIs: switch main pane to deepest matching local workspace (`workspace.open`)
    // BEFORE opening the `.orcaboard` tab (`editor.open`) so Bot Chat views switch to the full board.
    try {
      if (await openInMatchingLocalWorkspace()) {
        return { opened: true, path: boardFilePath, method: 'editor.open' }
      }
    } catch (err) {
      orca.log(`editor.open fallback: ${err instanceof Error ? err.message : String(err)}`)
    }

    // Fallback: strictly LOCAL `orca plugin open <plugin-key> --editor <path>` (never pass --environment)
    // to register ~/.orca as a folder workspace if needed, then re-query `workspace.list` and focus it.
    const pluginKey = await resolvePluginKey()
    const openEnv = await cli.runJson(['plugin', 'open', pluginKey, '--editor', boardFilePath, '--json'])
    if (openEnv.ok) {
      try {
        await openInMatchingLocalWorkspace()
      } catch (err) {
        orca.log(`post-plugin-open workspace focus skipped: ${err instanceof Error ? err.message : String(err)}`)
      }
      return { opened: true, path: boardFilePath, method: 'plugin.open' }
    }

    return {
      opened: false,
      path: boardFilePath,
      method: 'failed',
      error: openEnv.error?.message ?? 'Failed to open Fleet Kanban Board'
    }
  }

  async function resolveBotHomeChatId(botName: string): Promise<string> {
    const chatsEnv = await runBotCliJson(['bot', 'chats', '--bot', botName, '--json'])
    if (chatsEnv.ok && chatsEnv.result && typeof chatsEnv.result === 'object') {
      return selectBotHomeChatId((chatsEnv.result as { chats?: unknown }).chats)
    }
    return ''
  }

  async function focusLocalBotWorkspace(params: {
    botName: string
    botId?: string | null
  }): Promise<string | null> {
    const envName = await getActiveEnvironment()
    if (envName) return null
    if (!orca.host.has('workspace.list') || !orca.host.has('workspace.open')) {
      return null
    }
    try {
      const [wsResult, botHomeDir] = await Promise.all([
        orca.host.call('workspace.list'),
        findBotHomeDir(botsRootDir, params)
      ])
      const workspaceId = findBotWorkspaceId(wsResult.workspaces, {
        botName: params.botName,
        botId: params.botId,
        botHomeDir,
        botsRootDir
      })
      if (!workspaceId) return null
      await orca.host.call('workspace.open', { workspaceId })
      return workspaceId
    } catch (err) {
      orca.log(
        `bot workspace.open skipped for ${params.botName}: ${err instanceof Error ? err.message : String(err)}`
      )
      return null
    }
  }

  async function buildChatRequiredResult(params: {
    botName: string
    botId?: string | null
    chatId?: string | null
    actionLabel: string
  }): Promise<ActionResult> {
    let chatOpened = false
    let chatError: string | undefined
    let resolvedChatId = params.chatId ?? null
    try {
      const opened = await handleOpenBotChat({
        botName: params.botName,
        botId: params.botId ?? null,
        chatId: params.chatId ?? null
      })
      chatOpened = opened.opened
      if (opened.chatId) resolvedChatId = opened.chatId
      if (!opened.opened && opened.error) chatError = opened.error
    } catch (err) {
      chatError = err instanceof Error ? err.message : String(err)
    }

    const message = chatOpened
      ? `${params.actionLabel} isn't permitted from a standalone worker — opened ${params.botName} Chat so you can finish it there (or click Open Chat).`
      : `${params.actionLabel} isn't permitted from a standalone worker. Use Open Chat to complete it in ${params.botName}${chatError ? ` (${chatError})` : ''}.`

    const result: ActionResult = {
      ok: false,
      mode: 'chat_required',
      requiresChat: true,
      botName: params.botName,
      chatId: resolvedChatId,
      chatOpened,
      message,
      board: lastBoardState
    }
    if (chatError) result.chatError = chatError
    return result
  }

  async function handleOpenBotChat(input: {
    botName: string
    botId?: string | null
    chatId?: string | null
  }): Promise<OpenBotChatResult> {
    const botName = (input?.botName ?? '').trim()
    if (!botName) {
      throw makeHostError('invalid_params', 'botName is required')
    }

    const resolvedBotId =
      (input.botId ?? '').trim() ||
      lastBoardState?.bots.find((b) => b.name.toLowerCase() === botName.toLowerCase())?.id ||
      null

    // Switch Orca's active window to the bot's home folder workspace BEFORE focusing the chat tab
    // so Orca does not stay stuck on the `.orcaboard` workspace while opening the chat in the background.
    let focusedWorkspaceId = await focusLocalBotWorkspace({ botName, botId: resolvedBotId })

    const requestedChatId = (input.chatId ?? '').trim()
    let chatId = requestedChatId || (await resolveBotHomeChatId(botName))

    if (!chatId) {
      if (focusedWorkspaceId) {
        return { opened: true, workspaceId: focusedWorkspaceId, chatId: null }
      }
      return { opened: false, error: `Could not locate a chat for ${botName}` }
    }

    let openEnv = await runBotCliJson([
      'bot',
      'chats',
      'open',
      chatId,
      '--bot',
      botName,
      '--focus',
      '--json'
    ])

    // If an item's recorded chatId was archived or stale, retry with the bot's Home Chat.
    if (!openEnv.ok && requestedChatId) {
      const homeChatId = await resolveBotHomeChatId(botName)
      if (homeChatId && homeChatId !== chatId) {
        chatId = homeChatId
        openEnv = await runBotCliJson([
          'bot',
          'chats',
          'open',
          chatId,
          '--bot',
          botName,
          '--focus',
          '--json'
        ])
      }
    }

    // Re-query workspace.list after `bot chats open` in case the folder workspace was just registered.
    if (!focusedWorkspaceId && openEnv.ok) {
      focusedWorkspaceId = await focusLocalBotWorkspace({ botName, botId: resolvedBotId })
    }

    if (!openEnv.ok) {
      if (focusedWorkspaceId) {
        orca.log(
          `bot chats open failed after focusing workspace ${focusedWorkspaceId}: ${openEnv.error?.message ?? 'unknown error'}`
        )
        return { opened: true, workspaceId: focusedWorkspaceId, chatId: null }
      }
      return {
        opened: false,
        error: openEnv.error?.message ?? `Could not open chat for ${botName}`
      }
    }

    return {
      opened: true,
      workspaceId: focusedWorkspaceId,
      chatId
    }
  }

  function handlePanelRequest<K extends keyof PluginRequests>(
    name: K,
    handler: (
      input: PluginRequestInput<K>
    ) => PluginRequestOutput<K> | Promise<PluginRequestOutput<K>>
  ) {
    return orca.panels.handle(name, async (input) => {
      const output = await handler(input)
      return toStrictJsonValue(output) as unknown as PluginRequestOutput<K>
    })
  }

  // Register panel/editor RPC handlers (every handler output sanitized to strict JSON)
  const disposables = [
    orca.settings.onDidChange((change) => {
      if (change.key !== SETTING_ORCA_ENVIRONMENT) return
      environmentPromise = readConfiguredEnvironment()
      lastBoardState = null
      lastStatusSignature = ''
      if (!disposed) {
        void environmentPromise
          .then(() => handleBackgroundRefresh())
          .catch(() => {})
      }
    }),
    handlePanelRequest('fleet.getBoardState', async (input) =>
      refreshBoard(input?.forceRefresh !== false)
    ),
    handlePanelRequest('fleet.refresh', async () => handleBackgroundRefresh()),
    handlePanelRequest('fleet.moveItem', async (input) => handleMoveItem(input)),
    handlePanelRequest('fleet.runPlannedItem', async (input) => handleRunPlannedItem(input)),
    handlePanelRequest('fleet.answerNeedsYou', async (input) => handleAnswerNeedsYou(input)),
    handlePanelRequest('fleet.createPlannedItem', async (input) => handleCreatePlannedItem(input)),
    handlePanelRequest('fleet.addSubtask', async (input) => handleAddSubtask(input)),
    handlePanelRequest('fleet.toggleSubtask', async (input) => handleToggleSubtask(input)),
    handlePanelRequest('fleet.deleteSubtask', async (input) => handleDeleteSubtask(input)),
    handlePanelRequest('fleet.openBoard', async () => openBoard()),
    handlePanelRequest('fleet.openBotChat', async (input) => handleOpenBotChat(input)),
    orca.commands.register(OPEN_BOARD_COMMAND, async () => {
      const res = await openBoard()
      return res.opened
        ? `Opened Fleet Kanban Board (${res.path})`
        : res.error ?? 'Could not open Fleet Kanban Board'
    })
  ]

  // Background status bar polling (unref'd so tests never hang; cleared in deactivate)
  if (deps.enablePolling !== false) {
    initTimer = setTimeout(() => {
      if (disposed) return
      void refreshBoard(true)
        .then((board) => broadcastBoard(board))
        .catch(() => {})
    }, initialPollDelayMs)
    ;(initTimer as unknown as TimerHandle).unref?.()

    pollTimer = setInterval(() => {
      if (disposed) return
      void refreshBoard(true)
        .then((board) => broadcastBoard(board))
        .catch(() => {})
    }, pollIntervalMs)
    ;(pollTimer as unknown as TimerHandle).unref?.()
  }

  return {
    refreshBoard,
    openBoard,
    dispose() {
      disposed = true
      triggerCoalescer.dispose()
      if (initTimer) {
        clearTimeout(initTimer)
        initTimer = null
      }
      if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
      }
      for (const d of disposables) {
        try {
          d.dispose()
        } catch {
          // ignore
        }
      }
    }
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  activeController?.dispose()
  activeController = createFleetWorker(orca)
}

export function deactivate(): void {
  activeController?.dispose()
  activeController = null
}
