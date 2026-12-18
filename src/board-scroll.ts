// Scroll preservation and no-op DOM rebuild skipping for the full-width board editor.

export interface ScrollPosition {
  scrollTop: number
  scrollLeft: number
}

export interface ScrollSnapshot {
  windowX: number
  windowY: number
  containers: Record<string, ScrollPosition>
}

export interface ScrollableElementLike {
  getAttribute(name: string): string | null
  scrollTop: number
  scrollLeft: number
}

export interface ScrollRootLike {
  querySelectorAll(selector: string): Iterable<ScrollableElementLike>
}

export interface WindowScrollLike {
  scrollX: number
  scrollY: number
  scrollTo(x: number, y: number): void
}

export function captureScrollSnapshot(
  root: ScrollRootLike,
  win?: WindowScrollLike | null
): ScrollSnapshot {
  const containers: Record<string, ScrollPosition> = {}
  for (const el of root.querySelectorAll('[data-scroll-key]')) {
    const key = el.getAttribute('data-scroll-key')
    if (!key) continue
    containers[key] = {
      scrollTop: el.scrollTop,
      scrollLeft: el.scrollLeft
    }
  }
  return {
    windowX: win?.scrollX ?? 0,
    windowY: win?.scrollY ?? 0,
    containers
  }
}

export function restoreScrollSnapshot(
  root: ScrollRootLike,
  snapshot: ScrollSnapshot,
  win?: WindowScrollLike | null
): void {
  for (const el of root.querySelectorAll('[data-scroll-key]')) {
    const key = el.getAttribute('data-scroll-key')
    if (!key) continue
    const saved = snapshot.containers[key]
    if (!saved) continue
    el.scrollTop = saved.scrollTop
    el.scrollLeft = saved.scrollLeft
  }
  if (win && (win.scrollX !== snapshot.windowX || win.scrollY !== snapshot.windowY)) {
    win.scrollTo(snapshot.windowX, snapshot.windowY)
  }
}

export interface RenderPreservingScrollOptions {
  root: ScrollRootLike & { innerHTML: string }
  html: string
  lastHtml: string | null
  win?: WindowScrollLike | null
  beforeSwap?: () => void
  afterSwap?: () => void
}

export function renderPreservingScroll(opts: RenderPreservingScrollOptions): {
  rendered: boolean
  html: string
} {
  if (opts.lastHtml !== null && opts.html === opts.lastHtml) {
    return { rendered: false, html: opts.lastHtml }
  }
  const snapshot = captureScrollSnapshot(opts.root, opts.win)
  opts.beforeSwap?.()
  opts.root.innerHTML = opts.html
  restoreScrollSnapshot(opts.root, snapshot, opts.win)
  opts.afterSwap?.()
  return { rendered: true, html: opts.html }
}
