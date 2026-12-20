// Pure data normalization, linking, reconciliation, and filtering helpers for Fleet Kanban.
import type {
  ActiveWorker,
  BoardState,
  BotSummary,
  CliStatus,
  FleetSummary,
  ItemLink,
  ItemQuestion,
  ItemStatus,
  KanbanItem,
  OpenLinkedWork,
  PendingAction,
  PendingCreatedItem,
  QuestionDecision,
  QuestionOption,
  Subtask
} from './protocol.ts'

export const PENDING_TTL_MS = 15 * 60 * 1000

export const STATUS_ORDER: Record<ItemStatus, number> = {
  needs_you: 0,
  in_progress: 1,
  waiting: 2,
  planned: 3,
  done: 4,
  canceled: 5
}

export const OPEN_STATUSES = new Set<ItemStatus>([
  'needs_you',
  'in_progress',
  'waiting',
  'planned'
])

export function toCliStatus(status: ItemStatus): CliStatus {
  switch (status) {
    case 'needs_you':
      return 'needs-you'
    case 'in_progress':
      return 'in-progress'
    case 'waiting':
      return 'waiting'
    case 'planned':
      return 'planned'
    case 'done':
      return 'done'
    case 'canceled':
      return 'canceled'
  }
}

export function fromCliStatus(status: string): ItemStatus {
  const normalized = status.trim().toLowerCase().replace(/-/g, '_')
  switch (normalized) {
    case 'needs_you':
      return 'needs_you'
    case 'in_progress':
      return 'in_progress'
    case 'waiting':
      return 'waiting'
    case 'planned':
      return 'planned'
    case 'done':
      return 'done'
    case 'canceled':
    case 'cancelled':
      return 'canceled'
    default:
      return 'planned'
  }
}

export interface RawBotRecord {
  id: string
  name: string
  agent: string
  paused: boolean
  linked: string[]
  specialty: string
}

export interface RawItemRecord {
  uid: string
  number: number
  owner?: { botId?: string; name?: string } | null
  title: string
  description?: string | null
  doneMeans?: string | null
  status: string
  chat?: { id?: string; kind?: string; title?: string } | null
  question?: {
    eventId?: string
    text?: string
    gist?: string
    decisions?: Array<{
      question?: string
      multi?: boolean
      replies?: Array<{ label?: string; detail?: string; recommended?: boolean }>
    }>
  } | null
  wait?: { text?: string; at?: number } | null
  closeNote?: string | null
  links?: Array<Record<string, unknown>>
  version?: number
  createdAt?: number
  updatedAt?: number
  lastActivityAt?: number
  closedAt?: number | null
}

export interface RawItemShowResult {
  item?: RawItemRecord
  events?: Array<{
    id?: string
    kind?: string
    at?: number
    data?: {
      text?: string
      ask?: {
        context?: string
        questions?: Array<{
          prompt?: string
          multi?: boolean
          recommended?: number
          options?: Array<{ label?: string; detail?: string }>
        }>
      }
    }
  }>
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function asNullableString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

export function parseBotListResult(raw: unknown): RawBotRecord[] {
  const root = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const bots = Array.isArray(root.bots) ? root.bots : []
  return bots
    .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
    .map((b) => ({
      id: asString(b.id),
      name: asString(b.name),
      agent: asString(b.agent) || 'agent',
      paused: Boolean(b.paused),
      linked: Array.isArray(b.linked)
        ? b.linked.filter((x): x is string => typeof x === 'string')
        : [],
      specialty: asString(b.specialty)
    }))
    .filter((b) => b.name.length > 0)
}

export function parseBotItemListResult(raw: unknown): RawItemRecord[] {
  const root = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const items = Array.isArray(root.items) ? root.items : []
  return items.filter(
    (item): item is RawItemRecord =>
      Boolean(item && typeof item === 'object' && typeof (item as RawItemRecord).number === 'number')
  )
}

export function parseWorkListResult(raw: unknown, botName: string): ActiveWorker[] {
  const root = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const items = Array.isArray(root.items) ? root.items : []
  const workers: ActiveWorker[] = []
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const state = asString(rec.state).toLowerCase()
    if (!isLiveWorkerState(state)) continue
    workers.push({
      id: asString(rec.id) || asString(rec.dispatchId) || `${botName}-worker`,
      dispatchId: asNullableString(rec.dispatchId),
      title: asString(rec.title),
      agent: asString(rec.agent) || 'agent',
      state,
      workspace: asNullableString(rec.workspace),
      pr: asNullableString(rec.pr),
      startedAt: typeof rec.startedAt === 'number' ? rec.startedAt : null,
      botName
    })
  }
  return workers
}

export function isLiveWorkerState(state: string | null | undefined): boolean {
  const s = (state ?? '').toLowerCase()
  return s === 'working' || s === 'running' || s === 'active' || s === 'blocked' || s === 'waiting'
}

export function normalizeItemLinks(rawLinks: Array<Record<string, unknown>> | undefined): ItemLink[] {
  if (!Array.isArray(rawLinks)) return []
  return rawLinks.map((raw) => {
    const kind = asString(raw.kind) || 'link'
    const ref = asString(raw.ref)
    const prObj = raw.pr && typeof raw.pr === 'object' ? (raw.pr as Record<string, unknown>) : null
    const prUrl =
      typeof raw.pr === 'string'
        ? raw.pr
        : prObj
          ? asNullableString(prObj.url)
          : kind === 'pr'
            ? asNullableString(raw.url)
            : null
    const url =
      asNullableString(raw.url) ??
      prUrl ??
      (ref.startsWith('http://') || ref.startsWith('https://') ? ref : null)
    const state =
      asNullableString(raw.state) ?? (prObj ? asNullableString(prObj.state) : null)
    return {
      kind,
      ref,
      title: asNullableString(raw.title) ?? asNullableString(raw.name),
      state,
      agent: asNullableString(raw.agent),
      pr: prUrl,
      url,
      active: typeof raw.active === 'boolean' ? raw.active : undefined,
      wakesAt: typeof raw.wakesAt === 'number' ? raw.wakesAt : null,
      startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : null,
      settledAt: typeof raw.settledAt === 'number' ? raw.settledAt : null
    }
  })
}

export function extractQuestion(
  rawItem: RawItemRecord,
  showResult?: RawItemShowResult | null
): ItemQuestion | null {
  const listQ = rawItem.question
  const events = Array.isArray(showResult?.events) ? showResult.events : []

  // Find the most recent ask event matching question.eventId (or latest event with ask)
  let askEvent: NonNullable<RawItemShowResult['events']>[number] | undefined
  if (listQ?.eventId) {
    askEvent = events.find((e) => e.id === listQ.eventId && e.data?.ask)
  }
  if (!askEvent) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i]?.data?.ask) {
        askEvent = events[i]
        break
      }
    }
  }

  const decisions: QuestionDecision[] = []
  if (askEvent?.data?.ask?.questions && Array.isArray(askEvent.data.ask.questions)) {
    for (const q of askEvent.data.ask.questions) {
      const prompt = asString(q.prompt)
      if (!prompt) continue
      const recommendedIdx = typeof q.recommended === 'number' ? q.recommended : -1
      const options: QuestionOption[] = Array.isArray(q.options)
        ? q.options
            .map((opt, idx) => ({
              label: asString(opt.label),
              detail: opt.detail ? asString(opt.detail) : undefined,
              recommended: idx === recommendedIdx
            }))
            .filter((opt) => opt.label.length > 0)
        : []
      decisions.push({
        prompt,
        multi: Boolean(q.multi),
        options
      })
    }
  } else if (listQ?.decisions && Array.isArray(listQ.decisions)) {
    for (const d of listQ.decisions) {
      const prompt = asString(d.question)
      if (!prompt) continue
      const options: QuestionOption[] = Array.isArray(d.replies)
        ? d.replies
            .map((r) => ({
              label: asString(r.label),
              detail: r.detail ? asString(r.detail) : undefined,
              recommended: Boolean(r.recommended)
            }))
            .filter((opt) => opt.label.length > 0)
        : []
      decisions.push({
        prompt,
        multi: Boolean(d.multi),
        options
      })
    }
  }

  const context =
    asString(askEvent?.data?.ask?.context) || asString(listQ?.gist) || asString(listQ?.text)
  const text = asString(listQ?.text) || asString(askEvent?.data?.text) || context

  if (!text && decisions.length === 0) return null

  return {
    eventId: listQ?.eventId ?? askEvent?.id,
    context,
    text,
    gist: listQ?.gist,
    decisions
  }
}

export function findOpenLinkedWork(item: Pick<KanbanItem, 'links' | 'activeWorkers'>): OpenLinkedWork[] {
  const open: OpenLinkedWork[] = []
  const seen = new Set<string>()

  for (const w of item.activeWorkers) {
    if (isLiveWorkerState(w.state)) {
      const key = `dispatch:${w.dispatchId ?? w.id}`
      if (!seen.has(key)) {
        seen.add(key)
        open.push({
          kind: 'dispatch',
          ref: w.dispatchId ?? w.id,
          label: `Live ${w.agent} worker (${w.state}): ${w.title || w.id}`
        })
      }
    }
  }

  for (const link of item.links) {
    if (link.kind === 'dispatch' && isLiveWorkerState(link.state)) {
      const key = `dispatch:${link.ref}`
      if (!seen.has(key)) {
        seen.add(key)
        open.push({
          kind: 'dispatch',
          ref: link.ref,
          label: `Live ${link.agent ?? 'agent'} worker (${link.state}): ${link.title ?? link.ref}`
        })
      }
    } else if (link.kind === 'automation' && link.active) {
      const key = `automation:${link.ref}`
      if (!seen.has(key)) {
        seen.add(key)
        open.push({
          kind: 'automation',
          ref: link.ref,
          label: `Active wait/automation: ${link.title ?? link.ref}`
        })
      }
    } else if (
      (link.kind === 'pr' || Boolean(link.pr)) &&
      ['open', 'draft'].includes((link.state ?? '').toLowerCase())
    ) {
      const ref = link.pr ?? link.ref
      const key = `pr:${ref}`
      if (!seen.has(key)) {
        seen.add(key)
        open.push({
          kind: 'pr',
          ref,
          label: `Open PR (${link.state}): ${link.title ?? ref}`
        })
      }
    }
  }

  return open
}

export function reconcilePendingActions(
  items: KanbanItem[],
  pendingMap: Record<string, PendingAction>,
  now: number
): Record<string, PendingAction> {
  const byUid = new Map(items.map((item) => [item.uid, item]))
  const next: Record<string, PendingAction> = {}
  for (const [uid, action] of Object.entries(pendingMap)) {
    if (!action || now - action.sentAt > PENDING_TTL_MS) continue
    const item = byUid.get(uid)
    if (!item) continue
    const versionAdvanced = item.version > action.baseVersion
    const statusMatched = action.targetStatus ? item.status === action.targetStatus : false
    if (versionAdvanced || statusMatched) continue
    next[uid] = action
  }
  return next
}

function normalizeTitleKey(botName: string, title: string): string {
  return `${botName.trim().toLowerCase()}::${title.trim().toLowerCase()}`
}

export function reconcilePendingCreations(
  items: KanbanItem[],
  pendingCreations: PendingCreatedItem[],
  now: number
): PendingCreatedItem[] {
  const realKeys = new Set(items.map((item) => normalizeTitleKey(item.botName, item.title)))
  return pendingCreations.filter((entry) => {
    if (!entry || now - entry.createdAt > PENDING_TTL_MS) return false
    return !realKeys.has(normalizeTitleKey(entry.botName, entry.title))
  })
}

export interface BuildBoardStateInput {
  bots: RawBotRecord[]
  rawItemsByBot: Record<string, RawItemRecord[]>
  showDetailsByNumber: Record<number, RawItemShowResult>
  workByBot: Record<string, ActiveWorker[]>
  subtasksByUid: Record<string, Subtask[]>
  pendingActions: Record<string, PendingAction>
  pendingCreations: PendingCreatedItem[]
  warnings: string[]
  environment?: string | null
  now: number
}

export function buildBoardState(input: BuildBoardStateInput): {
  board: BoardState
  reconciledPendingActions: Record<string, PendingAction>
  reconciledPendingCreations: PendingCreatedItem[]
} {
  const botByName = new Map(input.bots.map((b) => [b.name, b]))
  const seenUid = new Set<string>()
  const items: KanbanItem[] = []

  for (const bot of input.bots) {
    const rawItems = input.rawItemsByBot[bot.name] ?? []
    const workers = input.workByBot[bot.name] ?? []
    const workersByDispatch = new Map<string, ActiveWorker>()
    for (const w of workers) {
      if (w.dispatchId) workersByDispatch.set(w.dispatchId, w)
    }

    for (const raw of rawItems) {
      const uid = asString(raw.uid) || `${bot.id}:${raw.number}`
      if (seenUid.has(uid)) continue
      seenUid.add(uid)

      const ownerName = asString(raw.owner?.name) || bot.name
      const ownerBot = botByName.get(ownerName) ?? bot
      const status = fromCliStatus(raw.status)
      const links = normalizeItemLinks(raw.links)

      const linkedWorkers: ActiveWorker[] = []
      const seenWorkers = new Set<string>()
      for (const link of links) {
        if (link.kind !== 'dispatch') continue
        const matched = workersByDispatch.get(link.ref)
        if (matched && !seenWorkers.has(matched.id)) {
          seenWorkers.add(matched.id)
          linkedWorkers.push(matched)
        } else if (isLiveWorkerState(link.state) && !seenWorkers.has(link.ref)) {
          seenWorkers.add(link.ref)
          linkedWorkers.push({
            id: link.ref,
            dispatchId: link.ref,
            title: link.title ?? raw.title,
            agent: link.agent ?? ownerBot.agent,
            state: link.state ?? 'working',
            workspace: null,
            pr: link.pr ?? null,
            startedAt: link.startedAt ?? null,
            botName: ownerBot.name
          })
        }
      }

      const subtasks = Array.isArray(input.subtasksByUid[uid])
        ? input.subtasksByUid[uid].map((s) => ({ ...s }))
        : []
      const doneSubtasks = subtasks.filter((s) => s.done).length

      const showDetail = input.showDetailsByNumber[raw.number] ?? null
      const question =
        status === 'needs_you' || raw.question ? extractQuestion(raw, showDetail) : null

      items.push({
        uid,
        number: raw.number,
        botId: ownerBot.id,
        botName: ownerBot.name,
        botAgent: ownerBot.agent,
        title: asString(raw.title) || `Item #${raw.number}`,
        description: asNullableString(raw.description),
        doneMeans: asNullableString(raw.doneMeans),
        status,
        chatId: asNullableString(raw.chat?.id),
        chatTitle: asNullableString(raw.chat?.title),
        question,
        waitingNote: asNullableString(raw.wait?.text),
        waitingAt: typeof raw.wait?.at === 'number' ? raw.wait.at : null,
        closeNote: asNullableString(raw.closeNote),
        links,
        activeWorkers: linkedWorkers,
        subtasks,
        subtaskProgress: {
          done: doneSubtasks,
          total: subtasks.length
        },
        version: asNumber(raw.version, 1),
        createdAt: asNumber(raw.createdAt, input.now),
        updatedAt: asNumber(raw.updatedAt, input.now),
        lastActivityAt: asNumber(raw.lastActivityAt, asNumber(raw.updatedAt, input.now)),
        closedAt: typeof raw.closedAt === 'number' ? raw.closedAt : null,
        pendingAction: null,
        dispatchState: null
      })
    }
  }

  const reconciledPendingActions = reconcilePendingActions(items, input.pendingActions, input.now)
  const reconciledPendingCreations = reconcilePendingCreations(
    items,
    input.pendingCreations,
    input.now
  )

  for (const item of items) {
    item.pendingAction = reconciledPendingActions[item.uid] ?? null
  }

  items.sort((a, b) => {
    const orderDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
    if (orderDiff !== 0) return orderDiff
    return b.lastActivityAt - a.lastActivityAt
  })

  const botSummaries: BotSummary[] = input.bots.map((bot) => {
    const botItems = items.filter((item) => item.botName === bot.name)
    const needsYouCount = botItems.filter((i) => i.status === 'needs_you').length
    const inProgressCount = botItems.filter((i) => i.status === 'in_progress').length
    const waitingCount = botItems.filter((i) => i.status === 'waiting').length
    const plannedCount = botItems.filter((i) => i.status === 'planned').length
    const doneCount = botItems.filter((i) => i.status === 'done').length
    const activeWorkerCount = (input.workByBot[bot.name] ?? []).filter((w) =>
      isLiveWorkerState(w.state)
    ).length
    return {
      ...bot,
      openCount: needsYouCount + inProgressCount + waitingCount + plannedCount,
      needsYouCount,
      inProgressCount,
      waitingCount,
      plannedCount,
      doneCount,
      activeWorkerCount
    }
  })

  botSummaries.sort((a, b) => {
    if (b.needsYouCount !== a.needsYouCount) return b.needsYouCount - a.needsYouCount
    if (b.inProgressCount !== a.inProgressCount) return b.inProgressCount - a.inProgressCount
    if (b.openCount !== a.openCount) return b.openCount - a.openCount
    return a.name.localeCompare(b.name)
  })

  const summary: FleetSummary = {
    needsYou: items.filter((i) => i.status === 'needs_you').length,
    inProgress: items.filter((i) => i.status === 'in_progress').length,
    waiting: items.filter((i) => i.status === 'waiting').length,
    planned: items.filter((i) => i.status === 'planned').length,
    done: items.filter((i) => i.status === 'done').length,
    canceled: items.filter((i) => i.status === 'canceled').length,
    totalOpen: items.filter((i) => OPEN_STATUSES.has(i.status)).length,
    activeWorkers: botSummaries.reduce((acc, b) => acc + b.activeWorkerCount, 0),
    botCount: botSummaries.length
  }

  const env = (input.environment ?? '').trim() || null

  return {
    board: {
      generatedAt: input.now,
      environment: env,
      bots: botSummaries,
      items,
      pendingCreations: reconciledPendingCreations,
      summary,
      warnings: input.warnings
    },
    reconciledPendingActions,
    reconciledPendingCreations
  }
}

export interface StatusBarDisplay {
  text: string
  tone: 'neutral' | 'accent' | 'warning'
  tooltip: string
}

export function formatStatusBarDisplay(
  summary: FleetSummary,
  environment?: string | null
): StatusBarDisplay {
  const parts: string[] = []
  if (summary.needsYou > 0) parts.push(`${summary.needsYou} Needs you`)
  if (summary.inProgress > 0) parts.push(`${summary.inProgress} active`)
  if (parts.length === 0 && summary.waiting > 0) parts.push(`${summary.waiting} waiting`)
  if (parts.length === 0 && summary.planned > 0) parts.push(`${summary.planned} planned`)

  const text = parts.length > 0 ? parts.join(' · ') : 'Fleet idle'
  const tone: StatusBarDisplay['tone'] =
    summary.needsYou > 0 ? 'warning' : summary.inProgress > 0 ? 'accent' : 'neutral'

  const env = (environment ?? '').trim()
  const header = env
    ? `Orca Fleet Kanban · Env: ${env} (${summary.botCount} bots)`
    : `Orca Fleet Kanban (${summary.botCount} bots)`

  const tooltip = [
    header,
    `${summary.needsYou} Needs you`,
    `${summary.inProgress} In progress (${summary.activeWorkers} live workers)`,
    `${summary.waiting} Waiting`,
    `${summary.planned} Planned`,
    'Click to open Fleet Kanban Board'
  ].join(' · ')

  return { text, tone, tooltip }
}

export function filterKanbanItems(
  items: readonly KanbanItem[],
  opts: { botName?: string; search?: string; showDone?: boolean }
): KanbanItem[] {
  const botFilter = opts.botName && opts.botName !== 'all' ? opts.botName : null
  const q = (opts.search ?? '').trim().toLowerCase()
  const showDone = Boolean(opts.showDone)

  return items.filter((item) => {
    if (!showDone && (item.status === 'done' || item.status === 'canceled')) {
      return false
    }
    if (botFilter && item.botName !== botFilter) {
      return false
    }
    if (q) {
      const haystack = [
        `#${item.number}`,
        item.title,
        item.botName,
        item.botAgent,
        item.description ?? '',
        item.doneMeans ?? '',
        item.waitingNote ?? '',
        item.question?.text ?? '',
        ...item.subtasks.map((s) => s.text)
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })
}
