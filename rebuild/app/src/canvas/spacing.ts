import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { headingLabel } from "../editor/headings";

/** Whether a card's note opens with an H1 that is its name (`# Name`): the card's own title would say it twice. */
export function opensWithName(state: EditorState, name: string) {
  const first = syntaxTree(state).topNode.firstChild;
  return first?.name === "ATXHeading1" && headingLabel(state.doc.sliceString(first.from, first.to)) === name;
}

// Only detached card previews get block margins. Editable CodeMirror DOM is untouched.
export function spaceCardBody(content: HTMLElement, state: EditorState) {
  if (content.childElementCount < 2) return; // One-block previews already have zero outer spacing.
  const doc = state.doc;
  const lines = [...content.children] as HTMLElement[], covered = new Set<HTMLElement>();
  for (let block = syntaxTree(state).topNode.firstChild; block; block = block.nextSibling) {
    const first = doc.lineAt(block.from).number, last = doc.lineAt(Math.max(block.from, block.to - 1)).number;
    const children = lines.filter(el => Number(el.dataset.line) >= first && Number(el.dataset.line) <= last);
    if (!children.length) continue;
    children.forEach(el => covered.add(el));
    children[0].classList.add("canvas-block"); children.at(-1)!.classList.add("canvas-block-end");
    if (block.name === "Paragraph") children[0].classList.add("canvas-paragraph");
    if (["BulletList", "OrderedList"].includes(block.name)) children.forEach(el => el.classList.add("canvas-list"));
  }
  for (const line of lines) if (!covered.has(line) && !line.textContent?.trim()) line.remove();
}

const PAD = 16, TIGHT_PAD = 5;
/** Above this a card shows several lines whatever its padding. */
const SMALL_CARD = 120;
const fitting = new Map<HTMLElement, { content: HTMLElement; height: number }>();
let fitFrame = 0;
/**
 * A small text card whose text doesn't fit inside its usual padding gives up some of it, top and
 * bottom, as Obsidian does: a new card (60px) then shows its two lines whole instead of cutting the
 * second. The size saved in the board is not changed. The cards of one frame are measured together,
 * before it is painted, so a board of small cards lays out once.
 */
export function fitCardText(card: HTMLElement, content: HTMLElement, node: { height: number }) {
  fitting.set(card, { content, height: node.height });
  fitFrame ||= requestAnimationFrame(() => {
    fitFrame = 0;
    const cards = [...fitting];
    fitting.clear();
    for (const [card] of cards) if (card.style.getPropertyValue("--card-pad")) card.style.removeProperty("--card-pad");
    const pads = cards.flatMap(([card, { content, height }]) => {
      if (height > SMALL_CARD || !content.isConnected || content.scrollHeight <= content.clientHeight) return [];
      const text = content.scrollHeight - 2 * PAD;
      return [[card, Math.max(TIGHT_PAD, Math.floor((content.clientHeight - text) / 2))] as const];
    });
    for (const [card, pad] of pads) card.style.setProperty("--card-pad", `${pad}px`);
  });
}

/** The height that shows all of a text card's text, with its usual padding and its border. */
export function cardTextHeight(card: HTMLElement, content: HTMLElement): number {
  const pad = card.style.getPropertyValue("--card-pad"), { bottom, height } = content.style;
  card.style.removeProperty("--card-pad");
  content.style.bottom = content.style.height = "auto";
  const full = content.offsetHeight + card.offsetHeight - card.clientHeight;
  content.style.bottom = bottom;
  content.style.height = height;
  if (pad) card.style.setProperty("--card-pad", pad);
  return Math.ceil(full);
}
