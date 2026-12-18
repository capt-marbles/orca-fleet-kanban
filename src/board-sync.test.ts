// Document sync tests for .orcaboard custom editor using Orca's mockEditorHost.
import { assert, mockEditorHost, test } from 'orca/testing'
import {
  renderPreservingScroll,
  type ScrollableElementLike,
  type ScrollRootLike,
  type WindowScrollLike
} from './board-scroll.ts'
import {
  DEFAULT_BOARD_DOC,
  decodeBoardContent,
  loadBoardCachedFirst,
  startBoardDocumentSession
} from './board-sync.ts'
import type { BoardState } from './protocol.ts'

test('decodes empty or invalid .orcaboard content to safe defaults', () => {
  assert.deepEqual(decodeBoardContent({ kind: 'text', text: '' }), DEFAULT_BOARD_DOC)
  assert.deepEqual(decodeBoardContent({ kind: 'text', text: '{broken' }), DEFAULT_BOARD_DOC)
})

test('merges outside .orcaboard changes cleanly when a local view edit is in flight', async () => {
  const initial = JSON.stringify({
    version: 1,
    title: 'Orca Fleet Kanban',
    view: 'board',
    selectedBot: 'all',
    showDone: false,
    search: '',
    collapsedColumns: []
  })
  const host = mockEditorHost({ text: initial })
  const session = await startBoardDocumentSession()

  // Local user switches to List view
  session.change({ ...session.value, view: 'list' })

  // Meanwhile an external edit toggles showDone and picks Atlas
  host.replace(
    JSON.stringify({
      version: 1,
      title: 'Orca Fleet Kanban',
      view: 'board',
      selectedBot: 'Atlas',
      showDone: true,
      search: '',
      collapsedColumns: []
    })
  )

  await session.flush()
  const saved = JSON.parse(host.text ?? '{}')
  assert.equal(saved.view, 'list')
  assert.equal(saved.selectedBot, 'Atlas')
  assert.equal(saved.showDone, true)

  session.dispose()
  host.dispose()
})

test('loadBoardCachedFirst paints cached board immediately with forceRefresh=false then triggers background refresh', async () => {
  const makeBoard = (generatedAt: number): BoardState => ({
    generatedAt,
    bots: [],
    items: [],
    pendingCreations: [],
    summary: {
      totalOpen: 0,
      needsYou: 0,
      inProgress: 0,
      waiting: 0,
      planned: 0,
      done: 0,
      canceled: 0,
      activeWorkers: 0,
      botCount: 0
    },
    warnings: []
  })

  const cachedBoard = makeBoard(1000)
  const freshBoard = makeBoard(2000)
  const events: string[] = []
  let resolveRefresh!: (b: BoardState) => void
  const refreshPromise = new Promise<BoardState>((resolve) => {
    resolveRefresh = resolve
  })

  const returned = await loadBoardCachedFirst({
    getBoardState: async (input) => {
      events.push(`getBoardState:${input.forceRefresh}`)
      assert.equal(input.includeDone, true)
      assert.equal(input.forceRefresh, false)
      return cachedBoard
    },
    triggerRefresh: () => {
      events.push('fleet.refresh:start')
      return refreshPromise
    },
    onInitialBoard: (b) => {
      events.push(`paint:${b.generatedAt}`)
    },
    onRefreshStart: () => {
      events.push('refreshing:true')
    },
    onRefreshedBoard: (b) => {
      events.push(`refreshed:${b.generatedAt}`)
    },
    onRefreshEnd: () => {
      events.push('refreshing:false')
    }
  })

  // Cached board painted immediately BEFORE background fleet.refresh resolved
  assert.equal(returned.generatedAt, 1000)
  assert.deepEqual(events, [
    'getBoardState:false',
    'paint:1000',
    'refreshing:true',
    'fleet.refresh:start'
  ])

  // Background refresh completes and delivers fresh snapshot
  resolveRefresh(freshBoard)
  await refreshPromise
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(events, [
    'getBoardState:false',
    'paint:1000',
    'refreshing:true',
    'fleet.refresh:start',
    'refreshed:2000',
    'refreshing:false'
  ])
})

test('renderPreservingScroll preserves [data-scroll-key] and window scroll across re-renders and skips no-op rebuilds', () => {
  let swapCount = 0
  let containers: Array<ScrollableElementLike & { key: string }> = [
    { key: 'main-viewport', getAttribute: (n) => (n === 'data-scroll-key' ? 'main-viewport' : null), scrollTop: 340, scrollLeft: 120 },
    { key: 'col-needs_you', getAttribute: (n) => (n === 'data-scroll-key' ? 'col-needs_you' : null), scrollTop: 185, scrollLeft: 0 },
    { key: 'bot-strip', getAttribute: (n) => (n === 'data-scroll-key' ? 'bot-strip' : null), scrollTop: 0, scrollLeft: 95 }
  ]

  let currentHtml = '<initial />'
  const root: ScrollRootLike & { innerHTML: string } = {
    querySelectorAll() {
      return containers
    },
    get innerHTML() {
      return currentHtml
    },
    set innerHTML(next: string) {
      swapCount += 1
      currentHtml = next
      // Simulate browser resetting every recreated scrollable element + window scroll on innerHTML replacement
      containers = containers.map((c) => ({
        key: c.key,
        getAttribute: c.getAttribute,
        scrollTop: 0,
        scrollLeft: 0
      }))
      win.scrollX = 0
      win.scrollY = 0
    }
  }

  let scrollToCalls = 0
  const win: WindowScrollLike = {
    scrollX: 40,
    scrollY: 220,
    scrollTo(x, y) {
      scrollToCalls += 1
      this.scrollX = x
      this.scrollY = y
    }
  }

  // First render with changed HTML swaps DOM and restores every scroll position
  const first = renderPreservingScroll({
    root,
    html: '<board v="1" />',
    lastHtml: null,
    win
  })
  assert.equal(first.rendered, true)
  assert.equal(swapCount, 1)
  assert.equal(containers[0].scrollTop, 340)
  assert.equal(containers[0].scrollLeft, 120)
  assert.equal(containers[1].scrollTop, 185)
  assert.equal(containers[2].scrollLeft, 95)
  assert.equal(win.scrollX, 40)
  assert.equal(win.scrollY, 220)
  assert.equal(scrollToCalls, 1)

  // Identical HTML on background poll skips DOM rebuild completely (no-op)
  const noop = renderPreservingScroll({
    root,
    html: '<board v="1" />',
    lastHtml: first.html,
    win
  })
  assert.equal(noop.rendered, false)
  assert.equal(swapCount, 1)

  // Changed HTML after user scrolls further still preserves the latest scroll positions
  containers[0].scrollTop = 510
  containers[1].scrollTop = 260
  const second = renderPreservingScroll({
    root,
    html: '<board v="2" />',
    lastHtml: noop.html,
    win
  })
  assert.equal(second.rendered, true)
  assert.equal(swapCount, 2)
  assert.equal(containers[0].scrollTop, 510)
  assert.equal(containers[1].scrollTop, 260)
  assert.equal(win.scrollY, 220)
})
