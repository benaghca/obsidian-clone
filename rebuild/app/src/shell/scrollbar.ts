// Whether a press on a scroll container itself is on one of its scrollbars or on its padding: both make the
// container the event's target, and only their position tells them apart.

/** An element's scroll geometry, as `scrollbarHit` reads it from the DOM. */
export interface ScrollGeometry {
  /** The border box, in client coordinates. */
  box: { left: number; top: number; right: number; bottom: number };
  border: { left: number; top: number; right: number; bottom: number };
  clientLeft: number;
  clientWidth: number;
  clientHeight: number;
  offsetWidth: number;
  offsetHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  /** Right-to-left: a vertical overlay scrollbar sits on the left. */
  rtl: boolean;
  /** `scrollbar-width: none`: no scrollbar is drawn, overlay or not. */
  hidden: boolean;
}

/**
 * The width taken for an overlay scrollbar, which reserves no space and is drawn over the padding at the edge:
 * the widest of the platform ones (an expanded Windows overlay bar is 16px, a macOS one 15px).
 */
export const OVERLAY_SCROLLBAR = 16;

/**
 * Whether the point (`x`, `y`) on the element is on a scrollbar.
 * - A scrollbar that reserves space (a classic one, or a `scrollbar-gutter`) is the strip between the padding
 *   box and the border: its width is what the offset size has beyond the client size and the borders. It is on
 *   the left when the client box starts further in than the left border does (right-to-left), else on the right;
 *   a horizontal one is at the bottom.
 * - With nothing reserved, a scrollbar that is there is an overlay one, taken as `OVERLAY_SCROLLBAR` wide at the
 *   inline end (left when right-to-left) and at the bottom.
 * A scrollbar only counts while its axis can scroll (an empty gutter is padding), and the borders never count.
 */
export function scrollbarAt(g: ScrollGeometry, x: number, y: number): boolean {
  const { box, border } = g;
  const left = box.left + border.left, right = box.right - border.right;
  const top = box.top + border.top, bottom = box.bottom - border.bottom;
  if (x < left || x >= right || y < top || y >= bottom) return false;
  const reservedV = g.offsetWidth - g.clientWidth - border.left - border.right;
  const reservedH = g.offsetHeight - g.clientHeight - border.top - border.bottom;
  const overlay = g.hidden ? 0 : OVERLAY_SCROLLBAR;
  const v = g.scrollHeight > g.clientHeight ? (reservedV > 0 ? reservedV : overlay) : 0;
  const h = g.scrollWidth > g.clientWidth ? (reservedH > 0 ? reservedH : overlay) : 0;
  const onLeft = reservedV > 0 ? g.clientLeft - border.left > 0 : g.rtl;
  if (v > 0 && (onLeft ? x < left + v : x >= right - v)) return true;
  return h > 0 && y >= bottom - h;
}

/** Whether a press at the event's point on `el` itself is on its scrollbar rather than its padding. */
export function scrollbarHit(el: HTMLElement, e: { clientX: number; clientY: number }): boolean {
  const style = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  const r = el.getBoundingClientRect();
  return scrollbarAt({
    box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    border: { left: px(style.borderLeftWidth), top: px(style.borderTopWidth), right: px(style.borderRightWidth), bottom: px(style.borderBottomWidth) },
    clientLeft: el.clientLeft,
    clientWidth: el.clientWidth,
    clientHeight: el.clientHeight,
    offsetWidth: el.offsetWidth,
    offsetHeight: el.offsetHeight,
    scrollWidth: el.scrollWidth,
    scrollHeight: el.scrollHeight,
    rtl: style.direction === "rtl",
    hidden: (style as CSSStyleDeclaration & { scrollbarWidth?: string }).scrollbarWidth === "none",
  }, e.clientX, e.clientY);
}
