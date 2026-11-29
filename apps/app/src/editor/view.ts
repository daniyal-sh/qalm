/** Pure editor view maths: zoom, page layout and virtualization, PDF width buckets, pen-button tool switching. */
import { readingsOf, threadBox, type BBox, type Comment, type Item, type PageInfo, type Reading } from '@qalm/core';

export const MIN_ZOOM = 0.75;
export const MAX_ZOOM = 4;
export const PAGE_GAP = 24;

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(z) ? z : 1));

/** Zoom steps for the +/- buttons. */
const STEPS = [0.75, 1, 1.25, 1.5, 2, 3, 4];
export function stepZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return STEPS.find((s) => s > z + 1e-3) ?? MAX_ZOOM;
  return [...STEPS].reverse().find((s) => s < z - 1e-3) ?? MIN_ZOOM;
}

/**
 * The page width at zoom 1: fits the viewport (minus margins), capped so pages don't get huge on
 * desktop monitors.
 */
export function baseWidth(viewportW: number, maxPageW = 900, margin = 24): number {
  return Math.max(200, Math.min(maxPageW, viewportW - margin * 2));
}

/** px width of a page: the widest page in the notebook fills `base × zoom`, others scale with their page size. */
export function pageWidthPx(page: Pick<PageInfo, 'size'>, widestPageW: number, base: number, zoom: number): number {
  return Math.round(base * zoom * (page.size.w / widestPageW));
}

/**
 * The PDF background render width: the nearest bucket (1×, 2× or 4× the zoom-1 width) at or above
 * the displayed width, times the device pixel ratio, so zooming doesn't re-render on every step.
 */
export function pdfBucketWidth(displayW: number, zoom1W: number, pixelRatio = 1, maxPx = PDF_MAX_PX): number {
  const ratio = displayW / zoom1W;
  const bucket = ratio <= 1.001 ? 1 : ratio <= 2.001 ? 2 : 4;
  return Math.min(maxPx, Math.round(zoom1W * bucket * Math.max(1, Math.min(pixelRatio, 3))));
}

/** Widest PDF background bitmap (px): an A4 page at 4096 px is 4096×5797, ~95 MB of RGBA, so never wider. */
export const PDF_MAX_PX = 4096;

/**
 * The PDF background width for a page: pages in view get their zoom bucket; pages only mounted ahead of the scroll
 * (overscan) get the 1× bucket, so zooming in never keeps several huge bitmaps alive off screen.
 */
export function pdfRenderWidth(displayW: number, zoom: number, pixelRatio: number, visible: boolean): number {
  const zoom1W = displayW / zoom;
  return pdfBucketWidth(visible ? displayW : Math.min(displayW, zoom1W), zoom1W, pixelRatio);
}

/**
 * Pages to render at all (placeholders included): the mounted range plus `extra` pages of plain page outlines on
 * each side, so a fast fling shows page shapes without rendering hundreds of views.
 */
export function windowRange([first, last]: [number, number], count: number, extra = 6): [number, number] {
  if (count === 0 || last < first) return [0, -1];
  return [Math.max(0, first - extra), Math.min(count - 1, last + extra)];
}

/**
 * A key for what the editor shows at scroll offset `y`: it re-renders only when this changes, not on every
 * scroll event.
 */
export function viewKey(slots: PageSlot[], y: number, viewportH: number, overscan = 2): string {
  const [f, l] = mountedRange(slots, y, viewportH, overscan);
  const [vf, vl] = mountedRange(slots, y, viewportH, 0);
  return `${f}:${l}:${vf}:${vl}:${currentPageIndex(slots, y, viewportH)}`;
}

export interface PageSlot {
  id: string;
  top: number;
  width: number;
  height: number;
}

/** Vertical stack of pages (px), with `gap` between them and `pad` above the first. */
export function layoutPages(pages: Pick<PageInfo, 'id' | 'size'>[], base: number, zoom: number, gap = PAGE_GAP, pad = gap): PageSlot[] {
  const widest = Math.max(1, ...pages.map((p) => p.size.w));
  let y = pad;
  return pages.map((p) => {
    const width = pageWidthPx(p, widest, base, zoom);
    const height = Math.round((width * p.size.h) / p.size.w);
    const slot = { id: p.id, top: y, width, height };
    y += height + gap;
    return slot;
  });
}

export function contentHeight(slots: PageSlot[], gap = PAGE_GAP): number {
  const last = slots[slots.length - 1];
  return last ? last.top + last.height + gap : gap;
}

/** Index of the page most in view (largest visible height). */
export function currentPageIndex(slots: PageSlot[], scrollY: number, viewportH: number): number {
  let best = 0;
  let bestH = -Infinity;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!;
    const h = Math.min(s.top + s.height, scrollY + viewportH) - Math.max(s.top, scrollY);
    if (h > bestH) {
      bestH = h;
      best = i;
    }
  }
  return best;
}

/** Pages to mount: those intersecting the viewport, plus `overscan` on each side (tech-spec §2: ±2). */
export function mountedRange(slots: PageSlot[], scrollY: number, viewportH: number, overscan = 2): [number, number] {
  if (!slots.length) return [0, -1];
  let first = slots.findIndex((s) => s.top + s.height >= scrollY);
  if (first < 0) first = slots.length - 1;
  let last = first;
  while (last + 1 < slots.length && slots[last + 1]!.top <= scrollY + viewportH) last++;
  return [Math.max(0, first - overscan), Math.min(slots.length - 1, last + overscan)];
}

/**
 * Presentation: the zoom at which `page` fits whole in `view` with `margin` px around it. Not clamped to MIN_ZOOM (a
 * tall page on a wide screen needs less), only kept above 0.1 and at most MAX_ZOOM.
 */
export function fitZoom(page: Pick<PageInfo, 'size'>, widestPageW: number, base: number, view: { w: number; h: number }, margin = 24): number {
  const w1 = base * (page.size.w / Math.max(1, widestPageW)); // the page's px width at zoom 1
  const h1 = (w1 * page.size.h) / page.size.w;
  const z = Math.min((view.w - 2 * margin) / w1, (view.h - 2 * margin) / h1);
  return Math.max(0.1, Math.min(MAX_ZOOM, Number.isFinite(z) ? z : 1));
}

/** Presentation: the scroll offset that centres `slot` vertically in a viewport `viewH` high. */
export function centredScroll(slot: Pick<PageSlot, 'top' | 'height'>, viewH: number): number {
  return Math.max(0, Math.round(slot.top + slot.height / 2 - viewH / 2));
}

/**
 * Where content offset `y` in layout `from` lands in layout `to` (the same pages at another zoom or width): the same
 * point on the same page. The padding above the first page and the gaps between pages are fixed px, not scaled, so
 * scaling the whole offset by the zoom ratio drifts by a gap per page (pages off, deep in a long PDF).
 */
export function mapAcrossLayouts(from: readonly PageSlot[], to: readonly PageSlot[], y: number): number {
  if (!from.length || from.length !== to.length) return y;
  let i = -1;
  // the last page starting at or above y (binary search: PDFs run to hundreds of pages)
  let lo = 0;
  let hi = from.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (from[mid]!.top <= y) {
      i = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (i < 0) return y - from[0]!.top + to[0]!.top; // in the padding above the first page
  const a = from[i]!;
  const b = to[i]!;
  if (y <= a.top + a.height) return b.top + ((y - a.top) / Math.max(1, a.height)) * b.height;
  return b.top + b.height + (y - a.top - a.height); // in the gap below the page
}

/** Width of the scrolled content: the viewport, or the widest page plus margins when zoomed wider than it. */
export function contentWidth(viewportW: number, slots: readonly Pick<PageSlot, 'width'>[]): number {
  return Math.max(viewportW, slots.reduce((m, s) => Math.max(m, s.width), 0) + 48);
}

/**
 * Scroll offsets (x, y) after a layout change that put content `point` (in layout `from`'s px) at viewport point
 * `at`. `from` / `to` are the layouts' slots and content widths (pages are centred, so x scales about the middle).
 */
export function anchoredScrollXY(
  from: { slots: readonly PageSlot[]; contentW: number },
  to: { slots: readonly PageSlot[]; contentW: number },
  point: { x: number; y: number },
  at: { x: number; y: number },
): { x: number; y: number } {
  const wFrom = from.slots.reduce((m, s) => Math.max(m, s.width), 0);
  const wTo = to.slots.reduce((m, s) => Math.max(m, s.width), 0);
  const ratio = wFrom > 0 && wTo > 0 ? wTo / wFrom : 1;
  const x = to.contentW / 2 + (point.x - from.contentW / 2) * ratio - at.x;
  const y = mapAcrossLayouts(from.slots, to.slots, point.y) - at.y;
  return { x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) };
}

export type ToolId = 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'text' | 'laser';

/** The pen button / squeeze / double-tap (tech-spec §3): toggles the eraser, or swaps back to the previous tool. */
export function penButtonTool(gesture: 'eraser' | 'last' | 'none', tool: ToolId, previous: ToolId): ToolId {
  if (gesture === 'none') return tool;
  if (gesture === 'eraser') return tool === 'eraser' ? (previous === 'eraser' ? 'pen' : previous) : 'eraser';
  return previous;
}

export interface Anchor {
  /** the thread's comment id */
  id: string;
  bbox: BBox;
  active: boolean;
}

/**
 * Comment pins for a page: one per open thread with a place (its strokes, live, or its box), plus the active
 * comment's, even if resolved. Threads whose ink is gone, or on the whole page, have no pin.
 */
export function commentAnchors(comments: Comment[], activeCommentId: string | null, items: readonly Item[] = []): Anchor[] {
  const out: Anchor[] = [];
  for (const c of comments) {
    if (c.resolved && c.id !== activeCommentId) continue;
    const bbox = threadBox(c, items);
    if (bbox) out.push({ id: c.id, bbox, active: c.id === activeCommentId });
  }
  return out;
}

/** Quote for a comment card: the readings of its strokes (fresh ones; none while they are stale). */
export function threadQuote(readings: readonly Reading[], c: Comment): string | null {
  const t = readingsOf(readings, c.anchorIds ?? [])
    .filter((r) => !r.stale)
    .map((r) => r.text.trim())
    .filter(Boolean)
    .join(' / ');
  return t || null;
}

/** The pin hit target for a tap at page point (x, y), if any (pins sit just right of the line's top-right corner). */
export function hitAnchor(anchors: Anchor[], x: number, y: number, radius = 10): Anchor | null {
  for (const a of anchors) {
    const cx = a.bbox[2] + 9;
    const cy = a.bbox[1] + 5;
    if (Math.hypot(x - cx, y - cy) <= radius) return a;
  }
  return null;
}

/** A notebook imported from a PDF (any page has a PDF background): its pages get an insert-page button between them. */
export const isPdfNotebook = (pages: readonly Pick<PageInfo, 'background'>[]) => pages.some((p) => p.background.kind === 'pdf');

/**
 * The page added after `pages[at]`. After a written page it continues that page's size and paper. After a PDF page it
 * takes the PDF page's size (so it lines up when scrolling and exporting) and the paper of the nearest written page,
 * earlier pages first, so "Apply to all pages" on any written page sets the paper of pages inserted later (and undoing
 * it does too). With no written page yet: blank, the notebook's paper. No page: the notebook's defaults.
 */
export function newPageAfter(pages: readonly Pick<PageInfo, 'size' | 'paper' | 'paperColor' | 'background'>[], at: number): Partial<PageInfo> {
  const after = pages[at];
  if (!after) return {};
  if (after.background.kind === 'paper') return { size: after.size, paper: after.paper, paperColor: after.paperColor };
  const written = (i: number) => pages[i]?.background.kind === 'paper';
  for (let d = 1; d < pages.length; d++) {
    for (const i of [at - d, at + d]) if (written(i)) return { size: after.size, paper: pages[i]!.paper, paperColor: pages[i]!.paperColor };
  }
  return { size: after.size };
}
