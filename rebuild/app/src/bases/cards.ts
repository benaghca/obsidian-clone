import "../styles/bases-cards.css";
import { asType, fits, type PropertyType } from "../editor/frontmatter";

export const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
import { noteName } from "../paths";
import { formatDate } from "../settings/dateFormat";
import { h } from "../shell/dom";
import { propertyIndex } from "../shell/propertyIndex";
import { whereFromEvent, type Group } from "../tabs";
import type { Workspace } from "../workspace";
import { shownItems, shownValue, type Value } from "./expression";
import { leaves, linkNodes } from "./linkText";
import { baseModel, noteKey } from "./model";

export type BaseModel = ReturnType<typeof baseModel>;
export type SelectedEntry = ReturnType<BaseModel["select"]>[number];

export interface CardLayoutInput {
  count: number;
  width: number;
  height: number;
  scrollTop: number;
  cardSize: number;
  propCount: number;
  coverHeight: number;
  gap?: number;
  padding?: number;
  overscanRows?: number;
}

export interface CardLayoutResult {
  cols: number;
  cardHeight: number;
  rowPitch: number;
  totalRows: number;
  virtual: boolean;
  firstRow: number;
  endRow: number;
  firstIndex: number;
  endIndex: number;
  topSpace: number;
  bottomSpace: number;
  visibleStartRow: number;
  visibleEndRow: number;
}

/** Pure grid layout and virtualization calculation for card views. */
export function cardLayout(input: CardLayoutInput): CardLayoutResult {
  const gap = input.gap ?? 16;
  const padding = input.padding ?? 16;
  const overscanRows = input.overscanRows ?? 2;
  const cardSize = Math.max(80, input.cardSize || 220);
  const effWidth = input.width > 0 ? input.width : 880;
  const effHeight = input.height > 0 ? input.height : 600;
  const scrollTop = Math.max(0, input.scrollTop || 0);
  const innerWidth = Math.max(cardSize, effWidth - padding * 2);
  const cols = Math.max(1, Math.floor((innerWidth + gap) / (cardSize + gap)));
  const coverHeight = Math.max(0, input.coverHeight || 0);
  const propCount = Math.max(0, input.propCount || 0);
  // 2px border + coverHeight + 22px body vertical padding + 20px title + (8px title gap + 22px per property row)
  const cardHeight = 2 + coverHeight + 22 + 20 + (propCount > 0 ? 8 + propCount * 22 : 0);
  const rowPitch = cardHeight + gap;
  const count = Math.max(0, input.count || 0);
  const totalRows = count > 0 ? Math.ceil(count / cols) : 0;
  const virtual = count > 200;
  const visibleRows = Math.max(1, Math.ceil(effHeight / rowPitch));
  const rawStartRow = Math.max(0, Math.floor((scrollTop - padding) / rowPitch));
  const visibleStartRow = Math.min(totalRows, rawStartRow);
  const visibleEndRow = Math.min(totalRows, Math.max(visibleStartRow + 1, Math.ceil((scrollTop + effHeight - padding) / rowPitch)));
  const firstRow = virtual
    ? Math.min(Math.max(0, totalRows - visibleRows), Math.max(0, rawStartRow - overscanRows))
    : 0;
  const endRow = virtual
    ? Math.min(totalRows, firstRow + visibleRows + overscanRows * 2)
    : totalRows;
  const firstIndex = firstRow * cols;
  const endIndex = Math.min(count, endRow * cols);
  const topSpace = virtual ? firstRow * rowPitch : 0;
  const bottomSpace = virtual ? Math.max(0, (totalRows - endRow) * rowPitch) : 0;
  return {
    cols,
    cardHeight,
    rowPitch,
    totalRows,
    virtual,
    firstRow,
    endRow,
    firstIndex,
    endIndex,
    topSpace,
    bottomSpace,
    visibleStartRow,
    visibleEndRow,
  };
}

/** Clean a frontmatter/formula image property value and resolve it to a vault image path. */
export function resolveCoverPath(ws: Workspace, rawValue: Value, fromPath: string): string | null {
  let raw = "";
  if (typeof rawValue === "string") raw = rawValue.trim();
  else if (Array.isArray(rawValue) && rawValue.length > 0) raw = shownValue(rawValue[0] ?? "").trim();
  if (!raw) return null;
  if (raw.startsWith("![[") && raw.endsWith("]]")) raw = raw.slice(3, -2).trim();
  else if (raw.startsWith("[[") && raw.endsWith("]]")) raw = raw.slice(2, -2).trim();
  else {
    const mdMatch = /^!?\[[^\]]*\]\(([^)]+)\)$/.exec(raw);
    if (mdMatch) raw = mdMatch[1].trim();
  }
  const pipeIdx = raw.indexOf("|");
  if (pipeIdx !== -1) raw = raw.slice(0, pipeIdx).trim();
  const hashIdx = raw.indexOf("#");
  if (hashIdx !== -1) raw = raw.slice(0, hashIdx).trim();
  if (!raw) return null;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Keep raw string if percent-decoding fails
  }
  const resolved = ws.resolve(raw, fromPath);
  if (resolved && IMAGE_EXT.test(resolved)) return resolved;
  const lower = raw.toLowerCase();
  const match = ws.vault.files.find(
    (f) => !f.is_dir && IMAGE_EXT.test(f.path) && (f.path.toLowerCase() === lower || f.name.toLowerCase() === lower),
  );
  return match ? match.path : null;
}

interface CoverHandle {
  path: string;
  held: ReturnType<Workspace["embeds"]["image"]>;
  unwatch: () => void;
}

export function createCardGrid(ws: Workspace, group: Group, scroller: HTMLElement) {
  const el = h("div", { class: "bases-cards", role: "list", "aria-label": "Results" });
  const covers = new WeakMap<HTMLElement, CoverHandle>();
  const activeCovers = new Set<HTMLElement>();
  let currentModel: BaseModel | null = null;
  let currentSelected: SelectedEntry[] = [];
  let currentTypes = new Map<string, PropertyType>();
  let lastFirstIndex = -1;
  let lastEndIndex = -1;
  let lastCols = -1;
  let lastLayout: CardLayoutResult | null = null;
  let gone = false;

  function releaseCover(card: HTMLElement) {
    const handle = covers.get(card);
    if (!handle) return;
    covers.delete(card);
    activeCovers.delete(card);
    handle.unwatch();
    handle.held.release();
  }

  function releaseAllCovers() {
    for (const card of [...activeCovers]) releaseCover(card);
    activeCovers.clear();
  }

  function propType(key: string, value: Value): PropertyType {
    if (key === "file.mtime" || key === "file.ctime") return "datetime";
    if (key === "file.tags") return "tags";
    if (key === "file.size" || typeof value === "number") return "number";
    return currentTypes.get(noteKey(key)) ?? (Array.isArray(value) ? "list" : typeof value === "boolean" ? "checkbox" : "text");
  }

  function renderCardValue(key: string, entry: SelectedEntry, model: BaseModel): HTMLElement {
    let value = entry.context.get(key);
    const p = entry.row.props.find((prop) => prop.key === noteKey(key));
    const want = propertyIndex(ws).host.typeOf(noteKey(key));
    if (p && want && fits(p, want)) value = asType(p, want);
    const kind = propType(key, value);
    const box = h("div", {
      class: "bases-card-value",
      "data-property": key,
      "data-value": value === null ? "" : Array.isArray(value) ? shownItems(value.map(item => item ?? "")).join(", ") : String(value),
      "data-type": kind,
    });
    if (value === null || value === "") return box;
    if (kind === "date" || kind === "datetime") {
      const shown = shownValue(value), text = /Z$/.test(shown) ? formatDate(new Date(shown), "YYYY-MM-DDTHH:mm:ss") : shown;
      box.textContent = text;
    } else if (typeof value === "boolean") {
      const checkbox = h("input", { type: "checkbox", "aria-label": model.label(key) });
      checkbox.checked = value;
      checkbox.disabled = true;
      box.append(checkbox);
    } else if (Array.isArray(value)) {
      for (const item of leaves(value)) box.append(h("span", { class: "property-pill is-tag" }, ...linkNodes(ws, group, entry.row.file.path, item)));
    } else {
      box.append(...linkNodes(ws, group, entry.row.file.path, String(value)));
    }
    return box;
  }

  function loadCoverForCard(card: HTMLElement) {
    if (gone || covers.has(card)) return;
    const coverBox = card.querySelector<HTMLElement>(".bases-card-cover");
    const coverPath = coverBox?.dataset.coverPath;
    if (!coverBox || !coverPath) return;
    const fit = coverBox.dataset.imageFit === "contain" ? "contain" : "cover";
    const applyImage = (held: ReturnType<Workspace["embeds"]["image"]>) => {
      void held.url.then(
        (url) => {
          if (gone || covers.get(card)?.held !== held) return;
          let img = coverBox.querySelector<HTMLImageElement>("img.bases-card-image");
          if (!img) {
            img = h("img", { class: "bases-card-image", alt: "" });
            img.decoding = "async";
            coverBox.replaceChildren(img);
          }
          img.style.objectFit = fit;
          img.src = url;
        },
        () => {},
      );
    };
    const held = ws.embeds.image(coverPath);
    const unwatch = ws.embeds.watch(coverPath, () => {
      const current = covers.get(card);
      if (!current || gone) return;
      current.held.release();
      const nextHeld = ws.embeds.image(coverPath);
      current.held = nextHeld;
      applyImage(nextHeld);
    });
    covers.set(card, { path: coverPath, held, unwatch });
    activeCovers.add(card);
    applyImage(held);
  }

  function syncVisibleCovers() {
    if (gone || !currentModel || !currentModel.image || !lastLayout) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const hasViewport = scrollerRect.height > 0 && scrollerRect.width > 0;
    const cards = el.querySelectorAll<HTMLElement>(".bases-card");
    for (const card of cards) {
      const idx = Number(card.dataset.index ?? "-1");
      const row = idx >= 0 ? Math.floor(idx / lastLayout.cols) : -1;
      let visible = row >= lastLayout.visibleStartRow && row < lastLayout.visibleEndRow;
      if (visible && hasViewport) {
        const rect = card.getBoundingClientRect();
        if (rect.height > 0 && (rect.bottom <= scrollerRect.top || rect.top >= scrollerRect.bottom)) visible = false;
      }
      if (!visible) {
        if (covers.has(card)) releaseCover(card);
        continue;
      }
      if (!covers.has(card)) loadCoverForCard(card);
    }
  }

  function buildCard(entry: SelectedEntry, index: number, model: BaseModel, propKeys: string[], coverHeight: number): HTMLElement {
    const filePath = entry.row.file.path;
    const openCard = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest("input,button,a")) return;
      e.preventDefault();
      void ws.open(filePath, { where: e.button === 1 ? "tab" : whereFromEvent(e), group });
    };
    const card = h("div", {
      class: "bases-card",
      role: "listitem",
      tabindex: "0",
      "data-path": filePath,
      "data-index": String(index),
      onclick: openCard,
      onauxclick: (e: MouseEvent) => {
        if (e.button === 1) openCard(e);
      },
      onkeydown: (e: KeyboardEvent) => {
        if ((e.target as Element).closest("a")) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void ws.open(filePath, { where: e.ctrlKey || e.metaKey ? "tab" : false, group });
        }
      },
    });
    if (model.image) {
      const cover = h("div", { class: "bases-card-cover", style: `height:${coverHeight}px` });
      const rawCover = entry.context.get(model.image);
      const resolved = resolveCoverPath(ws, rawCover, filePath);
      if (resolved) {
        cover.dataset.coverPath = resolved;
        cover.dataset.imageFit = model.imageFit;
      }
      card.append(cover);
    }
    const body = h("div", { class: "bases-card-body" }, h("div", { class: "bases-card-title" }, noteName(filePath)));
    for (const key of propKeys) {
      body.append(
        h(
          "div",
          { class: "bases-card-prop", "data-property": key },
          h("span", { class: "bases-card-key" }, model.label(key)),
          renderCardValue(key, entry, model),
        ),
      );
    }
    card.append(body);
    return card;
  }

  function paint(force = false) {
    if (gone || !currentModel) return;
    const model = currentModel;
    const selected = currentSelected;
    const propKeys = model.columns.filter((k) => noteKey(k) !== "file.name");
    const coverHeight = model.image ? Math.round(model.cardSize * model.imageAspectRatio) : 0;
    el.style.setProperty("--bases-card-size", `${model.cardSize}px`);
    el.style.setProperty("--bases-card-cover-height", `${coverHeight}px`);
    el.setAttribute("aria-rowcount", String(selected.length));

    const layout = cardLayout({
      count: selected.length,
      width: scroller.clientWidth,
      height: scroller.clientHeight,
      scrollTop: scroller.scrollTop,
      cardSize: model.cardSize,
      propCount: propKeys.length,
      coverHeight,
    });
    lastLayout = layout;

    const rangeChanged =
      force ||
      layout.firstIndex !== lastFirstIndex ||
      layout.endIndex !== lastEndIndex ||
      layout.cols !== lastCols;

    if (rangeChanged) {
      lastFirstIndex = layout.firstIndex;
      lastEndIndex = layout.endIndex;
      lastCols = layout.cols;
      releaseAllCovers();
      el.style.paddingTop = `${16 + layout.topSpace}px`;
      el.style.paddingBottom = `${16 + layout.bottomSpace}px`;
      const fragment = document.createDocumentFragment();
      for (let i = layout.firstIndex; i < layout.endIndex; i++) {
        fragment.append(buildCard(selected[i], i, model, propKeys, coverHeight));
      }
      el.replaceChildren(fragment);
    }
    syncVisibleCovers();
  }

  return {
    el,
    render(model: BaseModel, selected: SelectedEntry[], types: Map<string, PropertyType>, force = true) {
      currentModel = model;
      currentSelected = selected;
      currentTypes = types;
      paint(force);
    },
    onScroll() {
      paint(false);
    },
    onResize() {
      paint(true);
    },
    clear() {
      releaseAllCovers();
      el.replaceChildren();
      lastFirstIndex = -1;
      lastEndIndex = -1;
      lastCols = -1;
    },
    dispose() {
      gone = true;
      releaseAllCovers();
      el.remove();
    },
  };
}
