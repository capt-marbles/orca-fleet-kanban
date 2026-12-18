// Pure .orcaboard JSON document codec and 3-way merge for Orca custom editor sync.
import type { EditorContent, EditorSession } from 'orca/frame'
import type { BoardFileDoc, BoardState } from './protocol.ts'

export const DEFAULT_BOARD_DOC: BoardFileDoc = {
  version: 1,
  title: 'Orca Fleet Kanban',
  view: 'board',
  selectedBot: 'all',
  showDone: false,
  search: '',
  collapsedColumns: []
}

export function normalizeBoardDoc(raw: unknown): BoardFileDoc {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_BOARD_DOC, collapsedColumns: [] }
  }
  const rec = raw as Record<string, unknown>
  const view = rec.view === 'list' ? 'list' : 'board'
  const selectedBot =
    typeof rec.selectedBot === 'string' && rec.selectedBot.trim().length > 0
      ? rec.selectedBot
      : 'all'
  const title =
    typeof rec.title === 'string' && rec.title.trim().length > 0
      ? rec.title
      : DEFAULT_BOARD_DOC.title
  const search = typeof rec.search === 'string' ? rec.search : ''
  const collapsedColumns = Array.isArray(rec.collapsedColumns)
    ? Array.from(
        new Set(rec.collapsedColumns.filter((c): c is string => typeof c === 'string'))
      )
    : []
  return {
    version: 1,
    title,
    view,
    selectedBot,
    showDone: Boolean(rec.showDone),
    search,
    collapsedColumns
  }
}

export function decodeBoardContent(content: EditorContent): BoardFileDoc {
  if (content.kind !== 'text') return { ...DEFAULT_BOARD_DOC, collapsedColumns: [] }
  const trimmed = content.text.trim()
  if (!trimmed) return { ...DEFAULT_BOARD_DOC, collapsedColumns: [] }
  try {
    return normalizeBoardDoc(JSON.parse(trimmed))
  } catch {
    return { ...DEFAULT_BOARD_DOC, collapsedColumns: [] }
  }
}

export function encodeBoardContent(doc: BoardFileDoc): EditorContent {
  return {
    kind: 'text',
    text: `${JSON.stringify(normalizeBoardDoc(doc), null, 2)}\n`
  }
}

export function mergeBoardDocs(
  base: BoardFileDoc,
  outside: BoardFileDoc,
  mine: BoardFileDoc
): BoardFileDoc {
  const pick = <K extends keyof BoardFileDoc>(key: K): BoardFileDoc[K] => {
    const mineChanged = JSON.stringify(mine[key]) !== JSON.stringify(base[key])
    return mineChanged ? mine[key] : outside[key]
  }
  return normalizeBoardDoc({
    version: 1,
    title: pick('title'),
    view: pick('view'),
    selectedBot: pick('selectedBot'),
    showDone: pick('showDone'),
    search: pick('search'),
    collapsedColumns: pick('collapsedColumns')
  })
}

export function startBoardDocumentSession(): Promise<EditorSession<BoardFileDoc>> {
  if (!orca.document) {
    throw new Error('orca.document is only available inside a custom editor')
  }
  return orca.document.session<BoardFileDoc>({
    decode: decodeBoardContent,
    encode: encodeBoardContent,
    merge: mergeBoardDocs,
    debounceMs: 250
  })
}

export interface CachedFirstLoadOptions {
  loadDoc?: () => Promise<void>
  getBoardState: (input: { includeDone: boolean; forceRefresh: boolean }) => Promise<BoardState>
  triggerRefresh: () => Promise<BoardState>
  onInitialBoard: (board: BoardState) => void
  onRefreshedBoard?: (board: BoardState) => void
  onRefreshStart?: () => void
  onRefreshEnd?: () => void
  onRefreshError?: (err: unknown) => void
}

/**
 * Loads the warmed worker cache first (`forceRefresh: false`) so the full board paints
 * instantaneously, then immediately triggers a background `fleet.refresh` that pushes
 * `fleet.boardUpdated` without flashing a loading state.
 */
export async function loadBoardCachedFirst(opts: CachedFirstLoadOptions): Promise<BoardState> {
  const docPromise = opts.loadDoc ? opts.loadDoc() : Promise.resolve()
  const [cachedBoard] = await Promise.all([
    opts.getBoardState({ includeDone: true, forceRefresh: false }),
    docPromise
  ])
  opts.onInitialBoard(cachedBoard)
  opts.onRefreshStart?.()
  void opts
    .triggerRefresh()
    .then((freshBoard) => {
      opts.onRefreshedBoard?.(freshBoard)
    })
    .catch((err) => {
      opts.onRefreshError?.(err)
    })
    .finally(() => {
      opts.onRefreshEnd?.()
    })
  return cachedBoard
}
