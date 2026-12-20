// Shared typed protocol between src/worker.ts, src/panel.tsx, and src/board.html.
export type ItemStatus =
  | 'needs_you'
  | 'in_progress'
  | 'waiting'
  | 'planned'
  | 'done'
  | 'canceled'

export type CliStatus =
  | 'needs-you'
  | 'in-progress'
  | 'waiting'
  | 'planned'
  | 'done'
  | 'canceled'

export interface QuestionOption {
  label: string
  detail?: string
  recommended: boolean
}

export interface QuestionDecision {
  prompt: string
  multi?: boolean
  options: QuestionOption[]
}

export interface ItemQuestion {
  eventId?: string
  context: string
  text: string
  gist?: string
  decisions: QuestionDecision[]
}

export interface ItemLink {
  kind: string
  ref: string
  title?: string | null
  state?: string | null
  agent?: string | null
  pr?: string | null
  url?: string | null
  active?: boolean
  wakesAt?: number | null
  startedAt?: number | null
  settledAt?: number | null
}

export interface ActiveWorker {
  id: string
  dispatchId?: string | null
  title: string
  agent: string
  state: string
  workspace?: string | null
  pr?: string | null
  startedAt?: number | null
  botName: string
}

export interface Subtask {
  id: string
  text: string
  done: boolean
  createdAt: number
}

export interface PendingAction {
  kind: 'move' | 'answer' | 'run'
  targetStatus?: ItemStatus
  note?: string
  sentAt: number
  baseVersion: number
  messageId?: string | null
}

export type DispatchStatus = 'queued' | 'claiming' | 'dispatched' | 'failed'

export interface ItemDispatchState {
  requestId: string
  kind: 'answer' | 'run' | 'wake'
  status: DispatchStatus
  ts: number
  appliedAt?: number | null
  answer?: string | null
  result?: string | null
  error?: string | null
  runId?: string | null
}

export interface PendingCreatedItem {
  id: string
  botName: string
  title: string
  description?: string
  doneMeans?: string
  runImmediately: boolean
  createdAt: number
  messageId?: string | null
}

export interface KanbanItem {
  uid: string
  number: number
  botId: string
  botName: string
  botAgent: string
  title: string
  description: string | null
  doneMeans: string | null
  status: ItemStatus
  chatId: string | null
  chatTitle: string | null
  question: ItemQuestion | null
  waitingNote: string | null
  waitingAt: number | null
  closeNote: string | null
  links: ItemLink[]
  activeWorkers: ActiveWorker[]
  subtasks: Subtask[]
  subtaskProgress: {
    done: number
    total: number
  }
  version: number
  createdAt: number
  updatedAt: number
  lastActivityAt: number
  closedAt: number | null
  pendingAction?: PendingAction | null
  dispatchState?: ItemDispatchState | null
}

export interface BotSummary {
  id: string
  name: string
  agent: string
  paused: boolean
  linked: string[]
  specialty: string
  openCount: number
  needsYouCount: number
  inProgressCount: number
  waitingCount: number
  plannedCount: number
  doneCount: number
  activeWorkerCount: number
}

export interface FleetSummary {
  totalOpen: number
  needsYou: number
  inProgress: number
  waiting: number
  planned: number
  done: number
  canceled: number
  activeWorkers: number
  botCount: number
}

export interface BoardState {
  generatedAt: number
  environment?: string | null
  bots: BotSummary[]
  items: KanbanItem[]
  pendingCreations: PendingCreatedItem[]
  summary: FleetSummary
  warnings: string[]
}

export interface OpenLinkedWork {
  kind: 'dispatch' | 'pr' | 'automation'
  ref: string
  label: string
}

export interface MoveItemInput {
  number: number
  uid: string
  botName: string
  expectedVersion: number
  toStatus: CliStatus
  note?: string
  reason?: string
  force?: boolean
  wake?: boolean
}

export interface MoveItemResult {
  ok: boolean
  mode: 'direct' | 'handoff' | 'dispatched' | 'blocked' | 'chat_required'
  dispatched?: boolean
  queued?: boolean
  deduped?: boolean
  requestId?: string | null
  runId?: string | null
  requiresForce?: boolean
  requiresChat?: boolean
  botName?: string
  chatId?: string | null
  chatOpened?: boolean
  chatError?: string
  openWork?: OpenLinkedWork[]
  message: string
  messageId?: string | null
  board?: BoardState | null
}

export interface RunPlannedItemInput {
  number: number
  uid: string
  botName: string
  title: string
  expectedVersion: number
  doneMeans?: string | null
}

export interface AnswerNeedsYouInput {
  number: number
  uid: string
  botName: string
  title: string
  expectedVersion: number
  answer: string
  questionPrompt?: string
}

export interface CreatePlannedItemInput {
  botName: string
  title: string
  description?: string
  doneMeans?: string
  runImmediately?: boolean
}

export interface ActionResult {
  ok: boolean
  mode: 'direct' | 'handoff' | 'dispatched' | 'chat_required'
  dispatched?: boolean
  queued?: boolean
  deduped?: boolean
  requestId?: string | null
  runId?: string | null
  requiresChat?: boolean
  botName?: string
  chatId?: string | null
  chatOpened?: boolean
  chatError?: string
  message: string
  messageId?: string | null
  board?: BoardState | null
}

export interface CreateItemResult extends ActionResult {
  pendingCreation?: PendingCreatedItem
}

export interface OpenBoardResult {
  opened: boolean
  path: string
  method: 'editor.open' | 'plugin.open' | 'failed'
  error?: string
}

export interface OpenBotChatResult {
  opened: boolean
  workspaceId?: string | null
  chatId?: string | null
  error?: string
}

export interface BoardFileDoc {
  version: number
  title: string
  view: 'board' | 'list'
  selectedBot: string
  showDone: boolean
  search: string
  collapsedColumns: string[]
}

declare module 'orca' {
  interface PluginRequests {
    'fleet.getBoardState': {
      input?: { includeDone?: boolean; forceRefresh?: boolean }
      output: BoardState
    }
    'fleet.refresh': {
      input?: { includeDone?: boolean }
      output: BoardState
    }
    'fleet.moveItem': {
      input: MoveItemInput
      output: MoveItemResult
    }
    'fleet.runPlannedItem': {
      input: RunPlannedItemInput
      output: ActionResult
    }
    'fleet.answerNeedsYou': {
      input: AnswerNeedsYouInput
      output: ActionResult
    }
    'fleet.createPlannedItem': {
      input: CreatePlannedItemInput
      output: CreateItemResult
    }
    'fleet.addSubtask': {
      input: { uid: string; text: string }
      output: { uid: string; subtasks: Subtask[]; board: BoardState | null }
    }
    'fleet.toggleSubtask': {
      input: { uid: string; subtaskId: string }
      output: { uid: string; subtasks: Subtask[]; board: BoardState | null }
    }
    'fleet.deleteSubtask': {
      input: { uid: string; subtaskId: string }
      output: { uid: string; subtasks: Subtask[]; board: BoardState | null }
    }
    'fleet.openBoard': {
      output: OpenBoardResult
    }
    'fleet.openBotChat': {
      input: { botName: string; botId?: string | null; chatId?: string | null }
      output: OpenBotChatResult
    }
  }

  interface PluginPanelEvents {
    'fleet.boardUpdated': BoardState
  }
}
