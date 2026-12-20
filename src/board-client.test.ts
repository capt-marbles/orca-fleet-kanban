// DOM click-dispatch tests for the full-screen Fleet Kanban board (src/board-client.ts).
import { assert, describe, test } from 'orca/testing'
import { __boardTestApi } from './board-client.ts'
import type { BoardState } from './protocol.ts'

const NOW = 1_797_614_500_000

function makeSampleBoard(): BoardState {
  return {
    generatedAt: NOW,
    environment: null,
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
        doneCount: 0,
        activeWorkerCount: 1
      },
      {
        id: 'bot-nova',
        name: 'Nova',
        agent: 'codex',
        paused: false,
        linked: [],
        specialty: 'Release reliability',
        openCount: 1,
        needsYouCount: 0,
        inProgressCount: 0,
        waitingCount: 1,
        plannedCount: 0,
        doneCount: 0,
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
        description: 'Canary checks passed across all staging clusters.',
        doneMeans: 'Owner confirms rollout timing',
        status: 'needs_you',
        chatId: 'chat-a',
        chatTitle: 'Home',
        question: {
          eventId: 'e10',
          context: 'All staging smoke tests passed.',
          text: 'When should we deploy?',
          gist: 'All staging smoke tests passed.',
          decisions: [
            {
              prompt: 'When should we deploy?',
              options: [
                {
                  label: 'Deploy now',
                  detail: 'Low traffic window with rollback guardrails',
                  recommended: true
                },
                {
                  label: 'Wait until Monday',
                  detail: 'Full on-call rotation online',
                  recommended: false
                }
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
        description: 'End-to-end click dispatch verification.',
        doneMeans: 'All checks pass cleanly',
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
        subtasks: [],
        subtaskProgress: { done: 0, total: 0 },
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
        description: 'Monitor error budgets during soak window.',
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
        doneMeans: 'Changelog ready for review',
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
      done: 0,
      canceled: 0,
      activeWorkers: 1,
      botCount: 2
    },
    warnings: []
  }
}

// Lightweight DOM tree parser & event dispatcher for Node-based tests.
function decodeEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function toCamelCase(attr: string): string {
  return attr.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase())
}

const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'meta', 'link'])

class FakeClassList {
  private set = new Set<string>()
  constructor(initial = '') {
    for (const part of initial.split(/\s+/).filter(Boolean)) {
      this.set.add(part)
    }
  }
  add(cls: string): void {
    this.set.add(cls)
  }
  remove(cls: string): void {
    this.set.delete(cls)
  }
  toggle(cls: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(cls)
    if (next) this.set.add(cls)
    else this.set.delete(cls)
    return next
  }
  contains(cls: string): boolean {
    return this.set.has(cls)
  }
}

class FakeTextNode {
  textContent: string
  parentElement: FakeElement | null = null
  constructor(text: string) {
    this.textContent = text
  }
}

class FakeElement {
  tagName: string
  id = ''
  attrs: Record<string, string> = {}
  dataset: Record<string, string> = {}
  classList = new FakeClassList()
  children: FakeElement[] = []
  childNodes: Array<FakeElement | FakeTextNode> = []
  parentElement: FakeElement | null = null
  scrollTop = 0
  scrollLeft = 0
  value = ''
  disabled = false
  private _innerHTML = ''
  private listeners = new Map<string, Array<(evt: unknown) => void>>()

  constructor(tagName: string, attrs: Record<string, string> = {}) {
    this.tagName = tagName.toLowerCase()
    this.applyAttrs(attrs)
  }

  private applyAttrs(attrs: Record<string, string>): void {
    for (const [k, v] of Object.entries(attrs)) {
      const key = k.toLowerCase()
      this.attrs[key] = v
      if (key === 'id') this.id = v
      else if (key === 'class') this.classList = new FakeClassList(v)
      else if (key === 'value') this.value = v
      else if (key === 'disabled') this.disabled = true
      else if (key.startsWith('data-')) {
        this.dataset[toCamelCase(key.slice(5))] = v
      }
    }
  }

  get innerHTML(): string {
    return this._innerHTML
  }

  set innerHTML(html: string) {
    this._innerHTML = html
    this.children = []
    this.childNodes = []
    parseHtmlInto(this, html)
  }

  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join('')
  }

  appendChild(node: FakeElement | FakeTextNode): void {
    node.parentElement = this
    this.childNodes.push(node)
    if (node instanceof FakeElement) {
      this.children.push(node)
    }
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase()
    return key in this.attrs ? this.attrs[key] : null
  }

  hasAttribute(name: string): boolean {
    return name.toLowerCase() in this.attrs
  }

  addEventListener(type: string, fn: (evt: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  dispatchEvent(type: string, init: Record<string, unknown> = {}, explicitTarget?: unknown): void {
    const event = {
      type,
      target: explicitTarget ?? this,
      preventDefault() {},
      ...init
    }
    let cur: FakeElement | null = this
    while (cur) {
      for (const fn of cur.listeners.get(type) ?? []) {
        fn(event)
      }
      cur = cur.parentElement
    }
  }

  matchesSingle(selector: string): boolean {
    const trimmed = selector.trim()
    if (!trimmed) return false
    let rest = trimmed

    // Attribute selectors like [data-action="quick-reply"] or [data-action]
    const attrMatches: Array<{ name: string; value: string | null }> = []
    rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_, name: string, val?: string) => {
      attrMatches.push({ name: name.trim().toLowerCase(), value: val ?? null })
      return ''
    })

    // ID selector
    let requiredId: string | null = null
    rest = rest.replace(/#([a-zA-Z0-9_-]+)/g, (_, id: string) => {
      requiredId = id
      return ''
    })

    // Class selectors
    const requiredClasses: string[] = []
    rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls: string) => {
      requiredClasses.push(cls)
      return ''
    })

    const requiredTag = rest.trim().toLowerCase()
    if (requiredTag && this.tagName !== requiredTag) return false
    if (requiredId && this.id !== requiredId) return false
    for (const cls of requiredClasses) {
      if (!this.classList.contains(cls)) return false
    }
    for (const attr of attrMatches) {
      if (!(attr.name in this.attrs)) return false
      if (attr.value !== null && this.attrs[attr.name] !== attr.value) return false
    }
    return true
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .some((part) => this.matchesSingle(part))
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.trim().split(/\s+/)
    const out: FakeElement[] = []
    const walk = (el: FakeElement) => {
      for (const child of el.children) {
        if (parts.length === 1) {
          if (child.matches(parts[0])) out.push(child)
        } else {
          // Simple descendant selector support: `parentSel childSel`
          const last = parts[parts.length - 1]
          if (child.matches(last)) {
            let anc: FakeElement | null = child.parentElement
            let idx = parts.length - 2
            while (anc && idx >= 0) {
              if (anc.matches(parts[idx])) idx -= 1
              anc = anc.parentElement
            }
            if (idx < 0) out.push(child)
          }
        }
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  focus(): void {}
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z0-9:_-]+)(?:\s*=\s*"([^"]*)"|\s*=\s*'([^']*)')?/g
  let match: RegExpExecArray | null
  while ((match = re.exec(raw)) !== null) {
    const name = match[1]
    const value = match[2] ?? match[3] ?? ''
    attrs[name] = decodeEntities(value)
  }
  return attrs
}

function parseHtmlInto(root: FakeElement, html: string): void {
  const stack: FakeElement[] = [root]
  const tokenRe = /<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(html)) !== null) {
    const [, closeTag, openTag, rawAttrs, selfClose, text] = match
    if (closeTag) {
      const lower = closeTag.toLowerCase()
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tagName === lower) {
          stack.length = i
          break
        }
      }
    } else if (openTag) {
      const lower = openTag.toLowerCase()
      const el = new FakeElement(lower, parseAttributes(rawAttrs ?? ''))
      stack[stack.length - 1].appendChild(el)
      if (!selfClose && !VOID_TAGS.has(lower)) {
        stack.push(el)
      }
    } else if (text) {
      const decoded = decodeEntities(text)
      if (decoded.length > 0) {
        stack[stack.length - 1].appendChild(new FakeTextNode(decoded))
      }
    }
  }
}

function createDomEnv(requestImpl: (name: string, input?: unknown) => Promise<unknown>) {
  const root = new FakeElement('div', { id: 'app' })
  const prevDoc = (globalThis as Record<string, unknown>).document
  const prevWin = (globalThis as Record<string, unknown>).window
  const prevOrca = (globalThis as Record<string, unknown>).orca
  const prevFormData = (globalThis as Record<string, unknown>).FormData

  ;(globalThis as Record<string, unknown>).document = {
    activeElement: null,
    documentElement: new FakeElement('html'),
    getElementById(id: string) {
      return id === 'app' ? root : null
    }
  }
  ;(globalThis as Record<string, unknown>).window = {
    scrollX: 0,
    scrollY: 0,
    scrollTo() {},
    getSelection() {
      return { toString: () => '' }
    }
  }
  ;(globalThis as Record<string, unknown>).FormData = undefined
  ;(globalThis as Record<string, unknown>).orca = {
    on() {},
    plugin: {
      on() {},
      request: requestImpl
    },
    shell: {
      openExternal: async () => ({ opened: true })
    }
  }

  __boardTestApi.resetState()
  __boardTestApi.wireEvents()

  return {
    root,
    cleanup() {
      __boardTestApi.resetState()
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).orca = prevOrca
      ;(globalThis as Record<string, unknown>).FormData = prevFormData
    }
  }
}

describe('Full-screen board DOM click dispatch', () => {
  test('clicking a card title, text node, or list row immediately expands and collapses details', () => {
    const env = createDomEnv(async () => ({ ok: true }))
    try {
      __boardTestApi.state.board = makeSampleBoard()
      __boardTestApi.render()

      // Board view: initially collapsed
      assert.equal(env.root.querySelector('[data-details-for="uid-186"]'), null)

      // Click directly on card title element -> expands details drawer + marks .is-expanded
      const card = env.root.querySelector('[data-card-uid="uid-186"]')!
      const title = card.querySelector('.card-title')!
      title.dispatchEvent('click')
      assert.ok(env.root.querySelector('[data-details-for="uid-186"]'))
      assert.ok(env.root.querySelector('[data-card-uid="uid-186"]')!.classList.contains('is-expanded'))
      assert.match(env.root.innerHTML, /All checks pass cleanly/)

      // Click on a Text node inside the card title -> collapses details cleanly
      const updatedTitle = env.root.querySelector('[data-card-uid="uid-186"] .card-title')!
      const textNode = updatedTitle.childNodes[0]
      assert.ok(textNode instanceof FakeTextNode)
      updatedTitle.dispatchEvent('click', {}, textNode)
      assert.equal(env.root.querySelector('[data-details-for="uid-186"]'), null)

      // Switch to List view and click a list row title -> expands details
      const listBtn = env.root.querySelector('[data-action="set-view"][data-view="list"]')!
      listBtn.dispatchEvent('click')
      const listRow = env.root.querySelector('.list-row[data-card-uid="uid-50"]')!
      assert.ok(listRow)
      listRow.querySelector('.card-title')!.dispatchEvent('click')
      assert.ok(env.root.querySelector('[data-details-for="uid-50"]'))
      assert.match(env.root.innerHTML, /12h soak clean/)
    } finally {
      env.cleanup()
    }
  })

  test('clicking anywhere on a Needs you option row triggers answerNeedsYou and surfaces chat_required inline banner', async () => {
    const calls: Array<{ name: string; input: unknown }> = []
    const env = createDomEnv(async (name, input) => {
      calls.push({ name, input })
      if (name === 'fleet.answerNeedsYou') {
        return {
          ok: false,
          mode: 'chat_required',
          requiresChat: true,
          botName: 'Atlas',
          chatId: 'chat-a',
          chatOpened: true,
          message:
            "Replying to item #117 directly isn't permitted from a standalone worker — opened Atlas Chat so you can finish it there (or click Open Chat).",
          board: makeSampleBoard()
        }
      }
      if (name === 'fleet.openBotChat') {
        return { opened: true, workspaceId: 'folder:bot-atlas', chatId: 'chat-a' }
      }
      return { ok: true }
    })

    try {
      __boardTestApi.state.board = makeSampleBoard()
      __boardTestApi.render()

      // Click directly on the nested `.option-detail` span inside Option 1
      const optionDetail = env.root.querySelector('.option-btn .option-detail')!
      assert.ok(optionDetail)
      optionDetail.dispatchEvent('click')
      await new Promise((r) => setTimeout(r, 15))

      assert.equal(calls.length, 1)
      assert.equal(calls[0].name, 'fleet.answerNeedsYou')
      assert.equal((calls[0].input as { answer: string }).answer, 'Deploy now')
      assert.equal((calls[0].input as { questionPrompt: string }).questionPrompt, 'When should we deploy?')

      // Both top notice bar AND inline card feedback show the warning banner with Open Chat button
      const topNotice = env.root.querySelector('.notice-bar.is-warning')
      const cardNotice = env.root.querySelector('[data-card-uid="uid-117"] .card-feedback.is-warning')
      assert.ok(topNotice)
      assert.ok(cardNotice)
      assert.match(cardNotice.textContent, /opened Atlas Chat/)

      // Clicking inline Open Chat button dispatches fleet.openBotChat with botName + botId + chatId
      const openChatBtn = cardNotice.querySelector('[data-action="notice-open-chat"]')!
      openChatBtn.dispatchEvent('click')
      await new Promise((r) => setTimeout(r, 15))

      assert.equal(calls[1].name, 'fleet.openBotChat')
      assert.deepEqual(calls[1].input, {
        botName: 'Atlas',
        botId: 'bot-atlas',
        chatId: 'chat-a'
      })
    } finally {
      env.cleanup()
    }
  })

  test('custom reply, Run, Wake, and Open Chat rejection all dispatch and surface visible feedback', async () => {
    const calls: Array<{ name: string; input: unknown }> = []
    const env = createDomEnv(async (name, input) => {
      calls.push({ name, input })
      if (name === 'fleet.openBotChat') {
        throw new Error('Desktop window unavailable')
      }
      return {
        ok: true,
        mode: 'handoff',
        message: `Handled ${name}`,
        board: makeSampleBoard()
      }
    })

    try {
      __boardTestApi.state.board = makeSampleBoard()
      __boardTestApi.render()

      // 1. Custom reply form submit with text sends fleet.answerNeedsYou
      const replyForm = env.root.querySelector('[data-form="custom-reply"]')!
      const replyInput = replyForm.querySelector('[name="answer"]')!
      replyInput.value = 'Ship at 2pm UTC'
      replyInput.dispatchEvent('input')
      replyForm.dispatchEvent('submit')
      await new Promise((r) => setTimeout(r, 15))

      assert.equal(calls[0].name, 'fleet.answerNeedsYou')
      assert.equal((calls[0].input as { answer: string }).answer, 'Ship at 2pm UTC')

      // 2. Planned Run button sends fleet.runPlannedItem
      const runBtn = env.root.querySelector('[data-action="run-planned"][data-uid="uid-201"]')!
      runBtn.dispatchEvent('click')
      await new Promise((r) => setTimeout(r, 15))

      assert.equal(calls[1].name, 'fleet.runPlannedItem')
      assert.equal((calls[1].input as { number: number }).number, 201)

      // 3. Waiting Wake button sends fleet.moveItem with wake=true
      const wakeBtn = env.root.querySelector('[data-action="wake-item"][data-uid="uid-50"]')!
      wakeBtn.dispatchEvent('click')
      await new Promise((r) => setTimeout(r, 15))

      assert.equal(calls[2].name, 'fleet.moveItem')
      assert.equal((calls[2].input as { toStatus: string; wake: boolean }).toStatus, 'in-progress')
      assert.equal((calls[2].input as { wake: boolean }).wake, true)

      // 4. Open Chat rejection surfaces loud visible error both globally and on the card
      const chatBtn = env.root.querySelector('[data-action="open-chat"][data-uid="uid-186"]')!
      chatBtn.dispatchEvent('click')
      await new Promise((r) => setTimeout(r, 15))

      assert.equal(calls[3].name, 'fleet.openBotChat')
      assert.ok(env.root.querySelector('.notice-bar.is-error'))
      const cardErr = env.root.querySelector('[data-card-uid="uid-186"] .card-feedback.is-error')
      assert.ok(cardErr)
      assert.match(cardErr.textContent, /Desktop window unavailable/)
    } finally {
      env.cleanup()
    }
  })

  test('renders inline Dispatched pill, disables/marks submitted action, keeps Chat shortcut, and never opens chat on dispatched replies', async () => {
    const calls: Array<{ name: string; input: unknown }> = []
    let resolveAnswer: ((val: unknown) => void) | null = null
    const env = createDomEnv((name, input) => {
      calls.push({ name, input })
      if (name === 'fleet.answerNeedsYou') {
        return new Promise((resolve) => {
          resolveAnswer = resolve
        })
      }
      if (name === 'fleet.runPlannedItem') {
        const nextBoard = makeSampleBoard()
        const target = nextBoard.items.find((i) => i.uid === 'uid-201')!
        target.dispatchState = {
          requestId: 'req-run-1',
          kind: 'run',
          status: 'dispatched',
          ts: NOW,
          appliedAt: NOW,
          answer: null,
          result: 'Dispatched',
          error: null,
          runId: 'run-2'
        }
        return Promise.resolve({
          ok: true,
          mode: 'dispatched',
          dispatched: true,
          queued: true,
          requestId: 'req-run-1',
          runId: 'run-2',
          message: 'Queued → Dispatched Run to Atlas for item #201.',
          board: nextBoard
        })
      }
      return Promise.resolve({ ok: true })
    })

    try {
      __boardTestApi.state.board = makeSampleBoard()
      __boardTestApi.render()

      // Click first Needs you option -> immediate optimistic Sending… state
      const optBtn = env.root.querySelector('.option-btn[data-option-idx="0"]')!
      optBtn.dispatchEvent('click')
      const busyPill = env.root.querySelector('.option-btn.is-busy .rec-pill')
      assert.ok(busyPill)
      assert.equal(busyPill.textContent, 'Sending…')

      // Resolve with dispatched board state
      const dispatchedBoard = makeSampleBoard()
      const needsItem = dispatchedBoard.items.find((i) => i.uid === 'uid-117')!
      needsItem.dispatchState = {
        requestId: 'req-ans-1',
        kind: 'answer',
        status: 'queued',
        ts: NOW,
        appliedAt: null,
        answer: 'Deploy now',
        result: null,
        error: null,
        runId: 'run-1'
      }
      resolveAnswer!({
        ok: true,
        mode: 'dispatched',
        dispatched: true,
        queued: true,
        requestId: 'req-ans-1',
        runId: 'run-1',
        message: 'Queued → Dispatched reply to Atlas for item #117.',
        board: dispatchedBoard
      })
      await new Promise((r) => setTimeout(r, 15))

      // Card shows bright inline dispatch pill, marks & disables option, and shows ok toast banner
      const pill = env.root.querySelector('[data-card-uid="uid-117"] .dispatch-pill.is-queued')
      assert.ok(pill)
      assert.match(pill.textContent, /Queued → Dispatched to Atlas/)
      const markedOpt = env.root.querySelector('[data-card-uid="uid-117"] .option-btn.is-dispatched')
      assert.ok(markedOpt)
      assert.ok(markedOpt.hasAttribute('disabled'))
      assert.ok(env.root.querySelector('.notice-bar.is-ok'))
      // Chat shortcut remains enabled on the card; openBotChat was never called
      const chatBtn = env.root.querySelector('[data-action="open-chat"][data-uid="uid-117"]')!
      assert.equal(chatBtn.hasAttribute('disabled'), false)
      assert.equal(calls.some((c) => c.name === 'fleet.openBotChat'), false)

      // Run Planned -> shows Dispatched pill and disables Run button
      const runBtn = env.root.querySelector('[data-action="run-planned"][data-uid="uid-201"]')!
      runBtn.dispatchEvent('click')
      await new Promise((r) => setTimeout(r, 15))

      const runPill = env.root.querySelector('[data-card-uid="uid-201"] .dispatch-pill.is-dispatched')
      assert.ok(runPill)
      assert.match(runPill.textContent, /Dispatched to Atlas/)
      const updatedRunBtn = env.root.querySelector('[data-action="run-planned"][data-uid="uid-201"]')!
      assert.ok(updatedRunBtn.hasAttribute('disabled'))
      assert.match(updatedRunBtn.textContent, /Dispatched/)
    } finally {
      env.cleanup()
    }
  })
})
