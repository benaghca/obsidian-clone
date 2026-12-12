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
  /** The computed `overflow-x` and `overflow-y`. */
  overflowX: string;
  overflowY: string;
}

/** Overflow policies under which the user can scroll an axis, with a scrollbar. */
const USER_SCROLLS = new Set(["auto", "scroll", "overlay"]);

/**
 * Whether the point (`x`, `y`) on the element is on one of its scrollbars.
 *
 * Only a scrollbar that reserves space counts: the strip between the padding box and the border, as wide as
 * the offset size beyond the client size and the borders. A vertical one is on the left when the client box
 * starts further in than the left border (right-to-left), else on the right; a horizontal one is at the
 * bottom. It counts only while its axis can scroll and the overflow policy lets the user scroll it (not
 * `hidden` or `clip`, where a `scrollbar-gutter` is empty space). The borders never count.
 *
 * An overlay scrollbar reserves nothing and leaves no trace in the geometry (it may be hidden, or narrower than
 * any guess), so a press where one might be drawn is padding here. The app's note pane always reserves its
 * gutter (`scrollbar-gutter: stable` and styled scrollbars, which the webviews never draw as overlays).
 */
export function scrollbarAt(g: ScrollGeometry, x: number, y: number): boolean {
  const { box, border } = g;
  const left = box.left + border.left, right = box.right - border.right;
  const top = box.top + border.top, bottom = box.bottom - border.bottom;
  if (x < left || x >= right || y < top || y >= bottom) return false;
  const v = USER_SCROLLS.has(g.overflowY) && g.scrollHeight > g.clientHeight
    ? g.offsetWidth - g.clientWidth - border.left - border.right : 0;
  const h = USER_SCROLLS.has(g.overflowX) && g.scrollWidth > g.clientWidth
    ? g.offsetHeight - g.clientHeight - border.top - border.bottom : 0;
  const onLeft = g.clientLeft - border.left > 0;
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
    overflowX: style.overflowX,
    overflowY: style.overflowY,
  }, e.clientX, e.clientY);
}
