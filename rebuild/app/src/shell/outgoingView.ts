// Outgoing links view for the right sidebar, like Obsidian's: the notes the
// open note links to, with how many times, and its unresolved links faded
// below them; then "Unlinked mentions", the other notes' names that appear
// in it as plain text, each with a button that turns the mention into a
// link. Links are read after a switch has painted and after the link index
// refreshes (a second after a save). Unlinked mentions start collapsed and
// are only worked out while open: after a switch has painted, and 300ms
// after typing stops. Nothing here runs on a keystroke.

import { bareTarget } from "../links/internal";
import { compareNames, isNoteFile, noteName } from "../paths";
import { whereFromEvent } from "../tabs";
import type { Workspace } from "../workspace";
import { h } from "./dom";
import { icon } from "./icons";
import { outgoingTargets } from "./linksTags";
import { spansInSliced } from "./noteSpans";
import { propertyIndex } from "./propertyIndex";
import type { Menus } from "./menus";
import { afterPaint, bindRowMouse, highlighted, pagedRows, section, type SideView } from "./sideView";
import { linkAt } from "./tableLink";
import { scanUnlinked, type UnlinkedMention } from "./unlinked";

const DELAY = 300;
const SLICE_MS = 6;
/** Mentions drawn before a "Show more" row. */
const PAGE = 50;

export function createOutgoingView(ws: Workspace, menus: () => Menus): SideView {
  let unlinkedOpen = false;
  const links = section("Links", true, () => {});
  const unlinked = section("Unlinked mentions", false, (open) => {
    unlinkedOpen = open;
    if (open) schedule(0);
    else clearTimeout(timer);
  });
  const el = h("div", { class: "backlink-pane outgoing-link-pane" }, links.el, unlinked.el);
  bindRowMouse(links.body, ws, menus);

  let active = false;
  let shownLinks = "";
  let shownUnlinked = "";
  let timer = 0;

  let linksRun = 0;
  async function renderLinks() {
    const mine = ++linksRun;
    const path = ws.active.path;
    const text = path ? ws.view.state.doc.toString() : "";
    const targets = path ? outgoingTargets(await spansInSliced(text)) : [];
    if (mine !== linksRun || !active || ws.active.path !== path) return;
    const resolved = new Map<string, string | null>();
    const counts = new Map<string, { path: string | null; name: string; target: string; n: number }>();
    for (const target of targets) {
      let dest = resolved.get(target.toLowerCase());
      if (dest === undefined) resolved.set(target.toLowerCase(), (dest = ws.resolve(target)));
      // An unresolved link keeps its folder, so that two notes of one name stay two and a click makes the right one.
      const bare = bareTarget(target);
      const name = isNoteFile(bare) ? bare.slice(0, -3) : bare;
      const key = dest ?? `?${name.toLowerCase()}`;
      const entry = counts.get(key) ?? { path: dest, name: dest ? noteName(dest) : name, target, n: 0 };
      entry.n++;
      counts.set(key, entry);
    }
    const byName = (a: { name: string }, b: { name: string }) => compareNames(a.name, b.name);
    const found = [...counts.values()].filter((c) => c.path).sort(byName);
    const unresolved = [...counts.values()].filter((c) => !c.path).sort(byName);
    // Same list as last time: leave the DOM (and its scroll) alone.
    const key = `${path}\n${[...found, ...unresolved].map((c) => `${c.path ?? "?"}:${c.name}:${c.n}`).join("\n")}`;
    if (key === shownLinks) return;
    shownLinks = key;
    links.body.replaceChildren(
      ...[...found, ...unresolved].map((c) =>
        h(
          "div",
          {
            class: `tree-item-self outgoing-link-item${c.path ? "" : " is-unresolved"}`,
            title: c.path ?? `${c.name} (not created yet)`,
            "data-preview-path": c.path ?? undefined,
            onclick: (e: MouseEvent) => {
              const where = whereFromEvent(e);
              if (c.path) void ws.open(c.path, { where });
              else void ws.openLink(c.target, where);
            },
          },
          h("div", { class: "tree-item-icon" }, icon(c.path ? "file-text" : "file", 16)),
          h("div", { class: "tree-item-inner" }, c.name),
          h("div", { class: "tree-item-flair" }, String(c.n)),
        ),
      ),
    );
    if (!path) links.body.append(h("div", { class: "search-empty-state" }, "No file is open."));
    else if (!targets.length) links.body.append(h("div", { class: "search-empty-state" }, "No outgoing links."));
    links.count.textContent = found.length + unresolved.length ? String(found.length + unresolved.length) : "";
  }

  function schedule(ms: number) {
    clearTimeout(timer);
    run++;
    if (active && unlinkedOpen) timer = window.setTimeout(() => void renderUnlinked(), ms);
  }

  // Worked out in slices of a few ms, so even a long note never blocks a frame.
  let run = 0;
  async function renderUnlinked() {
    const mine = ++run;
    const path = ws.active.path;
    // Notes go by their aliases too; a name comes before the same alias of another note.
    const aliases = path ? await propertyIndex(ws).aliases().catch(() => []) : [];
    if (mine !== run || !active || ws.active.path !== path) return;
    const names = [...ws.vault.includedNotes(), ...aliases.map((a) => ({ path: a.path, name: a.alias }))];
    const mentions: UnlinkedMention[] = [];
    const scan = path ? scanUnlinked(ws.view.state.doc.toString(), names, path, mentions) : null;
    const step = () => {
      if (mine !== run || !active) return;
      const until = performance.now() + SLICE_MS;
      while (scan && performance.now() < until) {
        if (scan.next().done) return show(path, mentions);
      }
      if (!scan) return show(path, mentions);
      setTimeout(step, 0);
    };
    step();
  }

  function show(path: string | null, mentions: UnlinkedMention[]) {
    const key = `${path}\n${mentions.map((m) => `${m.line}:${m.from}:${m.to}:${m.path}:${m.text}`).join("\n")}`;
    if (key === shownUnlinked) return;
    shownUnlinked = key;
    unlinked.body.replaceChildren();
    pagedRows(unlinked.body, mentions, (m) => card(m, path!), PAGE);
    if (!mentions.length) unlinked.body.append(h("div", { class: "search-empty-state" }, path ? "No unlinked mentions found." : "No file is open."));
    unlinked.count.textContent = mentions.length ? mentions.length.toLocaleString() : "";
  }

  /** One mention in the note at `source`: the line with the name highlighted (click to go there), and a button that links it. */
  function card(m: UnlinkedMention, source: string) {
    const button = h(
      "div",
      {
        class: "unlinked-mention-link",
        title: `Link to ${noteName(m.path)}`,
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          linkMention(m, source);
        },
      },
      icon("link", 14),
      h("span", null, noteName(m.path)),
    );
    return h(
      "div",
      {
        class: "search-result-file-match unlinked-mention",
        onclick: () => void ws.open(source, { line: m.line, ch: [m.from, m.to] }),
      },
      h(
        "div",
        { class: "unlinked-mention-text" },
        ...highlighted(m.text, [{ from: m.from, to: m.to }]),
      ),
      button,
    );
  }

  /**
   * Turn a mention into a link (as the link settings write them), if its note is still the open one and the
   * mention still one there: the rows stay while the next ones are worked out, and by then the same line may be code.
   */
  function linkMention(m: UnlinkedMention, source: string) {
    if (ws.active.path !== source) return schedule(0);
    const view = ws.view;
    const doc = view.state.doc;
    const note = doc.toString();
    const now: UnlinkedMention[] = [];
    const scan = scanUnlinked(note, [m], source, now);
    while (!scan.next().done);
    if (!now.some((n) => n.line === m.line && n.from === m.from && n.to === m.to && n.text === m.text)) return schedule(0);
    const line = doc.line(m.line);
    const text = m.text.slice(m.from, m.to);
    const insert = linkAt(note, line.from + m.from, ws.linkTo(m.path, ws.active.path, text));
    view.dispatch({ changes: { from: line.from + m.from, to: line.from + m.to, insert }, userEvent: "input.link" });
    schedule(0);
  }

  ws.on((change) => {
    if (!active) return;
    if (change === "show") {
      afterPaint(renderLinks);
      if (unlinkedOpen) afterPaint(() => schedule(0));
    } else if (change === "links" || change === "files") {
      void renderLinks();
      schedule(DELAY);
    } else if (change === "doc") schedule(DELAY);
  });

  return {
    el,
    setActive(next) {
      if (next === active) return;
      active = next;
      if (active) {
        afterPaint(renderLinks);
        schedule(0);
      } else clearTimeout(timer);
    },
  };
}
