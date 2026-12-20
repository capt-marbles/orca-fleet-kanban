// Right-sidebar companion panel for Orca Fleet Kanban (Orca native TSX components).
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  Link,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type PanelContext
} from 'orca'
import { filterKanbanItems } from './fleet-model.ts'
import type { BoardState, KanbanItem } from './protocol.ts'

export const SHORT_OPTION_MAX_CHARS = 34

export function formatShortOptionButtonLabel(label: string, recommended: boolean): string {
  return recommended ? `${label} (Recommended)` : label
}

export function isShortOptionLabel(label: string, recommended: boolean): boolean {
  return formatShortOptionButtonLabel(label, recommended).length <= SHORT_OPTION_MAX_CHARS
}

interface NoticeTarget {
  botName: string
  botId?: string | null
  chatId: string | null
}

interface CardFeedback {
  tone: 'accent' | 'success' | 'warning' | 'danger'
  text: string
  openChat?: NoticeTarget
}

const boardAtom = atom<BoardState | null>(null)
const loadingAtom = atom<boolean>(true)
const errorAtom = atom<string | null>(null)
const noticeAtom = atom<{
  tone: 'success' | 'warning' | 'danger'
  text: string
  openChat?: NoticeTarget
} | null>(null)
const busyUidsAtom = atom<Record<string, boolean>>({})
const expandedUidsAtom = atom<Record<string, boolean>>({})
const cardFeedbackAtom = atom<Record<string, CardFeedback>>({})

const selectedBotAtom = atom('selectedBot', 'all', { persist: 'plugin' })
const activeTabAtom = atom('activeTab', 'in_progress', { persist: 'plugin' })
const searchAtom = atom<string>('')
const replyDraftsAtom = atom<Record<string, string>>({})

const newTaskBotAtom = atom<string>('')
const newTaskTitleAtom = atom<string>('')
const newTaskDoneMeansAtom = atom<string>('')
const creatingAtom = atom<boolean>(false)

async function refreshBoard(forceRefresh = true): Promise<void> {
  set(loadingAtom, true)
  set(errorAtom, null)
  try {
    const next = await plugin.request('fleet.getBoardState', {
      includeDone: false,
      forceRefresh
    })
    set(boardAtom, next)
    if (!read(newTaskBotAtom) && next.bots.length > 0) {
      set(newTaskBotAtom, next.bots[0].name)
    }
  } catch (err) {
    set(errorAtom, err instanceof Error ? err.message : 'Failed to load fleet board')
  } finally {
    set(loadingAtom, false)
  }
}

async function openFullBoard(): Promise<void> {
  try {
    const res = await plugin.request('fleet.openBoard')
    if (res.opened) {
      set(noticeAtom, { tone: 'success', text: 'Opened Fleet Kanban Board.' })
    } else {
      set(noticeAtom, { tone: 'danger', text: res.error ?? 'Could not open Fleet Kanban Board.' })
    }
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Could not open Fleet Kanban Board.'
    })
  }
}

function setItemBusy(uid: string, busy: boolean): void {
  update(busyUidsAtom, (prev) => {
    const next = { ...prev }
    if (busy) next[uid] = true
    else delete next[uid]
    return next
  })
}

function setCardFeedback(uid: string, feedback: CardFeedback | null): void {
  update(cardFeedbackAtom, (prev) => {
    const next = { ...prev }
    if (feedback) next[uid] = feedback
    else delete next[uid]
    return next
  })
}

function toggleCardExpanded(uid: string): void {
  update(expandedUidsAtom, (prev) => {
    const next = { ...prev }
    if (next[uid]) delete next[uid]
    else next[uid] = true
    return next
  })
}

function hasActiveDispatch(item: KanbanItem): boolean {
  return Boolean(item.dispatchState && item.dispatchState.status !== 'failed')
}

function updatePostActionFeedback(
  uid: string,
  res: { dispatched?: boolean; message: string; board?: BoardState | null }
): void {
  const refreshed = res.board?.items.find((i) => i.uid === uid)
  if (res.dispatched && refreshed?.dispatchState) {
    setCardFeedback(uid, null)
  } else {
    setCardFeedback(uid, { tone: 'success', text: res.message })
  }
}

async function answerNeedsYou(item: KanbanItem, answer: string, prompt?: string): Promise<void> {
  const trimmed = answer.trim()
  if (!trimmed) {
    setCardFeedback(item.uid, {
      tone: 'warning',
      text: 'Type a custom reply first or click an option above.'
    })
    return
  }
  if (read(busyUidsAtom)[item.uid]) return
  setItemBusy(item.uid, true)
  setCardFeedback(item.uid, {
    tone: 'accent',
    text: `Sending "${trimmed}" to ${item.botName}…`
  })
  try {
    const res = await plugin.request('fleet.answerNeedsYou', {
      number: item.number,
      uid: item.uid,
      botName: item.botName,
      title: item.title,
      expectedVersion: item.version,
      answer: trimmed,
      questionPrompt: prompt
    })
    if (res.board) set(boardAtom, res.board)
    if (!res.ok) {
      const openChatTarget = res.requiresChat
        ? {
            botName: res.botName ?? item.botName,
            botId: item.botId,
            chatId: res.chatId ?? item.chatId
          }
        : undefined
      const tone = res.requiresChat ? 'warning' : 'danger'
      setCardFeedback(item.uid, { tone, text: res.message, openChat: openChatTarget })
      set(noticeAtom, { tone, text: res.message, openChat: openChatTarget })
      return
    }
    update(replyDraftsAtom, (prev) => {
      const next = { ...prev }
      delete next[item.uid]
      return next
    })
    updatePostActionFeedback(item.uid, res)
    set(noticeAtom, { tone: 'success', text: res.message })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to send reply'
    setCardFeedback(item.uid, { tone: 'danger', text: msg })
    set(noticeAtom, { tone: 'danger', text: msg })
  } finally {
    setItemBusy(item.uid, false)
  }
}

async function runPlannedItem(item: KanbanItem): Promise<void> {
  if (read(busyUidsAtom)[item.uid]) return
  setItemBusy(item.uid, true)
  setCardFeedback(item.uid, {
    tone: 'accent',
    text: `Sending Run for #${item.number} to ${item.botName}…`
  })
  try {
    const res = await plugin.request('fleet.runPlannedItem', {
      number: item.number,
      uid: item.uid,
      botName: item.botName,
      title: item.title,
      expectedVersion: item.version,
      doneMeans: item.doneMeans
    })
    if (res.board) set(boardAtom, res.board)
    if (!res.ok) {
      const openChatTarget = res.requiresChat
        ? {
            botName: res.botName ?? item.botName,
            botId: item.botId,
            chatId: res.chatId ?? item.chatId
          }
        : undefined
      const tone = res.requiresChat ? 'warning' : 'danger'
      setCardFeedback(item.uid, { tone, text: res.message, openChat: openChatTarget })
      set(noticeAtom, { tone, text: res.message, openChat: openChatTarget })
      return
    }
    updatePostActionFeedback(item.uid, res)
    set(noticeAtom, { tone: 'success', text: res.message })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to wake bot'
    setCardFeedback(item.uid, { tone: 'danger', text: msg })
    set(noticeAtom, { tone: 'danger', text: msg })
  } finally {
    setItemBusy(item.uid, false)
  }
}

async function wakeWaitingItem(item: KanbanItem): Promise<void> {
  if (read(busyUidsAtom)[item.uid]) return
  setItemBusy(item.uid, true)
  setCardFeedback(item.uid, {
    tone: 'accent',
    text: `Sending Wake for #${item.number} to ${item.botName}…`
  })
  try {
    const res = await plugin.request('fleet.moveItem', {
      number: item.number,
      uid: item.uid,
      botName: item.botName,
      expectedVersion: item.version,
      toStatus: 'in-progress',
      wake: true
    })
    if (res.board) set(boardAtom, res.board)
    if (!res.ok) {
      const openChatTarget = res.requiresChat
        ? {
            botName: res.botName ?? item.botName,
            botId: item.botId,
            chatId: res.chatId ?? item.chatId
          }
        : undefined
      const tone = res.requiresChat ? 'warning' : 'danger'
      setCardFeedback(item.uid, { tone, text: res.message, openChat: openChatTarget })
      set(noticeAtom, { tone, text: res.message, openChat: openChatTarget })
      return
    }
    updatePostActionFeedback(item.uid, res)
    set(noticeAtom, { tone: 'success', text: res.message })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to wake waiting item'
    setCardFeedback(item.uid, { tone: 'danger', text: msg })
    set(noticeAtom, { tone: 'danger', text: msg })
  } finally {
    setItemBusy(item.uid, false)
  }
}

async function openChat(
  target: { botName: string; botId?: string | null; chatId?: string | null },
  sourceUid?: string
): Promise<void> {
  if (sourceUid) {
    setCardFeedback(sourceUid, {
      tone: 'accent',
      text: `Opening ${target.botName} Chat…`
    })
  }
  try {
    const res = await plugin.request('fleet.openBotChat', {
      botName: target.botName,
      botId: target.botId ?? null,
      chatId: target.chatId ?? null
    })
    if (!res.opened) {
      const msg = res.error ?? `Could not open chat for ${target.botName}`
      if (sourceUid) setCardFeedback(sourceUid, { tone: 'danger', text: msg })
      set(noticeAtom, { tone: 'danger', text: msg })
      return
    }
    const okMsg = `Opened ${target.botName} Chat.`
    if (sourceUid) setCardFeedback(sourceUid, { tone: 'success', text: okMsg })
    set(noticeAtom, { tone: 'success', text: okMsg })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Could not open bot chat'
    if (sourceUid) setCardFeedback(sourceUid, { tone: 'danger', text: msg })
    set(noticeAtom, { tone: 'danger', text: msg })
  }
}

async function createPlannedTask(): Promise<void> {
  const board = read(boardAtom)
  const botName = read(newTaskBotAtom) || board?.bots[0]?.name || ''
  const title = read(newTaskTitleAtom).trim()
  const doneMeans = read(newTaskDoneMeansAtom).trim()
  if (!botName || !title || read(creatingAtom)) return
  set(creatingAtom, true)
  try {
    const res = await plugin.request('fleet.createPlannedItem', {
      botName,
      title,
      doneMeans: doneMeans || undefined,
      runImmediately: false
    })
    if (res.board) set(boardAtom, res.board)
    if (!res.ok) {
      set(noticeAtom, {
        tone: res.requiresChat ? 'warning' : 'danger',
        text: res.message,
        openChat: res.requiresChat
          ? { botName: res.botName ?? botName, chatId: res.chatId ?? null }
          : undefined
      })
      return
    }
    set(newTaskTitleAtom, '')
    set(newTaskDoneMeansAtom, '')
    set(noticeAtom, { tone: 'success', text: res.message })
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Failed to create planned task'
    })
  } finally {
    set(creatingAtom, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('fleet.boardUpdated', (next) => {
      set(boardAtom, next)
      set(loadingAtom, false)
      if (!read(newTaskBotAtom) && next.bots.length > 0) {
        set(newTaskBotAtom, next.bots[0].name)
      }
    })
  )
  void refreshBoard(false)
}

function renderDispatchBadge(item: KanbanItem) {
  const ds = item.dispatchState
  if (!ds) return null
  const tone =
    ds.status === 'failed' ? 'danger' : ds.status === 'dispatched' ? 'success' : 'accent'
  const pillLabel =
    ds.status === 'queued'
      ? 'Queued'
      : ds.status === 'claiming'
        ? 'Claiming'
        : ds.status === 'dispatched'
          ? 'Dispatched'
          : 'Failed'
  const answerSuffix = ds.kind === 'answer' && ds.answer ? ` · "${ds.answer}"` : ''
  const detailText =
    ds.status === 'failed'
      ? ds.error || 'Dispatch failed — retry or Open Chat'
      : ds.status === 'dispatched'
        ? `Dispatched to ${item.botName}${answerSuffix}`
        : `Queued → Dispatched to ${item.botName}${answerSuffix}`

  return (
    <Box
      direction="column"
      gap="xs"
      padding="xs"
      border={tone}
      radius="sm"
      background="muted"
      width="100%"
      minWidth={0}
    >
      <Row gap="xs" align="center" wrap>
        <Badge tone={tone}>{pillLabel}</Badge>
        <Text size="xs" tone={tone} weight="medium">
          {detailText}
        </Text>
      </Row>
    </Box>
  )
}

function renderCardFeedbackBanner(uid: string, feedback: CardFeedback | undefined) {
  if (!feedback) return null
  return (
    <Box
      direction="column"
      gap="xs"
      padding="xs"
      border={feedback.tone}
      radius="sm"
      background="muted"
      width="100%"
      minWidth={0}
    >
      <Text size="xs" tone={feedback.tone} weight="medium">
        {feedback.text}
      </Text>
      <Row justify="end" gap="xs" wrap>
        {feedback.openChat ? (
          <Button
            size="xs"
            variant="outline"
            icon="open-external"
            onPress={() => openChat(feedback.openChat!, uid)}
          >
            Open Chat
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onPress={() => setCardFeedback(uid, null)}>
          Dismiss
        </Button>
      </Row>
    </Box>
  )
}

function renderCardDetails(item: KanbanItem) {
  const externalLinks = item.links.filter(
    (l) => typeof l.url === 'string' && /^https?:\/\//i.test(l.url)
  )
  const hasAnyDetail =
    Boolean(item.doneMeans) ||
    Boolean(item.description) ||
    Boolean(item.question?.context) ||
    Boolean(item.closeNote) ||
    item.subtasks.length > 0 ||
    externalLinks.length > 0

  return (
    <Box
      direction="column"
      gap="xs"
      padding="xs"
      border
      radius="sm"
      background="muted"
      width="100%"
      minWidth={0}
    >
      <Text size="xs" muted>
        {`${item.botName} (${item.botAgent}) · v${item.version}`}
      </Text>
      {item.question?.context ? (
        <Stack gap="none">
          <Text size="xs" weight="semibold">
            Context
          </Text>
          <Text size="xs">{item.question.context}</Text>
        </Stack>
      ) : null}
      {item.doneMeans ? (
        <Stack gap="none">
          <Text size="xs" weight="semibold">
            Done means
          </Text>
          <Text size="xs">{item.doneMeans}</Text>
        </Stack>
      ) : null}
      {item.description ? (
        <Stack gap="none">
          <Text size="xs" weight="semibold">
            Description
          </Text>
          <Text size="xs">{item.description}</Text>
        </Stack>
      ) : null}
      {item.closeNote ? (
        <Stack gap="none">
          <Text size="xs" weight="semibold">
            Close note
          </Text>
          <Text size="xs">{item.closeNote}</Text>
        </Stack>
      ) : null}
      {item.subtasks.length > 0 ? (
        <Stack gap="none">
          <Text size="xs" weight="semibold">
            Subtasks
          </Text>
          {item.subtasks.map((st) => (
            <Text key={st.id} size="xs" muted={st.done}>
              {`${st.done ? '✓' : '○'} ${st.text}`}
            </Text>
          ))}
        </Stack>
      ) : null}
      {externalLinks.length > 0 ? (
        <Stack gap="none">
          <Text size="xs" weight="semibold">
            Links
          </Text>
          {externalLinks.map((l) => (
            <Link key={`${l.kind}-${l.ref}`} href={l.url ?? undefined}>
              {l.title || l.ref}
            </Link>
          ))}
        </Stack>
      ) : null}
      {!hasAnyDetail ? (
        <Text size="xs" muted>
          No extra details recorded — open bot chat for full thread.
        </Text>
      ) : null}
    </Box>
  )
}

function renderNeedsYouCard(
  item: KanbanItem,
  isBusy: boolean,
  isExpanded: boolean,
  feedback: CardFeedback | undefined,
  draft: string
) {
  const primaryDecision = item.question?.decisions[0]
  const extraDecisions = Math.max(0, (item.question?.decisions.length ?? 0) - 1)
  const dispatched = hasActiveDispatch(item)
  const locked = isBusy || dispatched
  const submittedAnswer =
    dispatched && item.dispatchState?.kind === 'answer' ? (item.dispatchState.answer ?? '').trim() : ''

  return (
    <Box
      key={`needs-${item.uid}`}
      direction="column"
      gap="xs"
      padding="sm"
      border="warning"
      radius="md"
      background="card"
      width="100%"
      minWidth={0}
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone="warning">#{item.number}</Badge>
          <Badge tone="neutral">{item.botName}</Badge>
        </Row>
        <RelativeTime at={item.lastActivityAt} muted />
      </Row>

      <Link onPress={() => toggleCardExpanded(item.uid)}>{item.title}</Link>

      {renderDispatchBadge(item)}

      {item.pendingAction ? (
        <Text size="xs" tone="accent" weight="medium">
          Sent reply — syncing with {item.botName}
        </Text>
      ) : null}

      {primaryDecision ? (
        <Stack gap="xs">
          <Text size="xs" weight="medium">
            {primaryDecision.prompt}
          </Text>
          <Stack gap="xs">
            {primaryDecision.options.map((opt, idx) => {
              const isSubmittedOption = Boolean(submittedAnswer && opt.label.trim() === submittedAnswer)
              return isShortOptionLabel(opt.label, opt.recommended) ? (
                <Button
                  key={`opt-${item.uid}-${idx}`}
                  size="xs"
                  variant={isSubmittedOption || opt.recommended ? 'solid' : 'outline'}
                  tone={isSubmittedOption ? 'success' : opt.recommended ? 'warning' : 'neutral'}
                  disabled={locked}
                  tooltip={opt.detail}
                  onPress={() => answerNeedsYou(item, opt.label, primaryDecision.prompt)}
                >
                  {isSubmittedOption
                    ? `${opt.label} (Dispatched ✓)`
                    : formatShortOptionButtonLabel(opt.label, opt.recommended)}
                </Button>
              ) : (
                <Box
                  key={`opt-${item.uid}-${idx}`}
                  direction="column"
                  gap="xs"
                  padding="xs"
                  border={isSubmittedOption ? 'success' : opt.recommended ? 'warning' : true}
                  radius="sm"
                  background={isSubmittedOption || opt.recommended ? 'muted' : 'none'}
                  width="100%"
                  minWidth={0}
                >
                  <Link
                    onPress={() => {
                      if (!locked) void answerNeedsYou(item, opt.label, primaryDecision.prompt)
                    }}
                  >
                    {opt.label}
                  </Link>
                  {opt.detail ? (
                    <Text size="xs" muted>
                      {opt.detail}
                    </Text>
                  ) : null}
                  <Row justify="between" align="center" gap="xs" wrap>
                    {isSubmittedOption ? (
                      <Badge tone="success">Dispatched ✓</Badge>
                    ) : opt.recommended ? (
                      <Badge tone="warning">Recommended</Badge>
                    ) : (
                      <Text size="xs" muted>
                        Option {idx + 1}
                      </Text>
                    )}
                    <Button
                      size="xs"
                      variant={isSubmittedOption || opt.recommended ? 'solid' : 'outline'}
                      tone={isSubmittedOption ? 'success' : opt.recommended ? 'warning' : 'neutral'}
                      disabled={locked}
                      tooltip={opt.label}
                      onPress={() => answerNeedsYou(item, opt.label, primaryDecision.prompt)}
                    >
                      {isSubmittedOption ? 'Dispatched' : `Choose ${idx + 1}`}
                    </Button>
                  </Row>
                </Box>
              )
            })}
          </Stack>
          {extraDecisions > 0 ? (
            <Text size="xs" muted>
              +{extraDecisions} more decision{extraDecisions === 1 ? '' : 's'} in Full Board or Chat
            </Text>
          ) : null}
        </Stack>
      ) : item.question?.gist ? (
        <Text size="xs" muted>
          {item.question.gist}
        </Text>
      ) : null}

      <Row gap="xs" align="center">
        <Box grow shrink minWidth={0}>
          <Input
            label={`Reply to item #${item.number}`}
            labelHidden
            value={draft}
            placeholder={dispatched ? `Dispatched to ${item.botName}…` : 'Custom reply…'}
            disabled={locked}
            onChange={(val) =>
              update(replyDraftsAtom, (prev) => ({ ...prev, [item.uid]: val }))
            }
            onSubmit={(val) => {
              if (!locked) void answerNeedsYou(item, val, primaryDecision?.prompt)
            }}
          />
        </Box>
        <Button
          size="xs"
          variant="solid"
          tone="accent"
          disabled={locked || !draft.trim()}
          onPress={() => answerNeedsYou(item, draft, primaryDecision?.prompt)}
        >
          {isBusy ? 'Sending…' : dispatched ? 'Dispatched' : 'Send'}
        </Button>
      </Row>

      {renderCardFeedbackBanner(item.uid, feedback)}
      {isExpanded ? renderCardDetails(item) : null}

      <Row justify="between" align="center" gap="xs" wrap>
        <Button
          size="xs"
          variant="ghost"
          icon={isExpanded ? 'collapse' : 'expand'}
          onPress={() => toggleCardExpanded(item.uid)}
        >
          {isExpanded ? 'Hide' : 'Details'}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          icon="open-external"
          onPress={() => openChat(item, item.uid)}
        >
          Open Chat
        </Button>
      </Row>
    </Box>
  )
}

function renderCompactItemCard(
  item: KanbanItem,
  isBusy: boolean,
  isExpanded: boolean,
  feedback: CardFeedback | undefined
) {
  const { done, total } = item.subtaskProgress
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  return (
    <Box
      key={`item-${item.uid}`}
      direction="column"
      gap="xs"
      padding="sm"
      border={isExpanded ? 'accent' : true}
      radius="md"
      background="card"
      width="100%"
      minWidth={0}
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone="neutral">#{item.number}</Badge>
          <Badge tone="accent">{item.botName}</Badge>
        </Row>
        <RelativeTime at={item.lastActivityAt} muted />
      </Row>

      <Link onPress={() => toggleCardExpanded(item.uid)}>{item.title}</Link>

      {item.activeWorkers.length > 0 ? (
        <Row gap="xs" wrap>
          {item.activeWorkers.map((w) => (
            <Badge key={`w-${w.id}`} tone="success">
              {w.agent}: {w.state}
            </Badge>
          ))}
        </Row>
      ) : null}

      {renderDispatchBadge(item)}

      {item.pendingAction ? (
        <Text size="xs" tone="accent" weight="medium">
          Syncing {item.pendingAction.kind} with {item.botName}…
        </Text>
      ) : null}

      {item.status === 'waiting' && item.waitingNote ? (
        <Text size="xs" muted>
          {item.waitingNote}
        </Text>
      ) : null}

      {total > 0 ? (
        <Stack gap="xs">
          <Row justify="between" gap="xs" wrap>
            <Text size="xs" muted>
              Subtasks
            </Text>
            <Text size="xs" weight="medium">
              {done}/{total}
            </Text>
          </Row>
          <Progress label={`Subtasks ${done} of ${total}`} labelHidden value={pct} />
        </Stack>
      ) : null}

      {renderCardFeedbackBanner(item.uid, feedback)}
      {isExpanded ? renderCardDetails(item) : null}

      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Button
            size="xs"
            variant="ghost"
            icon={isExpanded ? 'collapse' : 'expand'}
            onPress={() => toggleCardExpanded(item.uid)}
          >
            {isExpanded ? 'Hide' : 'Details'}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            icon="open-external"
            onPress={() => openChat(item, item.uid)}
          >
            Chat
          </Button>
        </Row>
        {item.status === 'planned' ? (
          <Button
            size="xs"
            variant="solid"
            tone="success"
            icon="play"
            disabled={isBusy || (hasActiveDispatch(item) && item.dispatchState?.kind === 'run')}
            onPress={() => runPlannedItem(item)}
          >
            {isBusy
              ? 'Sending…'
              : hasActiveDispatch(item) && item.dispatchState?.kind === 'run'
                ? 'Dispatched'
                : 'Run'}
          </Button>
        ) : item.status === 'waiting' ? (
          <Button
            size="xs"
            variant="outline"
            tone="accent"
            icon="play"
            disabled={isBusy || (hasActiveDispatch(item) && item.dispatchState?.kind === 'wake')}
            onPress={() => wakeWaitingItem(item)}
          >
            {isBusy
              ? 'Sending…'
              : hasActiveDispatch(item) && item.dispatchState?.kind === 'wake'
                ? 'Dispatched'
                : 'Wake'}
          </Button>
        ) : null}
      </Row>
    </Box>
  )
}

export default function FleetKanbanPanel() {
  const board = read(boardAtom)
  const loading = read(loadingAtom)
  const error = read(errorAtom)
  const notice = read(noticeAtom)
  const busyUids = read(busyUidsAtom)
  const expandedUids = read(expandedUidsAtom)
  const cardFeedback = read(cardFeedbackAtom)
  const selectedBot = read(selectedBotAtom)
  const activeTab = read(activeTabAtom)
  const search = read(searchAtom)
  const replyDrafts = read(replyDraftsAtom)
  const newTaskBot = read(newTaskBotAtom)
  const newTaskTitle = read(newTaskTitleAtom)
  const newTaskDoneMeans = read(newTaskDoneMeansAtom)
  const creating = read(creatingAtom)

  const summary = board?.summary
  const filteredItems = board
    ? filterKanbanItems(board.items, {
        botName: selectedBot,
        search,
        showDone: false
      })
    : []

  const needsYouItems = filteredItems.filter((i) => i.status === 'needs_you')
  const inProgressItems = filteredItems.filter((i) => i.status === 'in_progress')
  const waitingItems = filteredItems.filter((i) => i.status === 'waiting')
  const plannedItems = filteredItems.filter((i) => i.status === 'planned')
  const pendingPlanned = (board?.pendingCreations ?? []).filter(
    (pc) => !pc.runImmediately && (selectedBot === 'all' || pc.botName === selectedBot)
  )

  const botOptions = [
    { value: 'all', label: `All Bots (${summary?.totalOpen ?? 0} open)` },
    ...(board?.bots ?? []).map((b) => ({
      value: b.name,
      label:
        b.needsYouCount > 0
          ? `${b.name} (${b.needsYouCount} needs you · ${b.openCount})`
          : `${b.name} (${b.openCount})`
    }))
  ]

  const targetBotOptions = (board?.bots ?? []).map((b) => ({
    value: b.name,
    label: `${b.name} (${b.agent})`
  }))

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Heading level={2}>Fleet Kanban</Heading>
          {board?.environment ? (
            <Badge tone="accent">{`Env: ${board.environment}`}</Badge>
          ) : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          {summary && summary.needsYou > 0 ? (
            <Badge tone="warning">{summary.needsYou} Needs you</Badge>
          ) : null}
          {summary && summary.inProgress > 0 ? (
            <Badge tone="success">{summary.inProgress} active</Badge>
          ) : null}
          <IconButton
            icon="refresh"
            label="Refresh fleet"
            tooltip="Refresh fleet items"
            variant="ghost"
            size="xs"
            disabled={loading}
            onPress={() => refreshBoard(true)}
          />
        </Row>
      </Row>

      <Button
        variant="solid"
        tone="accent"
        icon="blocks"
        onPress={openFullBoard}
      >
        Open Full Board
      </Button>

      {notice ? (
        <Callout
          tone={notice.tone}
          title={
            notice.tone === 'success'
              ? 'Fleet updated'
              : notice.tone === 'warning'
                ? 'Complete in Bot Chat'
                : 'Action failed'
          }
        >
          <Stack gap="xs">
            <Text size="xs">{notice.text}</Text>
            <Row justify="end" gap="xs" wrap>
              {notice.openChat ? (
                <Button
                  size="xs"
                  variant="outline"
                  icon="open-external"
                  onPress={() => openChat(notice.openChat!)}
                >
                  Open Chat
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" onPress={() => set(noticeAtom, null)}>
                Dismiss
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {error ? (
        <Callout tone="danger" title="Could not load fleet">
          <Stack gap="xs">
            <Text size="xs">{error}</Text>
            <Button size="xs" variant="outline" onPress={() => refreshBoard(true)}>
              Retry
            </Button>
          </Stack>
        </Callout>
      ) : null}

      {board ? (
        <Stack gap="xs">
          <Select
            label="Filter by bot"
            labelHidden
            value={selectedBot}
            options={botOptions}
            onChange={(val) => set(selectedBotAtom, val)}
          />
          <Input
            label="Search fleet items"
            labelHidden
            type="search"
            value={search}
            placeholder="Search #id, title, bot…"
            onChange={(val) => set(searchAtom, val)}
          />
        </Stack>
      ) : null}

      {loading && !board ? (
        <Row gap="xs" align="center">
          <Spinner label="Loading fleet items" />
          <Text size="xs" muted>
            Loading all bots…
          </Text>
        </Row>
      ) : null}

      {board && needsYouItems.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Heading level={3}>Needs you</Heading>
            <Badge tone="warning">{needsYouItems.length}</Badge>
          </Row>
          {needsYouItems.map((item) =>
            renderNeedsYouCard(
              item,
              Boolean(busyUids[item.uid]),
              Boolean(expandedUids[item.uid]),
              cardFeedback[item.uid],
              replyDrafts[item.uid] ?? ''
            )
          )}
          <Separator />
        </Stack>
      ) : null}

      {board ? (
        <Tabs
          label="Fleet status"
          value={activeTab}
          onChange={(val) => set(activeTabAtom, val)}
        >
          <Tab value="in_progress" label={`Active (${inProgressItems.length})`} icon="activity">
            <Stack gap="xs">
              {inProgressItems.length > 0 ? (
                inProgressItems.map((item) =>
                  renderCompactItemCard(
                    item,
                    Boolean(busyUids[item.uid]),
                    Boolean(expandedUids[item.uid]),
                    cardFeedback[item.uid]
                  )
                )
              ) : (
                <EmptyState
                  title="No active items"
                  description="Start a Planned task or check another bot."
                  icon="bot"
                />
              )}
            </Stack>
          </Tab>

          <Tab value="waiting" label={`Waiting (${waitingItems.length})`} icon="pause">
            <Stack gap="xs">
              {waitingItems.length > 0 ? (
                waitingItems.map((item) =>
                  renderCompactItemCard(
                    item,
                    Boolean(busyUids[item.uid]),
                    Boolean(expandedUids[item.uid]),
                    cardFeedback[item.uid]
                  )
                )
              ) : (
                <EmptyState
                  title="Nothing waiting"
                  description="Items paused on external triggers appear here."
                  icon="calendar"
                />
              )}
            </Stack>
          </Tab>

          <Tab value="planned" label={`Planned (${plannedItems.length + pendingPlanned.length})`} icon="layers">
            <Stack gap="xs">
              {pendingPlanned.map((pc) => (
                <Box
                  key={pc.id}
                  direction="column"
                  gap="xs"
                  padding="sm"
                  border
                  radius="md"
                  background="card"
                  width="100%"
                  minWidth={0}
                >
                  <Text weight="medium" size="sm">
                    {pc.title}
                  </Text>
                  <Text size="xs" muted>
                    Queued for {pc.botName}
                  </Text>
                  <Badge tone="accent">Creating planned item…</Badge>
                </Box>
              ))}
              {plannedItems.length > 0 ? (
                plannedItems.map((item) =>
                  renderCompactItemCard(
                    item,
                    Boolean(busyUids[item.uid]),
                    Boolean(expandedUids[item.uid]),
                    cardFeedback[item.uid]
                  )
                )
              ) : pendingPlanned.length === 0 ? (
                <EmptyState
                  title="No planned items"
                  description="Add a planned task below to queue work for any bot."
                  icon="add"
                />
              ) : null}
            </Stack>
          </Tab>
        </Tabs>
      ) : null}

      {board && targetBotOptions.length > 0 ? (
        <Collapsible title="+ New Planned Task" description="Queue a task for any bot">
          <Stack gap="xs">
            <Select
              label="Target bot"
              value={newTaskBot || targetBotOptions[0].value}
              options={targetBotOptions}
              onChange={(val) => set(newTaskBotAtom, val)}
            />
            <Input
              label="Task title"
              value={newTaskTitle}
              placeholder="What should the bot build or check?"
              disabled={creating}
              onChange={(val) => set(newTaskTitleAtom, val)}
              onSubmit={() => {
                void createPlannedTask()
              }}
            />
            <Input
              label="Done means"
              value={newTaskDoneMeans}
              placeholder="Optional acceptance criteria"
              disabled={creating}
              onChange={(val) => set(newTaskDoneMeansAtom, val)}
            />
            <Button
              variant="solid"
              tone="accent"
              icon="add"
              disabled={creating || !newTaskTitle.trim()}
              onPress={createPlannedTask}
            >
              {creating ? 'Queueing…' : 'Create Planned Task'}
            </Button>
          </Stack>
        </Collapsible>
      ) : null}

      {board && board.warnings.length > 0 ? (
        <Callout tone="warning" title="Partial fleet data">
          <Text size="xs">{board.warnings.join(' · ')}</Text>
        </Callout>
      ) : null}
    </Stack>
  )
}
