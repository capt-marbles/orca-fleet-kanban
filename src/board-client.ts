// Interactive full-width custom editor client for .orcaboard files.
import type { EditorSession } from 'orca/frame'
import { renderPreservingScroll } from './board-scroll.ts'
import {
  DEFAULT_BOARD_DOC,
  loadBoardCachedFirst,
  startBoardDocumentSession
} from './board-sync.ts'
import { filterKanbanItems, toCliStatus } from './fleet-model.ts'
import type {
  BoardFileDoc,
  BoardState,
  CliStatus,
  ItemStatus,
  KanbanItem,
  OpenLinkedWork,
  PendingCreatedItem
} from './protocol.ts'

interface ModalState {
  kind: 'new-task' | 'waiting-note' | 'force-done'
  item?: KanbanItem
  openWork?: OpenLinkedWork[]
  error?: string
}

interface NoticeState {
  tone: 'ok' | 'warning' | 'error'
  text: string
  openChat?: { botName: string; botId?: string | null; chatId: string | null }
}

interface CardNoticeState {
  tone: 'info' | 'ok' | 'warning' | 'error'
  text: string
  openChat?: { botName: string; botId?: string | null; chatId: string | null }
}

interface UiState {
  board: BoardState | null
  doc: BoardFileDoc
  loading: boolean
  refreshing: boolean
  busyItemUids: Set<string>
  busyActionByUid: Record<string, string>
  expandedDetails: Set<string>
  expandedSubtasks: Set<string>
  customReplies: Record<string, string>
  subtaskDrafts: Record<string, string>
  cardNotices: Record<string, CardNoticeState>
  notice: NoticeState | null
  modal: ModalState | null
  dragItemUid: string | null
}

const COLUMNS: Array<{ status: ItemStatus; cli: CliStatus; label: string }> = [
  { status: 'needs_you', cli: 'needs-you', label: 'Needs you' },
  { status: 'in_progress', cli: 'in-progress', label: 'In progress' },
  { status: 'waiting', cli: 'waiting', label: 'Waiting' },
  { status: 'planned', cli: 'planned', label: 'Planned' },
  { status: 'done', cli: 'done', label: 'Done' }
]

const state: UiState = {
  board: null,
  doc: { ...DEFAULT_BOARD_DOC, collapsedColumns: [] },
  loading: true,
  refreshing: false,
  busyItemUids: new Set(),
  busyActionByUid: {},
  expandedDetails: new Set(),
  expandedSubtasks: new Set(),
  customReplies: {},
  subtaskDrafts: {},
  cardNotices: {},
  notice: null,
  modal: null,
  dragItemUid: null
}

let docSession: EditorSession<BoardFileDoc> | null = null
let noticeTimer: ReturnType<typeof setTimeout> | null = null
let lastRenderedHtml: string | null = null
let wiredRoot: HTMLElement | null = null

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatRelativeAge(ts: number | null | undefined): string {
  if (!ts) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d ago`
}

function formatFutureWake(ts: number | null | undefined): string {
  if (!ts) return ''
  const diffMin = Math.round((ts - Date.now()) / 60_000)
  if (diffMin <= 0) return 'waking soon'
  if (diffMin < 60) return `wakes in ${diffMin}m`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 48) return `wakes in ${diffHr}h`
  return `wakes in ${Math.round(diffHr / 24)}d`
}

function setNotice(
  tone: 'ok' | 'warning' | 'error',
  text: string,
  openChat?: { botName: string; botId?: string | null; chatId: string | null }
): void {
  state.notice = openChat ? { tone, text, openChat } : { tone, text }
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(
    () => {
      state.notice = null
      render()
    },
    openChat || tone !== 'ok' ? 12_000 : 5000
  )
  render()
}

function setCardNotice(
  uid: string,
  tone: CardNoticeState['tone'],
  text: string,
  openChat?: { botName: string; botId?: string | null; chatId: string | null }
): void {
  state.cardNotices[uid] = openChat ? { tone, text, openChat } : { tone, text }
  render()
}

function clearCardNotice(uid: string): void {
  if (uid in state.cardNotices) {
    delete state.cardNotices[uid]
    render()
  }
}

function updateDoc(patch: Partial<BoardFileDoc>): void {
  state.doc = {
    ...state.doc,
    ...patch
  }
  docSession?.change(state.doc)
  render()
}

function getItemByUid(uid: string): KanbanItem | undefined {
  return state.board?.items.find((i) => i.uid === uid)
}

async function triggerBackgroundRefresh(surfaceErrors = true): Promise<void> {
  state.refreshing = true
  render()
  try {
    const board = await orca.plugin.request('fleet.refresh')
    state.board = board
    state.loading = false
  } catch (err) {
    if (surfaceErrors) {
      setNotice('error', err instanceof Error ? err.message : 'Failed to refresh fleet board')
    }
  } finally {
    state.refreshing = false
    render()
  }
}

function hasActiveDispatch(item: KanbanItem): boolean {
  return Boolean(item.dispatchState && item.dispatchState.status !== 'failed')
}

function truncateInline(text: string, maxLen = 48): string {
  const clean = text.trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

function renderDispatchPill(item: KanbanItem, compact = false): string {
  const ds = item.dispatchState
  if (!ds) return ''
  const answerSuffix =
    !compact && ds.kind === 'answer' && ds.answer ? ` · "${truncateInline(ds.answer, 44)}"` : ''
  let label: string
  let iconHtml: string
  switch (ds.status) {
    case 'queued':
      label = compact
        ? `Queued → ${item.botName}`
        : `Queued → Dispatched to ${item.botName}${answerSuffix}`
      iconHtml = '<span class="dispatch-dot"></span>'
      break
    case 'claiming':
      label = compact
        ? `Dispatching → ${item.botName}`
        : `Claiming → Dispatched to ${item.botName}…${answerSuffix}`
      iconHtml = '<span class="dispatch-dot"></span>'
      break
    case 'dispatched':
      label = compact
        ? `✓ Dispatched to ${item.botName}`
        : `Dispatched to ${item.botName}${answerSuffix}`
      iconHtml = '<span class="dispatch-check">✓</span>'
      break
    case 'failed':
      label = `Dispatch failed${ds.error ? `: ${truncateInline(ds.error, 64)}` : ''}`
      iconHtml = '<span class="dispatch-check">✕</span>'
      break
  }
  return `
    <div class="dispatch-pill is-${ds.status}" data-dispatch-status="${ds.status}" role="status">
      ${iconHtml}
      <span class="dispatch-pill-text">${escapeHtml(label)}</span>
    </div>
  `
}

function updatePostActionCardNotice(
  uid: string,
  res: { dispatched?: boolean; message: string; board?: BoardState | null }
): void {
  const refreshedItem = res.board?.items.find((i) => i.uid === uid)
  if (res.dispatched && refreshedItem?.dispatchState) {
    delete state.cardNotices[uid]
  } else {
    state.cardNotices[uid] = { tone: 'ok', text: res.message }
  }
}

async function runPlanned(item: KanbanItem): Promise<void> {
  if (state.busyItemUids.has(item.uid)) return
  state.busyItemUids.add(item.uid)
  state.busyActionByUid[item.uid] = 'run'
  state.cardNotices[item.uid] = { tone: 'info', text: `Sending Run for #${item.number} to ${item.botName}…` }
  render()
  try {
    const res = await orca.plugin.request('fleet.runPlannedItem', {
      number: item.number,
      uid: item.uid,
      botName: item.botName,
      title: item.title,
      expectedVersion: item.version,
      doneMeans: item.doneMeans
    })
    if (res.board) state.board = res.board
    if (!res.ok) {
      const chatTarget = res.requiresChat
        ? {
            botName: res.botName ?? item.botName,
            botId: item.botId,
            chatId: res.chatId ?? item.chatId
          }
        : undefined
      const tone = res.requiresChat ? 'warning' : 'error'
      state.cardNotices[item.uid] = chatTarget
        ? { tone, text: res.message, openChat: chatTarget }
        : { tone, text: res.message }
      setNotice(tone, res.message, chatTarget)
      return
    }
    updatePostActionCardNotice(item.uid, res)
    setNotice('ok', res.message)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to run item'
    state.cardNotices[item.uid] = { tone: 'error', text: msg }
    setNotice('error', msg)
  } finally {
    state.busyItemUids.delete(item.uid)
    delete state.busyActionByUid[item.uid]
    render()
  }
}

async function answerNeedsYou(
  item: KanbanItem,
  answer: string,
  prompt?: string,
  actionKey = 'reply'
): Promise<void> {
  const trimmed = answer.trim()
  if (!trimmed) {
    setCardNotice(item.uid, 'warning', 'Type a custom reply first or click one of the options above.')
    return
  }
  if (state.busyItemUids.has(item.uid)) return
  state.busyItemUids.add(item.uid)
  state.busyActionByUid[item.uid] = actionKey
  state.cardNotices[item.uid] = {
    tone: 'info',
    text: `Sending "${trimmed}" to ${item.botName}…`
  }
  render()
  try {
    const res = await orca.plugin.request('fleet.answerNeedsYou', {
      number: item.number,
      uid: item.uid,
      botName: item.botName,
      title: item.title,
      expectedVersion: item.version,
      answer: trimmed,
      questionPrompt: prompt
    })
    if (res.board) state.board = res.board
    if (!res.ok) {
      const chatTarget = res.requiresChat
        ? {
            botName: res.botName ?? item.botName,
            botId: item.botId,
            chatId: res.chatId ?? item.chatId
          }
        : undefined
      const tone = res.requiresChat ? 'warning' : 'error'
      state.cardNotices[item.uid] = chatTarget
        ? { tone, text: res.message, openChat: chatTarget }
        : { tone, text: res.message }
      setNotice(tone, res.message, chatTarget)
      return
    }
    delete state.customReplies[item.uid]
    updatePostActionCardNotice(item.uid, res)
    setNotice('ok', res.message)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to send answer'
    state.cardNotices[item.uid] = { tone: 'error', text: msg }
    setNotice('error', msg)
  } finally {
    state.busyItemUids.delete(item.uid)
    delete state.busyActionByUid[item.uid]
    render()
  }
}

async function moveItemToStatus(
  item: KanbanItem,
  toCli: CliStatus,
  opts: { note?: string; reason?: string; force?: boolean; wake?: boolean } = {}
): Promise<void> {
  if (state.busyItemUids.has(item.uid)) return

  // Dragging Planned -> In progress wakes the owning bot directly.
  if (item.status === 'planned' && toCli === 'in-progress') {
    await runPlanned(item)
    return
  }

  // Moving to Waiting requires a note unless already supplied via modal.
  if (toCli === 'waiting' && !opts.note) {
    state.modal = { kind: 'waiting-note', item }
    render()
    return
  }

  state.busyItemUids.add(item.uid)
  state.busyActionByUid[item.uid] = opts.wake ? 'wake' : `move:${toCli}`
  state.cardNotices[item.uid] = {
    tone: 'info',
    text: opts.wake
      ? `Sending Wake for #${item.number} to ${item.botName}…`
      : `Moving #${item.number} to ${toCli}…`
  }
  render()
  try {
    const res = await orca.plugin.request('fleet.moveItem', {
      number: item.number,
      uid: item.uid,
      botName: item.botName,
      expectedVersion: item.version,
      toStatus: toCli,
      note: opts.note,
      reason: opts.reason,
      force: opts.force,
      wake: opts.wake
    })
    if (!res.ok && res.requiresForce) {
      delete state.cardNotices[item.uid]
      state.modal = {
        kind: 'force-done',
        item,
        openWork: res.openWork ?? []
      }
      render()
      return
    }
    if (res.board) state.board = res.board
    state.modal = null
    if (!res.ok) {
      const chatTarget = res.requiresChat
        ? {
            botName: res.botName ?? item.botName,
            botId: item.botId,
            chatId: res.chatId ?? item.chatId
          }
        : undefined
      const tone = res.requiresChat ? 'warning' : 'error'
      state.cardNotices[item.uid] = chatTarget
        ? { tone, text: res.message, openChat: chatTarget }
        : { tone, text: res.message }
      setNotice(tone, res.message, chatTarget)
      return
    }
    updatePostActionCardNotice(item.uid, res)
    setNotice('ok', res.message)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to move item'
    state.cardNotices[item.uid] = { tone: 'error', text: msg }
    setNotice('error', msg)
  } finally {
    state.busyItemUids.delete(item.uid)
    delete state.busyActionByUid[item.uid]
    render()
  }
}

async function addSubtask(uid: string, text: string): Promise<void> {
  const trimmed = text.trim()
  if (!trimmed) return
  try {
    const res = await orca.plugin.request('fleet.addSubtask', { uid, text: trimmed })
    state.subtaskDrafts[uid] = ''
    if (res.board) state.board = res.board
    render()
  } catch (err) {
    setNotice('error', err instanceof Error ? err.message : 'Failed to add subtask')
  }
}

async function toggleSubtask(uid: string, subtaskId: string): Promise<void> {
  try {
    const res = await orca.plugin.request('fleet.toggleSubtask', { uid, subtaskId })
    if (res.board) state.board = res.board
    render()
  } catch (err) {
    setNotice('error', err instanceof Error ? err.message : 'Failed to toggle subtask')
  }
}

async function deleteSubtask(uid: string, subtaskId: string): Promise<void> {
  try {
    const res = await orca.plugin.request('fleet.deleteSubtask', { uid, subtaskId })
    if (res.board) state.board = res.board
    render()
  } catch (err) {
    setNotice('error', err instanceof Error ? err.message : 'Failed to delete subtask')
  }
}

async function openBotChat(
  target: { botName: string; botId?: string | null; chatId?: string | null },
  sourceUid?: string
): Promise<void> {
  if (sourceUid) {
    state.busyActionByUid[sourceUid] = 'chat'
    state.cardNotices[sourceUid] = {
      tone: 'info',
      text: `Opening ${target.botName} Chat…`
    }
    render()
  }
  try {
    const res = await orca.plugin.request('fleet.openBotChat', {
      botName: target.botName,
      botId: target.botId ?? null,
      chatId: target.chatId ?? null
    })
    if (!res.opened) {
      const msg = res.error ?? `Could not open chat for ${target.botName}`
      if (sourceUid) state.cardNotices[sourceUid] = { tone: 'error', text: msg }
      setNotice('error', msg)
      return
    }
    const okMsg = `Opened ${target.botName} Chat.`
    if (sourceUid) state.cardNotices[sourceUid] = { tone: 'ok', text: okMsg }
    setNotice('ok', okMsg)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not open bot chat'
    if (sourceUid) state.cardNotices[sourceUid] = { tone: 'error', text: msg }
    setNotice('error', msg)
  } finally {
    if (sourceUid) {
      delete state.busyActionByUid[sourceUid]
      render()
    }
  }
}

function renderSubtasksSection(item: KanbanItem): string {
  const { done, total } = item.subtaskProgress
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  const expanded = state.expandedSubtasks.has(item.uid)
  const draft = state.subtaskDrafts[item.uid] ?? ''

  const barHtml =
    total > 0
      ? `<div class="progress-row">
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <span class="progress-label">${done}/${total}</span>
        </div>`
      : ''

  if (!expanded) return barHtml

  const rowsHtml = item.subtasks
    .map(
      (st) => `
      <label class="subtask-item ${st.done ? 'is-done' : ''}">
        <input type="checkbox" data-action="toggle-subtask" data-uid="${escapeHtml(item.uid)}" data-subtask-id="${escapeHtml(st.id)}" ${st.done ? 'checked' : ''} />
        <span class="subtask-text">${escapeHtml(st.text)}</span>
        <button type="button" class="btn-ghost" data-action="delete-subtask" data-uid="${escapeHtml(item.uid)}" data-subtask-id="${escapeHtml(st.id)}" title="Delete subtask">×</button>
      </label>`
    )
    .join('')

  return `
    ${barHtml}
    <div class="subtask-drawer">
      ${rowsHtml || '<div class="age-tag">No subtasks yet.</div>'}
      <form class="subtask-add-form" data-form="add-subtask" data-uid="${escapeHtml(item.uid)}">
        <input class="subtask-input" name="text" value="${escapeHtml(draft)}" data-draft-subtask="${escapeHtml(item.uid)}" placeholder="+ Add subtask…" />
        <button type="submit" class="btn">Add</button>
      </form>
    </div>
  `
}

function renderCardFeedback(item: KanbanItem): string {
  const feedback = state.cardNotices[item.uid]
  if (!feedback) return ''
  return `
    <div class="card-feedback is-${feedback.tone}" role="status">
      <div class="card-feedback-text">${escapeHtml(feedback.text)}</div>
      <div class="card-feedback-actions">
        ${
          feedback.openChat
            ? `<button type="button" class="btn btn-xs" data-action="notice-open-chat" data-bot="${escapeHtml(feedback.openChat.botName)}" data-bot-id="${escapeHtml(feedback.openChat.botId ?? '')}" data-chat-id="${escapeHtml(feedback.openChat.chatId ?? '')}" data-source-uid="${escapeHtml(item.uid)}">Open Chat ↗</button>`
            : ''
        }
        <button type="button" class="btn-ghost" data-action="dismiss-card-notice" data-uid="${escapeHtml(item.uid)}" title="Dismiss">×</button>
      </div>
    </div>
  `
}

function renderDetailsSection(item: KanbanItem): string {
  if (!state.expandedDetails.has(item.uid)) return ''
  const busy = state.busyItemUids.has(item.uid)
  const externalLinks = item.links.filter((l) => Boolean(l.url))
  const linksHtml =
    externalLinks.length > 0
      ? `<div>
          <div class="detail-block-label">Linked URLs / PRs</div>
          <div class="link-list">
            ${externalLinks
              .map(
                (l) => `
              <button type="button" class="link-pill" data-action="open-external" data-url="${escapeHtml(l.url ?? '')}">
                <span>↗</span>
                <span>${escapeHtml(l.title || l.ref)}</span>
              </button>`
              )
              .join('')}
          </div>
        </div>`
      : ''

  const statusLabel = COLUMNS.find((c) => c.status === item.status)?.label ?? item.status

  return `
    <div class="details-drawer" data-details-for="${escapeHtml(item.uid)}">
      <div class="detail-meta-strip">
        <span>Status: <strong>${escapeHtml(statusLabel)}</strong></span>
        <span>·</span>
        <span>Bot: <strong>${escapeHtml(item.botName)}</strong> (${escapeHtml(item.botAgent)})</span>
        <span>·</span>
        <span>v${item.version}</span>
      </div>
      ${
        item.doneMeans
          ? `<div>
              <div class="detail-block-label">Done means</div>
              <div class="detail-text">${escapeHtml(item.doneMeans)}</div>
            </div>`
          : ''
      }
      ${
        item.description
          ? `<div>
              <div class="detail-block-label">Description</div>
              <div class="detail-text">${escapeHtml(item.description)}</div>
            </div>`
          : ''
      }
      ${
        item.waitingNote && item.status !== 'waiting'
          ? `<div>
              <div class="detail-block-label">Waiting note</div>
              <div class="detail-text">${escapeHtml(item.waitingNote)}</div>
            </div>`
          : ''
      }
      ${
        item.closeNote
          ? `<div>
              <div class="detail-block-label">Close note</div>
              <div class="detail-text">${escapeHtml(item.closeNote)}</div>
            </div>`
          : ''
      }
      ${linksHtml}
      ${
        !item.doneMeans && !item.description && !item.closeNote && externalLinks.length === 0
          ? '<div class="age-tag">No extra description recorded — open bot chat to inspect the full thread.</div>'
          : ''
      }
      <div class="detail-actions">
        <button type="button" class="btn btn-xs" data-action="open-chat" data-uid="${escapeHtml(item.uid)}">Open ${escapeHtml(item.botName)} Chat ↗</button>
        ${
          item.status === 'planned'
            ? `<button type="button" class="btn btn-run" data-action="run-planned" data-uid="${escapeHtml(item.uid)}" ${busy || (hasActiveDispatch(item) && item.dispatchState?.kind === 'run') ? 'disabled' : ''}>${busy ? 'Sending…' : hasActiveDispatch(item) && item.dispatchState?.kind === 'run' ? '✓ Dispatched' : '▷ Run'}</button>`
            : item.status === 'waiting'
              ? `<button type="button" class="btn btn-run" data-action="wake-item" data-uid="${escapeHtml(item.uid)}" ${busy || (hasActiveDispatch(item) && item.dispatchState?.kind === 'wake') ? 'disabled' : ''}>${busy ? 'Sending…' : hasActiveDispatch(item) && item.dispatchState?.kind === 'wake' ? '✓ Dispatched' : '▷ Wake'}</button>`
              : ''
        }
      </div>
    </div>
  `
}

function renderQuestionBox(item: KanbanItem, busy: boolean): string {
  if (item.status !== 'needs_you') return ''
  const q = item.question
  const draft = state.customReplies[item.uid] ?? ''
  const primaryPrompt = q?.decisions[0]?.prompt ?? ''
  const busyKey = state.busyActionByUid[item.uid] ?? ''
  const dispatched = hasActiveDispatch(item)
  const locked = busy || dispatched
  const submittedAnswer =
    dispatched && item.dispatchState?.kind === 'answer' ? (item.dispatchState.answer ?? '').trim() : ''

  const decisionsHtml =
    q && q.decisions.length > 0
      ? q.decisions
          .map(
            (d, dIdx) => `
          <div class="question-prompt">${escapeHtml(d.prompt)}</div>
          <div class="option-list">
            ${d.options
              .map((opt, oIdx) => {
                const optKey = `reply:${dIdx}:${oIdx}`
                const isThisBusy = busy && busyKey === optKey
                const isSubmittedOption = Boolean(submittedAnswer && opt.label.trim() === submittedAnswer)
                return `
              <button
                type="button"
                class="option-btn ${opt.recommended ? 'is-recommended' : ''} ${isThisBusy ? 'is-busy' : ''} ${isSubmittedOption ? 'is-dispatched' : ''}"
                data-action="quick-reply"
                data-uid="${escapeHtml(item.uid)}"
                data-decision-idx="${dIdx}"
                data-option-idx="${oIdx}"
                data-answer="${escapeHtml(opt.label)}"
                data-prompt="${escapeHtml(d.prompt)}"
                ${locked ? 'disabled' : ''}
              >
                <span class="option-label">
                  ${escapeHtml(opt.label)}
                  ${opt.detail ? `<span class="option-detail">${escapeHtml(opt.detail)}</span>` : ''}
                </span>
                ${
                  isThisBusy
                    ? '<span class="rec-pill">Sending…</span>'
                    : isSubmittedOption
                      ? '<span class="sent-pill">Dispatched ✓</span>'
                      : opt.recommended
                        ? '<span class="rec-pill">Rec</span>'
                        : ''
                }
              </button>`
              })
              .join('')}
          </div>`
          )
          .join('')
      : '<div class="question-prompt">Awaiting your input</div>'

  const contextText = q?.context || q?.text || ''
  return `
    <div class="question-box">
      ${contextText ? `<div class="question-context" data-scroll-key="qctx-${escapeHtml(item.uid)}">${escapeHtml(contextText)}</div>` : ''}
      ${decisionsHtml}
      <form class="custom-reply-form" data-form="custom-reply" data-uid="${escapeHtml(item.uid)}" data-prompt="${escapeHtml(primaryPrompt)}">
        <input
          class="custom-reply-input"
          name="answer"
          value="${escapeHtml(draft)}"
          data-draft-reply="${escapeHtml(item.uid)}"
          placeholder="${dispatched ? escapeHtml(`Dispatched to ${item.botName}…`) : 'Custom reply…'}"
          ${locked ? 'disabled' : ''}
        />
        <button type="submit" class="btn btn-primary" ${locked ? 'disabled' : ''}>${busy && busyKey === 'custom-reply' ? 'Sending…' : dispatched ? 'Dispatched' : 'Send'}</button>
      </form>
    </div>
  `
}

function renderKanbanCard(item: KanbanItem): string {
  const busy = state.busyItemUids.has(item.uid)
  const busyKey = state.busyActionByUid[item.uid] ?? ''
  const subtasksExpanded = state.expandedSubtasks.has(item.uid)
  const detailsExpanded = state.expandedDetails.has(item.uid)
  const subtaskBtnLabel =
    item.subtaskProgress.total > 0
      ? `☑ ${item.subtaskProgress.done}/${item.subtaskProgress.total}`
      : '+ Subtasks'

  const workersHtml = item.activeWorkers
    .map(
      (w) => `
      <div class="worker-badge">
        <span class="worker-dot"></span>
        <span>${escapeHtml(w.agent)} · ${escapeHtml(w.state)}${w.workspace ? ` · ${escapeHtml(w.workspace)}` : ''}</span>
      </div>`
    )
    .join('')

  const pendingHtml = item.pendingAction
    ? `<div class="pending-badge">↻ Sent ${escapeHtml(item.pendingAction.kind)} to ${escapeHtml(item.botName)} — syncing…</div>`
    : ''
  const dispatchHtml = renderDispatchPill(item)
  const runDispatched = hasActiveDispatch(item) && item.dispatchState?.kind === 'run'
  const wakeDispatched = hasActiveDispatch(item) && item.dispatchState?.kind === 'wake'

  const activeAuto = item.links.find((l) => l.kind === 'automation' && l.active && l.wakesAt)
  const waitingHtml =
    item.status === 'waiting' && (item.waitingNote || activeAuto)
      ? `<div class="waiting-box">
          <div>${escapeHtml(item.waitingNote || 'Waiting on external trigger')}</div>
          ${activeAuto?.wakesAt ? `<div class="waiting-wake">⏰ ${escapeHtml(formatFutureWake(activeAuto.wakesAt))}</div>` : ''}
        </div>`
      : ''

  return `
    <article
      class="card status-${item.status} ${state.dragItemUid === item.uid ? 'is-dragging' : ''} ${detailsExpanded ? 'is-expanded' : ''}"
      draggable="true"
      data-card-uid="${escapeHtml(item.uid)}"
    >
      <div class="card-meta">
        <div class="card-meta-left">
          <span class="item-num">#${item.number}</span>
          <span class="bot-tag">
            <span>${escapeHtml(item.botName)}</span>
            <span class="bot-agent-tag">${escapeHtml(item.botAgent)}</span>
          </span>
        </div>
        <span class="age-tag">${escapeHtml(formatRelativeAge(item.lastActivityAt))}</span>
      </div>

      <h3 class="card-title" title="Click card to toggle details">${escapeHtml(item.title)}</h3>

      ${workersHtml}
      ${dispatchHtml}
      ${pendingHtml}
      ${renderQuestionBox(item, busy)}
      ${waitingHtml}
      ${renderCardFeedback(item)}
      ${renderSubtasksSection(item)}
      ${renderDetailsSection(item)}

      <div class="card-footer">
        <div class="card-footer-left">
          <button type="button" class="btn-ghost" data-action="toggle-subtasks-drawer" data-uid="${escapeHtml(item.uid)}">
            ${subtasksExpanded ? '▾' : '▸'} ${subtaskBtnLabel}
          </button>
          <button type="button" class="btn-ghost" data-action="toggle-details" data-uid="${escapeHtml(item.uid)}">
            ${detailsExpanded ? '▾ Hide' : '▸ Details'}
          </button>
        </div>
        <div class="card-footer-right">
          ${
            item.status === 'planned'
              ? `<button type="button" class="btn btn-run ${runDispatched ? 'is-dispatched' : ''}" data-action="run-planned" data-uid="${escapeHtml(item.uid)}" ${busy || runDispatched ? 'disabled' : ''}>${busy && busyKey === 'run' ? 'Sending…' : runDispatched ? '✓ Dispatched' : '▷ Run'}</button>`
              : item.status === 'waiting'
                ? `<button type="button" class="btn btn-run ${wakeDispatched ? 'is-dispatched' : ''}" data-action="wake-item" data-uid="${escapeHtml(item.uid)}" ${busy || wakeDispatched ? 'disabled' : ''}>${busy && busyKey === 'wake' ? 'Sending…' : wakeDispatched ? '✓ Dispatched' : '▷ Wake'}</button>`
                : ''
          }
          <button type="button" class="btn-ghost" data-action="open-chat" data-uid="${escapeHtml(item.uid)}" title="Open bot chat in Orca">${busyKey === 'chat' ? 'Opening…' : 'Chat ↗'}</button>
        </div>
      </div>
    </article>
  `
}

function renderPendingCreationCard(pc: PendingCreatedItem): string {
  return `
    <article class="card status-${pc.runImmediately ? 'in_progress' : 'planned'} is-pending-create">
      <div class="card-meta">
        <div class="card-meta-left">
          <span class="item-num">NEW</span>
          <span class="bot-tag">${escapeHtml(pc.botName)}</span>
        </div>
        <span class="age-tag">${escapeHtml(formatRelativeAge(pc.createdAt))}</span>
      </div>
      <h3 class="card-title">${escapeHtml(pc.title)}</h3>
      <div class="pending-badge">↻ Queued → ${escapeHtml(pc.botName)} (${pc.runImmediately ? 'starting' : 'planned'})</div>
      ${pc.doneMeans ? `<div class="age-tag">${escapeHtml(pc.doneMeans)}</div>` : ''}
    </article>
  `
}

function renderBoardView(items: KanbanItem[], pendingCreations: PendingCreatedItem[]): string {
  const visibleColumns = COLUMNS.filter((c) => state.doc.showDone || c.status !== 'done')

  return `
    <div class="board-columns">
      ${visibleColumns
        .map((col) => {
          const colItems = items.filter((i) => i.status === col.status)
          const colPending = pendingCreations.filter(
            (pc) =>
              (col.status === 'planned' && !pc.runImmediately) ||
              (col.status === 'in_progress' && pc.runImmediately)
          )
          const totalCount = colItems.length + colPending.length
          return `
            <section class="column col-${col.status}" data-drop-status="${col.cli}">
              <header class="column-header">
                <div class="col-title-wrap">
                  <span class="col-accent-bar"></span>
                  <span>${col.label}</span>
                </div>
                <span class="col-count">${totalCount}</span>
              </header>
              <div class="column-body" data-drop-status="${col.cli}" data-scroll-key="col-${col.status}">
                ${colPending.map(renderPendingCreationCard).join('')}
                ${
                  colItems.length > 0
                    ? colItems.map(renderKanbanCard).join('')
                    : colPending.length === 0
                      ? `<div class="column-empty">Drop items here</div>`
                      : ''
                }
              </div>
            </section>
          `
        })
        .join('')}
    </div>
  `
}

function renderListRow(item: KanbanItem): string {
  const busy = state.busyItemUids.has(item.uid)
  const busyKey = state.busyActionByUid[item.uid] ?? ''
  const subtasksExpanded = state.expandedSubtasks.has(item.uid)
  const detailsExpanded = state.expandedDetails.has(item.uid)
  const { done, total } = item.subtaskProgress
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  const runDispatched = hasActiveDispatch(item) && item.dispatchState?.kind === 'run'
  const wakeDispatched = hasActiveDispatch(item) && item.dispatchState?.kind === 'wake'

  return `
    <div class="list-row ${detailsExpanded ? 'is-expanded' : ''}" data-card-uid="${escapeHtml(item.uid)}">
      <div class="list-row-main">
        <div class="list-row-left">
          <span class="item-num">#${item.number}</span>
          <span class="bot-tag">${escapeHtml(item.botName)}</span>
          <span class="card-title">${escapeHtml(item.title)}</span>
          ${
            item.activeWorkers.length > 0
              ? `<span class="worker-badge"><span class="worker-dot"></span>${escapeHtml(item.activeWorkers[0].agent)} working</span>`
              : ''
          }
          ${renderDispatchPill(item, true)}
          ${
            item.pendingAction
              ? `<span class="pending-badge">↻ Syncing</span>`
              : ''
          }
        </div>
        <div class="list-row-right">
          ${
            total > 0
              ? `<div class="progress-row" style="width:110px">
                  <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                  <span class="progress-label">${done}/${total}</span>
                </div>`
              : ''
          }
          ${
            item.status === 'planned'
              ? `<button type="button" class="btn btn-run ${runDispatched ? 'is-dispatched' : ''}" data-action="run-planned" data-uid="${escapeHtml(item.uid)}" ${busy || runDispatched ? 'disabled' : ''}>${busy && busyKey === 'run' ? 'Sending…' : runDispatched ? '✓ Dispatched' : '▷ Run'}</button>`
              : item.status === 'waiting'
                ? `<button type="button" class="btn btn-run ${wakeDispatched ? 'is-dispatched' : ''}" data-action="wake-item" data-uid="${escapeHtml(item.uid)}" ${busy || wakeDispatched ? 'disabled' : ''}>${busy && busyKey === 'wake' ? 'Sending…' : wakeDispatched ? '✓ Dispatched' : '▷ Wake'}</button>`
                : ''
          }
          <select class="status-select" data-action="status-select" data-uid="${escapeHtml(item.uid)}" ${busy ? 'disabled' : ''}>
            ${COLUMNS.map(
              (c) =>
                `<option value="${c.cli}" ${item.status === c.status ? 'selected' : ''}>${c.label}</option>`
            ).join('')}
          </select>
          <button type="button" class="btn-ghost" data-action="toggle-subtasks-drawer" data-uid="${escapeHtml(item.uid)}">
            ${subtasksExpanded ? '▾' : '▸'} Subtasks
          </button>
          <button type="button" class="btn-ghost" data-action="toggle-details" data-uid="${escapeHtml(item.uid)}">
            ${detailsExpanded ? '▾ Hide' : '▸ Details'}
          </button>
          <button type="button" class="btn-ghost" data-action="open-chat" data-uid="${escapeHtml(item.uid)}">${busyKey === 'chat' ? 'Opening…' : 'Chat ↗'}</button>
        </div>
      </div>
      ${
        item.status === 'waiting' && item.waitingNote
          ? `<div class="waiting-box">${escapeHtml(item.waitingNote)}</div>`
          : ''
      }
      ${renderCardFeedback(item)}
      ${subtasksExpanded ? renderSubtasksSection(item) : ''}
      ${detailsExpanded ? renderDetailsSection(item) : ''}
    </div>
  `
}

function renderListView(items: KanbanItem[], pendingCreations: PendingCreatedItem[]): string {
  const needsItems = items.filter((i) => i.status === 'needs_you')
  const otherGroups = COLUMNS.filter(
    (c) => c.status !== 'needs_you' && (state.doc.showDone || c.status !== 'done')
  )

  const needsRail =
    needsItems.length > 0
      ? `
        <section class="needs-rail">
          <header class="needs-rail-header">
            <span>⚡ Needs you (${needsItems.length}) — Decisions blocking bots</span>
          </header>
          <div class="needs-rail-grid">
            ${needsItems.map(renderKanbanCard).join('')}
          </div>
        </section>
      `
      : ''

  const sections = otherGroups
    .map((group) => {
      const groupItems = items.filter((i) => i.status === group.status)
      const groupPending = pendingCreations.filter(
        (pc) =>
          (group.status === 'planned' && !pc.runImmediately) ||
          (group.status === 'in_progress' && pc.runImmediately)
      )
      return `
        <section class="list-section">
          <header class="list-section-header">
            <span>${group.label}</span>
            <span class="col-count">${groupItems.length + groupPending.length}</span>
          </header>
          <div>
            ${groupPending
              .map(
                (pc) => `
              <div class="list-row">
                <div class="list-row-main">
                  <div class="list-row-left">
                    <span class="item-num">NEW</span>
                    <span class="bot-tag">${escapeHtml(pc.botName)}</span>
                    <span class="card-title">${escapeHtml(pc.title)}</span>
                    <span class="pending-badge">↻ Queued → ${escapeHtml(pc.botName)}</span>
                  </div>
                </div>
              </div>`
              )
              .join('')}
            ${
              groupItems.length > 0
                ? groupItems.map(renderListRow).join('')
                : groupPending.length === 0
                  ? `<div class="list-row"><span class="age-tag">No items in ${group.label}.</span></div>`
                  : ''
            }
          </div>
        </section>
      `
    })
    .join('')

  return `<div class="list-view">${needsRail}${sections}</div>`
}

function renderModal(): string {
  const modal = state.modal
  if (!modal) return ''

  if (modal.kind === 'new-task') {
    const bots = state.board?.bots ?? []
    const defaultBot =
      state.doc.selectedBot !== 'all' ? state.doc.selectedBot : (bots[0]?.name ?? '')
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <form class="modal-card" data-form="new-task">
          <h2 class="modal-title">+ New Task</h2>
          <div class="field-group">
            <label class="field-label" for="nt-bot">Target Bot</label>
            <select id="nt-bot" name="botName" class="field-control" required>
              ${bots
                .map(
                  (b) =>
                    `<option value="${escapeHtml(b.name)}" ${b.name === defaultBot ? 'selected' : ''}>${escapeHtml(b.name)} (${escapeHtml(b.agent)})</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="nt-title">Title</label>
            <input id="nt-title" name="title" class="field-control" placeholder="What should this bot deliver?" required />
          </div>
          <div class="field-group">
            <label class="field-label" for="nt-done">Done means</label>
            <input id="nt-done" name="doneMeans" class="field-control" placeholder="Concrete verification criteria" />
          </div>
          <div class="field-group">
            <label class="field-label" for="nt-desc">Description (optional)</label>
            <textarea id="nt-desc" name="description" class="field-control" rows="3" placeholder="Context, links, constraints…"></textarea>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" data-action="close-modal">Cancel</button>
            <button type="submit" class="btn" data-submit-mode="planned">Create as Planned</button>
            <button type="submit" class="btn btn-primary" data-submit-mode="run">▷ Create &amp; Run</button>
          </div>
        </form>
      </div>
    `
  }

  if (modal.kind === 'waiting-note' && modal.item) {
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <form class="modal-card" data-form="waiting-note" data-uid="${escapeHtml(modal.item.uid)}">
          <h2 class="modal-title">Move #${modal.item.number} to Waiting</h2>
          <div class="age-tag">${escapeHtml(modal.item.title)}</div>
          <div class="field-group">
            <label class="field-label" for="wn-note">What is it waiting on? (required by Orca)</label>
            <input
              id="wn-note"
              name="note"
              class="field-control"
              value="${escapeHtml(modal.item.waitingNote || '')}"
              placeholder="e.g. Waiting for CI / teammate review / external reply"
              required
            />
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" data-action="close-modal">Cancel</button>
            <button type="submit" class="btn btn-primary">Move to Waiting</button>
          </div>
        </form>
      </div>
    `
  }

  if (modal.kind === 'force-done' && modal.item) {
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <form class="modal-card" data-form="force-done" data-uid="${escapeHtml(modal.item.uid)}">
          <h2 class="modal-title">Open work linked to #${modal.item.number}</h2>
          <div class="age-tag">Closing this item requires explicit force confirmation because live work is still attached:</div>
          <ul class="open-work-list">
            ${(modal.openWork ?? []).map((w) => `<li>${escapeHtml(w.label)}</li>`).join('')}
          </ul>
          <div class="field-group">
            <label class="field-label" for="fd-reason">Force-close reason</label>
            <input id="fd-reason" name="reason" class="field-control" placeholder="Why close with open linked work?" required />
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" data-action="close-modal">Keep Open</button>
            <button type="submit" class="btn btn-danger">Force Close as Done</button>
          </div>
        </form>
      </div>
    `
  }

  return ''
}

function render(): void {
  const root = document.getElementById('app')
  if (!root) return

  const board = state.board
  const summary = board?.summary ?? {
    totalOpen: 0,
    needsYou: 0,
    inProgress: 0,
    waiting: 0,
    planned: 0,
    done: 0,
    canceled: 0,
    activeWorkers: 0,
    botCount: 0
  }

  const filteredItems = board
    ? filterKanbanItems(board.items, {
        botName: state.doc.selectedBot,
        search: state.doc.search,
        showDone: state.doc.showDone
      })
    : []

  const filteredPending = (board?.pendingCreations ?? []).filter((pc) => {
    if (state.doc.selectedBot !== 'all' && pc.botName !== state.doc.selectedBot) return false
    const q = state.doc.search.trim().toLowerCase()
    if (q && !`${pc.title} ${pc.botName} ${pc.doneMeans ?? ''}`.toLowerCase().includes(q)) {
      return false
    }
    return true
  })

  const botPillsHtml = (board?.bots ?? [])
    .map((bot) => {
      const dotClass =
        bot.needsYouCount > 0 ? 'has-needs' : bot.activeWorkerCount > 0 ? 'has-workers' : ''
      const countClass = bot.needsYouCount > 0 ? 'is-needs' : ''
      return `
        <button
          type="button"
          class="bot-pill ${state.doc.selectedBot === bot.name ? 'is-active' : ''}"
          data-action="select-bot"
          data-bot="${escapeHtml(bot.name)}"
          title="${escapeHtml(bot.specialty)}"
        >
          <span class="bot-dot ${dotClass}"></span>
          <span>${escapeHtml(bot.name)}</span>
          <span class="bot-count ${countClass}">${bot.openCount}</span>
        </button>`
    })
    .join('')

  const activeFocusEl = document.activeElement as HTMLInputElement | null
  const activeFocusSelector =
    activeFocusEl?.id === 'search-box'
      ? '#search-box'
      : activeFocusEl?.dataset.draftReply
        ? `[data-draft-reply="${activeFocusEl.dataset.draftReply}"]`
        : activeFocusEl?.dataset.draftSubtask
          ? `[data-draft-subtask="${activeFocusEl.dataset.draftSubtask}"]`
          : null
  const selStart = activeFocusEl && 'selectionStart' in activeFocusEl ? activeFocusEl.selectionStart : null
  const selEnd = activeFocusEl && 'selectionEnd' in activeFocusEl ? activeFocusEl.selectionEnd : selStart

  const activeEnv = (board?.environment ?? '').trim()
  const envBadgeHtml = activeEnv
    ? `<span class="env-badge" title="Monitoring paired Orca environment">Env: ${escapeHtml(activeEnv)}</span>`
    : ''

  const nextHtml = `
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand-group">
          <div class="brand-badge">
            <span class="brand-icon">▦</span>
            <span>ORCA FLEET KANBAN</span>
          </div>
          ${envBadgeHtml}
          <div class="stat-strip">
            <span class="stat-chip ${summary.needsYou > 0 ? 'is-needs' : ''}">${summary.needsYou} Needs you</span>
            <span class="stat-chip ${summary.inProgress > 0 ? 'is-active' : ''}">${summary.inProgress} Active</span>
            <span class="stat-chip">${summary.activeWorkers} Live workers</span>
            <span class="stat-chip">${summary.planned} Planned</span>
          </div>
        </div>

        <div class="controls-group">
          <div class="search-wrap">
            <input
              id="search-box"
              class="search-input"
              type="search"
              placeholder="Filter #id, title, bot…"
              value="${escapeHtml(state.doc.search)}"
            />
          </div>

          <div class="segmented" role="group" aria-label="View mode">
            <button type="button" class="${state.doc.view === 'list' ? 'is-active' : ''}" data-action="set-view" data-view="list">List</button>
            <button type="button" class="${state.doc.view === 'board' ? 'is-active' : ''}" data-action="set-view" data-view="board">Board</button>
          </div>

          <button type="button" class="btn btn-toggle ${state.doc.showDone ? 'is-on' : ''}" data-action="toggle-done">
            ${state.doc.showDone ? '✓ Done' : 'Show Done'}
          </button>

          <button type="button" class="btn" data-action="refresh" ${state.loading || state.refreshing ? 'disabled' : ''}>
            ${state.loading || state.refreshing ? 'Syncing…' : '↻ Refresh'}
          </button>

          <button type="button" class="btn btn-primary" data-action="open-new-task">+ New Task</button>
        </div>
      </div>

      <div class="bot-strip" data-scroll-key="bot-strip">
        <button
          type="button"
          class="bot-pill ${state.doc.selectedBot === 'all' ? 'is-active' : ''}"
          data-action="select-bot"
          data-bot="all"
        >
          <span>All Bots</span>
          <span class="bot-count">${summary.totalOpen}</span>
        </button>
        ${botPillsHtml}
      </div>
    </header>

    ${
      state.notice
        ? `<div class="notice-bar is-${state.notice.tone}" role="status">
            <span>${escapeHtml(state.notice.text)}</span>
            <div class="notice-actions">
              ${
                state.notice.openChat
                  ? `<button type="button" class="btn" data-action="notice-open-chat" data-bot="${escapeHtml(state.notice.openChat.botName)}" data-bot-id="${escapeHtml(state.notice.openChat.botId ?? '')}" data-chat-id="${escapeHtml(state.notice.openChat.chatId ?? '')}">Open Chat ↗</button>`
                  : ''
              }
              <button type="button" class="btn-ghost" data-action="dismiss-notice">×</button>
            </div>
          </div>`
        : ''
    }

    <main class="main-viewport" data-scroll-key="main-viewport">
      ${
        !board && state.loading
          ? `<div class="boot-state"><span class="boot-dot"></span><span>Loading fleet items across all bots…</span></div>`
          : state.doc.view === 'list'
            ? renderListView(filteredItems, filteredPending)
            : renderBoardView(filteredItems, filteredPending)
      }
    </main>

    ${renderModal()}
  `

  const result = renderPreservingScroll({
    root,
    html: nextHtml,
    lastHtml: lastRenderedHtml,
    win: typeof window !== 'undefined' ? window : null,
    afterSwap: () => {
      if (!activeFocusSelector) return
      const nextEl = root.querySelector(activeFocusSelector) as HTMLInputElement | null
      if (!nextEl) return
      nextEl.focus({ preventScroll: true })
      if (typeof selStart === 'number') {
        try {
          nextEl.setSelectionRange(selStart, typeof selEnd === 'number' ? selEnd : selStart)
        } catch {
          // ignore non-text inputs
        }
      }
    }
  })
  lastRenderedHtml = result.html
}

function resolveEventElement(eventTarget: EventTarget | null): HTMLElement | null {
  if (!eventTarget) return null
  if (typeof (eventTarget as HTMLElement).closest === 'function') {
    return eventTarget as HTMLElement
  }
  const parent = (eventTarget as { parentElement?: HTMLElement | null }).parentElement
  return parent && typeof parent.closest === 'function' ? parent : null
}

function toggleCardDetails(uid: string): void {
  if (!uid) return
  if (state.expandedDetails.has(uid)) state.expandedDetails.delete(uid)
  else state.expandedDetails.add(uid)
  render()
}

function wireEvents(): void {
  const root = document.getElementById('app')
  if (!root || wiredRoot === root) return
  wiredRoot = root

  let lastSubmitMode: 'planned' | 'run' = 'planned'

  root.addEventListener('click', (event) => {
    const target = resolveEventElement(event.target)
    if (!target) return
    const btn = target.closest<HTMLElement>('[data-action], [data-submit-mode]')
    if (!btn) {
      // Clicking anywhere on a card body/title/header (outside interactive form controls)
      // immediately expands/collapses its detail inspector drawer.
      if (target.closest('button, a, input, textarea, select, label, form')) return
      const selectedText =
        typeof window !== 'undefined' && typeof window.getSelection === 'function'
          ? (window.getSelection()?.toString() ?? '').trim()
          : ''
      if (selectedText.length > 0) return
      const card = target.closest<HTMLElement>('[data-card-uid]')
      const uid = card?.dataset.cardUid ?? ''
      if (uid && getItemByUid(uid)) {
        toggleCardDetails(uid)
      }
      return
    }

    if (btn.dataset.submitMode === 'planned' || btn.dataset.submitMode === 'run') {
      lastSubmitMode = btn.dataset.submitMode
      return
    }

    const action = btn.dataset.action
    if (!action) return

    if (action === 'close-modal-backdrop' && event.target !== btn) return

    switch (action) {
      case 'select-bot': {
        const bot = btn.dataset.bot ?? 'all'
        updateDoc({ selectedBot: bot })
        break
      }
      case 'set-view': {
        const view = btn.dataset.view === 'list' ? 'list' : 'board'
        updateDoc({ view })
        break
      }
      case 'toggle-done': {
        updateDoc({ showDone: !state.doc.showDone })
        break
      }
      case 'refresh': {
        void triggerBackgroundRefresh(true)
        break
      }
      case 'open-new-task': {
        state.modal = { kind: 'new-task' }
        render()
        break
      }
      case 'close-modal':
      case 'close-modal-backdrop': {
        state.modal = null
        render()
        break
      }
      case 'dismiss-notice': {
        state.notice = null
        render()
        break
      }
      case 'dismiss-card-notice': {
        const uid = btn.dataset.uid ?? ''
        if (uid) clearCardNotice(uid)
        break
      }
      case 'run-planned': {
        const item = getItemByUid(btn.dataset.uid ?? '')
        if (item) void runPlanned(item)
        break
      }
      case 'wake-item': {
        const item = getItemByUid(btn.dataset.uid ?? '')
        if (item) void moveItemToStatus(item, 'in-progress', { wake: true })
        break
      }
      case 'quick-reply': {
        const item = getItemByUid(btn.dataset.uid ?? '')
        const dIdx = Number(btn.dataset.decisionIdx)
        const oIdx = Number(btn.dataset.optionIdx)
        const matchedDecision =
          Number.isInteger(dIdx) && dIdx >= 0 ? item?.question?.decisions[dIdx] : undefined
        const matchedOption =
          Number.isInteger(oIdx) && oIdx >= 0 ? matchedDecision?.options[oIdx] : undefined
        const answer = matchedOption?.label ?? btn.dataset.answer ?? ''
        const prompt = matchedDecision?.prompt ?? btn.dataset.prompt ?? ''
        const actionKey =
          Number.isInteger(dIdx) && Number.isInteger(oIdx)
            ? `reply:${dIdx}:${oIdx}`
            : 'reply'
        if (item && answer) void answerNeedsYou(item, answer, prompt, actionKey)
        break
      }
      case 'toggle-subtasks-drawer': {
        const uid = btn.dataset.uid ?? ''
        if (state.expandedSubtasks.has(uid)) state.expandedSubtasks.delete(uid)
        else state.expandedSubtasks.add(uid)
        render()
        break
      }
      case 'toggle-details': {
        toggleCardDetails(btn.dataset.uid ?? '')
        break
      }
      case 'delete-subtask': {
        const uid = btn.dataset.uid ?? ''
        const subtaskId = btn.dataset.subtaskId ?? ''
        if (uid && subtaskId) void deleteSubtask(uid, subtaskId)
        break
      }
      case 'open-chat': {
        const item = getItemByUid(btn.dataset.uid ?? '')
        if (item) void openBotChat(item, item.uid)
        break
      }
      case 'notice-open-chat': {
        const botName = btn.dataset.bot ?? ''
        const botId = btn.dataset.botId || null
        const chatId = btn.dataset.chatId || null
        const sourceUid = btn.dataset.sourceUid || undefined
        if (botName) void openBotChat({ botName, botId, chatId }, sourceUid)
        break
      }
      case 'open-external': {
        const url = btn.dataset.url ?? ''
        if (url && orca.shell) {
          void orca.shell.openExternal(url).catch((err) => {
            setNotice('error', err instanceof Error ? err.message : 'Could not open external URL')
          })
        }
        break
      }
    }
  })

  root.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement | null
    if (!target) return
    if (target.id === 'search-box') {
      updateDoc({ search: target.value })
      return
    }
    if (target.dataset.draftReply) {
      state.customReplies[target.dataset.draftReply] = target.value
      return
    }
    if (target.dataset.draftSubtask) {
      state.subtaskDrafts[target.dataset.draftSubtask] = target.value
    }
  })

  root.addEventListener('change', (event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement | null
    if (!target) return
    const action = target.dataset.action
    if (action === 'toggle-subtask') {
      const uid = target.dataset.uid ?? ''
      const subtaskId = target.dataset.subtaskId ?? ''
      if (uid && subtaskId) void toggleSubtask(uid, subtaskId)
    } else if (action === 'status-select') {
      const uid = target.dataset.uid ?? ''
      const item = getItemByUid(uid)
      const toCli = target.value as CliStatus
      if (item && toCli !== toCliStatus(item.status)) {
        void moveItemToStatus(item, toCli)
      }
    }
  })

  root.addEventListener('submit', (event) => {
    event.preventDefault()
    const form = event.target as HTMLFormElement | null
    if (!form) return
    const kind = form.dataset.form
    const readField = (name: string): string => {
      if (typeof FormData === 'function') {
        try {
          const val = new FormData(form).get(name)
          if (typeof val === 'string') return val
        } catch {
          // fallback for lightweight test DOMs
        }
      }
      const el = form.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
        `[name="${name}"]`
      )
      return el?.value ?? ''
    }

    if (kind === 'custom-reply') {
      const uid = form.dataset.uid ?? ''
      const item = getItemByUid(uid)
      const answer = readField('answer') || state.customReplies[uid] || ''
      if (item) {
        void answerNeedsYou(item, answer, form.dataset.prompt, 'custom-reply')
      }
      return
    }

    if (kind === 'add-subtask') {
      const uid = form.dataset.uid ?? ''
      const text = readField('text') || state.subtaskDrafts[uid] || ''
      if (uid && text.trim()) void addSubtask(uid, text)
      return
    }

    if (kind === 'new-task') {
      const botName = readField('botName').trim()
      const title = readField('title').trim()
      const doneMeans = readField('doneMeans').trim()
      const description = readField('description').trim()
      const runImmediately = lastSubmitMode === 'run'
      lastSubmitMode = 'planned'
      if (!botName || !title) return
      state.modal = null
      render()
      void orca.plugin
        .request('fleet.createPlannedItem', {
          botName,
          title,
          doneMeans: doneMeans || undefined,
          description: description || undefined,
          runImmediately
        })
        .then((res) => {
          if (res.board) state.board = res.board
          if (!res.ok) {
            setNotice(
              res.requiresChat ? 'warning' : 'error',
              res.message,
              res.requiresChat
                ? { botName: res.botName ?? botName, chatId: res.chatId ?? null }
                : undefined
            )
            return
          }
          setNotice('ok', res.message)
        })
        .catch((err) => {
          setNotice('error', err instanceof Error ? err.message : 'Failed to create task')
        })
      return
    }

    if (kind === 'waiting-note') {
      const item = getItemByUid(form.dataset.uid ?? '')
      const note = readField('note').trim()
      if (item && note) {
        state.modal = null
        void moveItemToStatus(item, 'waiting', { note })
      }
      return
    }

    if (kind === 'force-done') {
      const item = getItemByUid(form.dataset.uid ?? '')
      const reason = readField('reason').trim()
      if (item && reason) {
        state.modal = null
        void moveItemToStatus(item, 'done', { force: true, reason })
      }
    }
  })

  // HTML5 Drag-and-Drop between Kanban columns
  root.addEventListener('dragstart', (event) => {
    const target = event.target as HTMLElement | null
    const card = target?.closest<HTMLElement>('[data-card-uid]')
    if (!card || !event.dataTransfer) return
    const uid = card.dataset.cardUid ?? ''
    state.dragItemUid = uid
    event.dataTransfer.setData('text/plain', uid)
    event.dataTransfer.effectAllowed = 'move'
    card.classList.add('is-dragging')
  })

  root.addEventListener('dragend', () => {
    state.dragItemUid = null
    root.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'))
    root.querySelectorAll('.is-dragging').forEach((el) => el.classList.remove('is-dragging'))
  })

  root.addEventListener('dragover', (event) => {
    const target = event.target as HTMLElement | null
    const col = target?.closest<HTMLElement>('[data-drop-status]')
    if (!col) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    const section = col.closest<HTMLElement>('.column')
    if (section && !section.classList.contains('is-drop-target')) {
      root.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'))
      section.classList.add('is-drop-target')
    }
  })

  root.addEventListener('drop', (event) => {
    const target = event.target as HTMLElement | null
    const col = target?.closest<HTMLElement>('[data-drop-status]')
    if (!col) return
    event.preventDefault()
    root.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'))
    const toCli = col.dataset.dropStatus as CliStatus
    const uid = event.dataTransfer?.getData('text/plain') || state.dragItemUid || ''
    state.dragItemUid = null
    const item = getItemByUid(uid)
    if (!item) return
    if (toCli === toCliStatus(item.status)) return
    void moveItemToStatus(item, toCli)
  })
}

async function boot(): Promise<void> {
  wireEvents()

  orca.on('theme', ({ colorScheme }) => {
    document.documentElement.classList.toggle('light', colorScheme === 'light')
    document.documentElement.classList.toggle('dark', colorScheme === 'dark')
  })

  orca.plugin.on('fleet.boardUpdated', (nextBoard) => {
    state.board = nextBoard
    state.loading = false
    state.refreshing = false
    render()
  })

  // Only show the cold-start loading state if initial fetch exceeds 120ms;
  // warmed worker cache paints instantaneously with zero loading flash.
  const coldLoaderTimer = setTimeout(() => {
    if (!state.board && state.loading) {
      render()
    }
  }, 120)

  try {
    await loadBoardCachedFirst({
      loadDoc: async () => {
        if (!orca.document) return
        try {
          docSession = await startBoardDocumentSession()
          state.doc = docSession.value
          docSession.onReplace((nextDoc) => {
            state.doc = nextDoc
            render()
          })
        } catch {
          // fallback to defaults
        }
      },
      getBoardState: (input) => orca.plugin.request('fleet.getBoardState', input),
      triggerRefresh: () => orca.plugin.request('fleet.refresh'),
      onInitialBoard: (board) => {
        clearTimeout(coldLoaderTimer)
        state.board = board
        state.loading = false
        render()
      },
      onRefreshStart: () => {
        state.refreshing = true
        render()
      },
      onRefreshedBoard: (freshBoard) => {
        state.board = freshBoard
        state.loading = false
      },
      onRefreshError: (err) => {
        setNotice('error', err instanceof Error ? err.message : 'Failed to refresh fleet board')
      },
      onRefreshEnd: () => {
        state.refreshing = false
        render()
      }
    })
  } catch (err) {
    clearTimeout(coldLoaderTimer)
    state.loading = false
    setNotice('error', err instanceof Error ? err.message : 'Failed to load fleet board')
  }
}

export const __boardTestApi = {
  state,
  render,
  wireEvents,
  boot,
  resetState(): void {
    state.board = null
    state.doc = { ...DEFAULT_BOARD_DOC, collapsedColumns: [] }
    state.loading = false
    state.refreshing = false
    state.busyItemUids.clear()
    state.busyActionByUid = {}
    state.expandedDetails.clear()
    state.expandedSubtasks.clear()
    state.customReplies = {}
    state.subtaskDrafts = {}
    state.cardNotices = {}
    state.notice = null
    state.modal = null
    state.dragItemUid = null
    lastRenderedHtml = null
    wiredRoot = null
    if (noticeTimer) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
  }
}

if (typeof document !== 'undefined' && document.getElementById('app')) {
  void boot()
}
