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

const boardAtom = atom<BoardState | null>(null)
const loadingAtom = atom<boolean>(true)
const errorAtom = atom<string | null>(null)
const noticeAtom = atom<{
  tone: 'success' | 'warning' | 'danger'
  text: string
  openChat?: { botName: string; chatId: string | null }
} | null>(null)
const busyUidAtom = atom<string | null>(null)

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

async function answerNeedsYou(item: KanbanItem, answer: string, prompt?: string): Promise<void> {
  const trimmed = answer.trim()
  if (!trimmed || read(busyUidAtom) === item.uid) return
  set(busyUidAtom, item.uid)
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
      set(noticeAtom, {
        tone: res.requiresChat ? 'warning' : 'danger',
        text: res.message,
        openChat: res.requiresChat
          ? { botName: res.botName ?? item.botName, chatId: res.chatId ?? item.chatId }
          : undefined
      })
      return
    }
    update(replyDraftsAtom, (prev) => {
      const next = { ...prev }
      delete next[item.uid]
      return next
    })
    set(noticeAtom, { tone: 'success', text: res.message })
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Failed to send reply'
    })
  } finally {
    set(busyUidAtom, null)
  }
}

async function runPlannedItem(item: KanbanItem): Promise<void> {
  if (read(busyUidAtom) === item.uid) return
  set(busyUidAtom, item.uid)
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
      set(noticeAtom, {
        tone: res.requiresChat ? 'warning' : 'danger',
        text: res.message,
        openChat: res.requiresChat
          ? { botName: res.botName ?? item.botName, chatId: res.chatId ?? item.chatId }
          : undefined
      })
      return
    }
    set(noticeAtom, { tone: 'success', text: res.message })
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Failed to wake bot'
    })
  } finally {
    set(busyUidAtom, null)
  }
}

async function openChat(target: { botName: string; chatId?: string | null }): Promise<void> {
  try {
    const res = await plugin.request('fleet.openBotChat', {
      botName: target.botName,
      chatId: target.chatId ?? null
    })
    if (!res.opened && res.error) {
      set(noticeAtom, { tone: 'danger', text: res.error })
    }
  } catch (err) {
    set(noticeAtom, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Could not open bot chat'
    })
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

function renderNeedsYouCard(item: KanbanItem, busyUid: string | null, draft: string) {
  const isBusy = busyUid === item.uid
  const primaryDecision = item.question?.decisions[0]
  const extraDecisions = Math.max(0, (item.question?.decisions.length ?? 0) - 1)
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

      <Text weight="semibold" size="sm">
        {item.title}
      </Text>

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
            {primaryDecision.options.map((opt, idx) =>
              isShortOptionLabel(opt.label, opt.recommended) ? (
                <Button
                  key={`opt-${item.uid}-${idx}`}
                  size="xs"
                  variant={opt.recommended ? 'solid' : 'outline'}
                  tone={opt.recommended ? 'warning' : 'neutral'}
                  disabled={isBusy}
                  tooltip={opt.detail}
                  onPress={() => answerNeedsYou(item, opt.label, primaryDecision.prompt)}
                >
                  {formatShortOptionButtonLabel(opt.label, opt.recommended)}
                </Button>
              ) : (
                <Box
                  key={`opt-${item.uid}-${idx}`}
                  direction="column"
                  gap="xs"
                  padding="xs"
                  border={opt.recommended ? 'warning' : true}
                  radius="sm"
                  background={opt.recommended ? 'muted' : 'none'}
                  width="100%"
                  minWidth={0}
                >
                  <Text size="xs" weight={opt.recommended ? 'semibold' : 'medium'}>
                    {opt.label}
                  </Text>
                  {opt.detail ? (
                    <Text size="xs" muted>
                      {opt.detail}
                    </Text>
                  ) : null}
                  <Row justify="between" align="center" gap="xs" wrap>
                    {opt.recommended ? (
                      <Badge tone="warning">Recommended</Badge>
                    ) : (
                      <Text size="xs" muted>
                        Option {idx + 1}
                      </Text>
                    )}
                    <Button
                      size="xs"
                      variant={opt.recommended ? 'solid' : 'outline'}
                      tone={opt.recommended ? 'warning' : 'neutral'}
                      disabled={isBusy}
                      tooltip={opt.label}
                      onPress={() => answerNeedsYou(item, opt.label, primaryDecision.prompt)}
                    >
                      {`Choose ${idx + 1}`}
                    </Button>
                  </Row>
                </Box>
              )
            )}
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
            placeholder="Custom reply…"
            disabled={isBusy}
            onChange={(val) =>
              update(replyDraftsAtom, (prev) => ({ ...prev, [item.uid]: val }))
            }
            onSubmit={(val) => {
              void answerNeedsYou(item, val, primaryDecision?.prompt)
            }}
          />
        </Box>
        <Button
          size="xs"
          variant="solid"
          tone="accent"
          disabled={isBusy || !draft.trim()}
          onPress={() => answerNeedsYou(item, draft, primaryDecision?.prompt)}
        >
          Send
        </Button>
      </Row>

      <Row justify="end" wrap>
        <Button size="xs" variant="ghost" icon="open-external" onPress={() => openChat(item)}>
          Open Chat
        </Button>
      </Row>
    </Box>
  )
}

function renderCompactItemCard(item: KanbanItem, busyUid: string | null) {
  const isBusy = busyUid === item.uid
  const { done, total } = item.subtaskProgress
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  return (
    <Box
      key={`item-${item.uid}`}
      direction="column"
      gap="xs"
      padding="sm"
      border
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

      <Text weight="medium" size="sm">
        {item.title}
      </Text>

      {item.activeWorkers.length > 0 ? (
        <Row gap="xs" wrap>
          {item.activeWorkers.map((w) => (
            <Badge key={`w-${w.id}`} tone="success">
              {w.agent}: {w.state}
            </Badge>
          ))}
        </Row>
      ) : null}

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

      <Row justify="between" align="center" gap="xs" wrap>
        <Button size="xs" variant="ghost" icon="open-external" onPress={() => openChat(item)}>
          Chat
        </Button>
        {item.status === 'planned' ? (
          <Button
            size="xs"
            variant="solid"
            tone="success"
            icon="play"
            disabled={isBusy}
            onPress={() => runPlannedItem(item)}
          >
            Run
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
  const busyUid = read(busyUidAtom)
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
            renderNeedsYouCard(item, busyUid, replyDrafts[item.uid] ?? '')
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
                inProgressItems.map((item) => renderCompactItemCard(item, busyUid))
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
                waitingItems.map((item) => renderCompactItemCard(item, busyUid))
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
                plannedItems.map((item) => renderCompactItemCard(item, busyUid))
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
