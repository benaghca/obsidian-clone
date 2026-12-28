// The oracle owns the disk and the operation log. It never calls a Grove
// rewriter or merger to decide which edits, paths or bytes should survive.
import { expect, test, vi } from "vitest";
import { api } from "./api";
import { editCanvas, rebaseCanvas, retargetFileCards } from "./canvas/document";
import type { CanvasNode } from "./canvas/model";
import { attachCanvas, checkBoard, discardCanvases, loadCanvas, trackCanvas, useCanvasCopies } from "./canvas/pending";
import { attachDrawing, checkDrawing, commitDrawing, discardDrawings, loadDrawing, trackDrawing, useDrawingCopies } from "./drawing/pending";
import { fileSettings, followBoardMove, renameFile, writeRetargeted } from "./fileOps";
import type { SurfaceChange } from "./links/surface";
import { type BoardCopy, updateLinks, watchBoardCopies } from "./links/update";
import type { Workspace } from "./workspace";

vi.mock("./api", () => ({ isTauri: false, api: { readNote: vi.fn(), noteVersion: vi.fn(), writeNote: vi.fn(), linkSources: vi.fn(), renamePath: vi.fn() } }));

const plain = (s: string) => s.replaceAll("\r\n", "\n");
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
function check(ok: boolean, why: string) { if (!ok) throw new Error(why); }

async function run(seed: number, canvas: boolean, regression?: "pending" | "close" | "save" | "version" | "copy" | "question" | "write" | "restore" | "live") {
  // Spread consecutive seeds across the high bits before the first draw.
  let state = Math.imul(seed, 0x9e3779b9);
  const pick = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  };
  const size = 1 + pick(3);
  const scenario = pick(6);
  const pendingOnly = scenario === 0;
  const closeWriter = scenario === 1 && size > 1;
  const path = canvas ? "B.canvas" : "D.excalidraw";
  const [attach, track, load, watch, copies, discard] = canvas
    ? [attachCanvas, trackCanvas, loadCanvas, checkBoard, useCanvasCopies, discardCanvases] as const
    : [attachDrawing, trackDrawing, loadDrawing, checkDrawing, useDrawingCopies, discardDrawings] as const;
  // A second matching file forces an accepted update even if discovery
  // skipped the board under test. Also exercise the lone-link case.
  const other = "Second.canvas";
  let second = seed === 25 || seed === 44 ? "{}" : '{"nodes":[{"type":"text","text":"[[Start]]"}]}';
  const timing = regression !== undefined && regression !== "pending" && regression !== "close";
  const added = new Set<string>();
  const removals = new Map<string, string[]>();
  const log: string[] = [], local: string[] = [], kept: string[] = [];
  const fields = (text: string) => {
    const data = JSON.parse(text);
    return canvas ? data.nodes : data.elements;
  };
  // The first text and file path are controlled by outside edits and
  // renames only. Each split appends unique tokens to its own text field.
  const initial = pendingOnly ? "plain" : "[[Start]]";
  const initialFile = pendingOnly || closeWriter ? "Other.md" : "Start.md";
  let link = "Start", file = initialFile, outside = "", version = 1;
  let drag = 0, renames = 0, redirected = 0;
  const main = () => pendingOnly ? initial : "[[" + link + "]]";
  let eol = seed % 2 ? "\r\n" : "\n";
  const style = (text: string) => plain(text).replaceAll("\n", eol);
  const nodes: CanvasNode[] = ["main", "a", "b", "c"].map((id, i) => ({
    id, type: "text", text: i ? id : initial, x: 0, y: i * 40, width: 100, height: 30,
  }));
  let disk = style(canvas
    ? editCanvas("{}", [], undefined, [...nodes, { id: "f", type: "file", file, x: 0, y: 200, width: 100, height: 30 }])
    : JSON.stringify({ type: "excalidraw", elements: [{ ...nodes[0], originalText: "see " + initial }, ...nodes.slice(1)], files: {}, extra: "A" }, null, 2).replace('"A"', '"\\u0041"'));
  // Removing just the permitted field changes must recover the exact
  // fixture, including whitespace, escapes and unknown keys.
  const untouched = (text: string) => plain(text)
    .replace(/<L\d+>(?:\[\[\w+\]\]|<removed>)?/g, "").replace(/E\d+ /g, "")
    .replaceAll(/\[\[\w+\]\]/g, "[[Start]]").replace(/"file":"[^"]+"/, `"file":"${initialFile}"`)
    .replace(/"x": ?\d+/, canvas ? '"x":0' : '"x": 0');
  const originalBytes = plain(disk);
  const history = new Set([plain(disk)]);
  function put(text: string) {
    JSON.parse(text);
    disk = style(text);
    history.add(plain(disk));
    version++;
  }
  function external(redirect: boolean) {
    if (redirect && canvas) {
      const next = pick(3) ? `Other${version}.md` : link + ".md";
      put(disk.replace(`"file":"${file}"`, `"file":"${next}"`));
      file = next;
      redirected = version;
    } else {
      const token = `E${version} `;
      outside += token;
      if (!pick(3)) eol = eol === "\n" ? "\r\n" : "\n";
      put(disk.replace(main(), token + main()));
    }
    log.push("external " + version);
  }
  copies((_path, text) => { JSON.parse(text); kept.push(text); return true; });
  let failRead = false, delay = false, race = false, failVersion = false;
  const late: (() => void)[] = [];
  vi.mocked(api.readNote).mockImplementation(async () => {
    if (failRead) throw new Error("read failed");
    const text = disk;
    if (delay) await new Promise<void>(resolve => late.push(resolve));
    return text;
  });
  vi.mocked(api.noteVersion).mockImplementation(async (_, file) => {
    if (file === other) return { text: second, version: { mtime_ms: 1, dev: 1, ino: 2, size: second.length } };
    if (failVersion) throw new Error("version unavailable");
    const result = { text: plain(disk), version: { mtime_ms: version, dev: 1, ino: 1, size: disk.length } };
    if (regression === "version" && views[0].handle.dirty) await views[0].handle.flush();
    return result;
  });
  let renaming: { from: string; to: string } | undefined;
  let invalidSplice = false;
  let unchecked = false, draining = false, overlap = false;
  let inFlight = 0, racedWriters = false;
  vi.mocked(api.writeNote).mockImplementation(async (_path, text, expected, _vault, _approved, base) => {
    if (_path === other) {
      check(!!expected && text === second.replace("[[Start]]", "[[Name1]]"), "bad secondary write");
      second = text;
      if (regression === "write" || regression === "restore") views[0].edit(false, "add");
      return;
    }
    if (overlap && expected) {
      if (++inFlight > 1) racedWriters = true;
      watch(path);
      await tick();
      inFlight--;
    }
    if (race) { race = false; external(!!pick(2)); }
    if (expected) {
      if (expected.mtime_ms !== version) throw new Error("note-changed-on-disk");
    } else {
      if (base === undefined) unchecked = true;
      else if (plain(base) !== plain(disk)) throw new Error("note-changed-since-read\n" + plain(disk));
    }
    if (expected && renaming) {
      const { from, to } = renaming;
      if (canvas && file === from + ".md" && text === plain(disk).replace(`"file":"${file}"`, `"file":"${to}.md"`)) file = to + ".md";
      else if (text !== plain(disk).replaceAll("[[" + from + "]]", "[[" + to + "]]")) invalidSplice = true;
    }
    put(text);
    if (pick(2)) watch(path); // echo before the write resolves
    if (!draining && !pick(5)) views[pick(views.length)]?.edit(!!pick(2)); // during a write
  });
  function split(index: number) {
    let model: string | null = null, typing = "";
    const replace = (text: string) => { model = text; };
    const handle = attach(path, {
      current: () => model,
      adopt(text) { finish(); replace(!canvas && handle.dirty ? handle.text() : text); },
    });
    function commit(edited: string) {
      if (model === null) return;
      if (canvas) {
        model = handle.dirty ? rebaseCanvas(model, edited, handle.text()) : edited;
        handle.setText(model);
        handle.touch();
      } else model = commitDrawing(handle, model, edited);
    }
    function finish(remove = false) {
      if (!typing || model === null) return;
      const before = fields(model)[index].text;
      if (remove) removals.set(typing, [...before.matchAll(/(<L\d+>)\[\[/g)].map(match => match[1]));
      const text = (remove ? before.replace(/\[\[\w+\]\]/g, "<removed>") : before) + typing;
      typing = "";
      commit(canvas ? editCanvas(model, [{ ...nodes[index], text }])
        : model.replace(`"text": "${before}"`, `"text": "${text}"`));
    }
    const stop = track({
      path, replace, finishInput: finish, save: async () => { finish(); await handle.flush(); },
      liveText: () => typing,
      move(change: SurfaceChange) {
        if (model !== null) model = change(model) ?? model;
        if (change.markdown) typing = change.markdown(typing);
      },
    });
    return {
      index, handle, stop, finish, model: () => model, typing: () => typing,
      read(fail: boolean) {
        if (model !== null) return;
        failRead = fail;
        load(handle, replace, () => {});
        failRead = false;
      },
      drag() {
        if (model === null) throw new Error("drag on unread split");
        drag++;
        commit(canvas ? editCanvas(model, [{ ...nodes[0], text: fields(model)[0].text, x: drag }])
          : model.replace('"x": 0', '"x": ' + drag));
      },
      edit(live: boolean, action?: "add" | "remove") {
        if (model === null) {
          const old = handle.text(), dirty = handle.dirty;
          handle.setText("{}");
          handle.touch();
          check(handle.text() === old && handle.dirty === dirty, "unread split could edit");
          return;
        }
        const token = `<L${local.length}>`;
        local.push(token);
        if (action === "add") added.add(token);
        typing += token + (action === "add" ? "[[" + link + "]]" : "");
        if (canvas || !live) finish(action === "remove");
      },
    };
  }
  const views = Array.from({ length: size }, (_, i) => split(i + 1));
  // Disposal starts a flush and detaches synchronously, before fileSave's
  // promise chain reads the snapshot. A tab switch may reopen it immediately.
  async function close(k: number, reopen: boolean) {
    const view = views[k];
    view.finish();
    view.stop();
    const saving = view.handle.flush();
    view.handle.detach();
    views.splice(k, 1);
    const restore = () => {
      const fresh = split(view.index);
      views.splice(k, 0, fresh);
      fresh.read(false);
    };
    if (reopen) restore();
    await saving;
    if (!reopen && !views.length) { await tick(); restore(); }
    await tick();
  }
  const deliver = async () => { for (const resolve of late.splice(0).reverse()) resolve(); await tick(); };
  async function rename(accept: boolean) {
    const from = link, to = "Name" + ++renames;
    const owner = views[0].handle;
    const old = "[[" + from + "]]", next = "[[" + to + "]]";
    const before = [{ path: from + ".md", name: from }, { path, name: path }];
    const after = { path: to + ".md", name: to };
    if (timing) before.push({ path: other, name: other });
    let moved = false;
    const ws = {
      onMove: () => () => {}, followMove: async () => { moved = true; },
      editors: {
        hold() {}, release() {}, move() {}, flush() {}, doc() {},
        text: async (file: string) => {
          if (file !== other) return api.readNote(path);
          // The first read captured the old disk. Hold up its batch until
          // the pending save lands and the shared snapshot disappears.
          if (regression === "save") await owner.flush();
          return second;
        },
      },
      vault: {
        onModified: () => () => {}, written() {}, notes: [after], files: before, isFolder: () => false,
        fileRefs: () => moved ? [after, ...before.slice(1)] : before,
      },
    } as unknown as Workspace;
    renaming = { from, to };
    if (regression !== "copy") { moved = true; followBoardMove(from + ".md", to + ".md"); }
    const at = regression === "save" || regression === "version" ? owner.text() : disk, start = kept.length;
    const eligible = !pendingOnly || [disk, ...(owner.dirty ? [owner.text()] : []), ...views.map(v => v.typing())].some(text => text.includes(old));
    const order = draining ? 0 : pick(3);
    let scanned = 0;
    const cards = async () => {
      if (!canvas) return;
      await writeRetargeted(ws, path, s => {
        if (plain(s) === plain(disk)) scanned = version;
        return retargetFileCards(s, from + ".md", to + ".md");
      });
    };
    const early: BoardCopy[] = [];
    if (order === 1) {
      const stop = watchBoardCopies(ws, (path, text) => early.push({ path, text }));
      try { await cards(); } finally { stop(); }
    }
    let missed = false, asked = false;
    let writing: Promise<void> | undefined;
    failVersion = !draining && order !== 2 && !pick(12);
    race = !draining && !pick(6);
    let discovered = 0;
    const ask = async (_links: number, files: number) => {
      asked = true;
      discovered = files;
      if (regression === "question") views[0].edit(false, "add");
      if (order === 2) {
        overlap = true;
        writing = cards();
        watch(path);
        if (pick(2)) await deliver();
      }
      return accept;
    };
    const failed = (paths: string[]) => { missed = paths.includes(path); };
    const format = { format: "shortest", wikilinks: true } as const;
    let count: number;
    if (regression === "copy") {
      vi.mocked(api.linkSources).mockImplementationOnce(async () => {
        watch(path);
        await tick();
        return [];
      });
      const original = fileSettings.renamed;
      let job: Promise<number> | undefined;
      try {
        fileSettings.renamed = (from, to, list, sources, copies) => {
          check(kept.length === start + 1 && !owner.dirty, "watcher did not preserve pending link before updater");
          job = updateLinks(ws, from, to, list, sources, format, ask, failed, undefined, copies);
        };
        await renameFile(ws, from + ".md", to);
        check(!!job, "rename did not start updater");
        count = await job!;
      } finally { fileSettings.renamed = original; }
    } else {
      count = await updateLinks(ws, from + ".md", to + ".md", before, [], format, ask, failed, undefined, early);
    }
    await writing;
    failVersion = race = overlap = false;
    if (!writing && order !== 1) await cards();
    await tick();
    renaming = undefined;
    check(!invalidSplice, "versioned write changed unrelated bytes");
    // The text write can race a new outside redirect *after* the card
    // writer finished. That redirect is an edit to preserve (seed 88).
    check(!canvas || redirected > scanned || file !== from + ".md", "missed file card");
    const versions = [disk, ...kept.slice(start), ...(owner.dirty ? [owner.text()] : []), ...views.map(v => v.typing())];
    const expected = eligible || versions.some(text => text.includes(old) || text.includes(next));
    check(!expected || asked, "eligible link skipped during discovery");
    if (accept && !missed) {
      check(versions.every(text => !text.includes(old)), "accepted rename missed surviving link, count " + count);
      check(count === 0 || versions.some(text => text.includes(next)), "counted absent link");
      if (expected) link = to;
    } else if (missed && versions.some(text => text.includes(next))) link = to; // a copy alone may have failed
    else check(!versions.some(text => text.includes(next)), "declined or failed rename wrote text");
    if (timing) {
      const another = second !== "{}" ? 1 : 0;
      check(!another || second.includes(next), "second matching board not updated");
      check(discovered === another + Number(eligible), "missed board in question");
      if (regression === "copy") check(missed && count === another, "unreported or counted conflict copy");
      else if (regression === "restore") {
        check(missed && count === another + 1 && owner.text().includes(old), "late edit silently missed or overwritten");
      } else check(!missed && count === another + 1, "missed local link");
    } else if (pendingOnly && draining) {
      check(asked && kept.length > start, "pending-only conflict not exercised");
      check(missed ? count === 0 : count === 1 && kept.at(-1)!.includes(next), "pending link not updated or reported");
    }
    check(disk === style(at.replace(/(E\d+ )*(?=plain|\[\[)/, outside)
      .replaceAll(old, "[[" + link + "]]").replace(/"file":"[^"]+"/, `"file":"${file}"`)), "rename changed unrelated bytes");
  }
  function verify(final = false) {
    const owner = views[0].handle;
    check(!unchecked, "unchecked write");
    for (const copy of kept) check(untouched(copy) === originalBytes, "copy changed unrelated bytes");
    check(disk === style(disk) && untouched(disk) === originalBytes, "changed untouched bytes");
    const saved = fields(disk);
    check(saved[0].text === outside + main(), "lost outside text or accepted link");
    check(saved[0].x === drag, "lost drag");
    if (canvas) check(saved.at(-1).file === file, "lost outside redirect");
    else check(saved[0].originalText === "see " + main(), "lost originalText link");
    const base = owner.base;
    if (base !== null) {
      check(history.has(plain(base)), "base never on disk");
      const models = views.map(v => v.model());
      if (owner.dirty) models.push(owner.text());
      for (const model of models) {
        if (model === null) continue;
        const shown = fields(model), based = fields(base);
        check(shown[0].text === based[0].text && shown[0].originalText === based[0].originalText, "view behind base");
        if (canvas) check(shown.at(-1).file === based.at(-1).file, "file behind base");
        check(shown[0].x === based[0].x, "drag behind base");
        for (const [edit, token] of base.matchAll(/(<L\d+>)(?:\[\[\w+\]\]|<removed>)?/g)) {
          check(model.includes(edit) || model.includes(token + "<removed>"), "base ahead of split " + edit);
        }
        if (!owner.dirty) check(plain(model) === plain(base), "clean split diverged");
      }
    }
    const accounted = [disk, ...kept];
    if (!final) accounted.push(owner.dirty ? owner.text() : "", ...views.map(v => v.typing()));
    for (const token of local) {
      check(accounted.some(text => text.includes(token)), "lost " + token);
      if (added.has(token)) for (const text of accounted) {
        if (text.includes(token)) check(text.includes(token + "[[") || text.includes(token + "<removed>"), "lost link " + token);
      }
    }
    for (const [edit, removed] of removals) for (const text of accounted) {
      if (text.includes(edit)) for (const token of removed) {
        check(text.includes(token + "<removed>"), "restored removed link " + token);
      }
    }
  }
  try {
    for (const v of views) { v.read(!pendingOnly && !closeWriter && !pick(4)); await tick(); }
    draining = true; // isolate the opening race from extra injected edits
    if (pendingOnly) {
      log.push(regression ?? "add pending link, outside edit, accept");
      if (regression !== "question" && regression !== "write") views[pick(size)].edit(regression === "live", "add");
      if (!timing || regression === "copy") external(false);
      await rename(true);
    } else if (closeWriter) {
      log.push("save A, edit and close B, rename, drag A");
      views[0].edit(false);
      await views[0].handle.flush();
      views[1].edit(false);
      await close(1, false);
      await rename(true);
      views[0].drag();
      await views[0].handle.flush();
      check(kept.length === 0 && local.every(t => disk.includes(t)), "detached snapshot missing after drag");
    }
    verify();
    if (regression) {
      check(regression === "close" ? closeWriter : pendingOnly, "wrong regression seed");
      return { size, racedWriters };
    }
    draining = false;
    for (let i = 0; i < 24; i++) {
      const k = pick(views.length), view = views[k], op = pick(17);
      log.push(op + "@" + k);
      switch (op) {
        case 0: case 1: case 2: case 3: view.edit(op < 2); break;
        case 4: case 5: external(op === 4); if (pick(2)) watch(path); break;
        case 6: delay = true; watch(path); delay = false; break;
        case 7: await deliver(); watch(path); break;
        case 8: case 9: await rename(op === 8 || !pick(2)); break;
        case 10: view.read(!pick(3)); break;
        case 11: case 12: view.edit(false, op === 11 ? "add" : "remove"); break;
        case 13: case 14: view.edit(false); await close(k, op === 14); break;
        default: view.finish(); race = !pick(5); await view.handle.flush(); race = false;
      }
      await tick();
      verify();
    }
    draining = true;
    await deliver();
    for (const v of views) v.finish();
    const owner = views[0].handle;
    await owner.flush();
    watch(path);
    await tick();
    check(!owner.dirty, "still dirty");
    verify(true);
    return { size, racedWriters };
  } catch (err) {
    throw new Error(`seed ${seed} ${path}: ${log.join(" ")} — ${err}`, { cause: err });
  } finally {
    views.forEach(v => v.stop());
    discard(() => true);
  }
}

test.each([
  ["close", 11, true], ["close", 11, false],
  ["pending", 6, true], ["pending", 6, false],
  ["save", 17, true], ["save", 17, false], ["save", 25, true],
  ["version", 14, true], ["version", 14, false],
  ["copy", 36, true], ["copy", 36, false], ["copy", 44, false],
  ["question", 55, true], ["question", 55, false], ["write", 33, true], ["restore", 33, true], ["live", 63, false],
] as const)("%s before rename, seed %i (canvas %s)", async (scenario, seed, canvas) => {
  vi.stubGlobal("window", { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} });
  try { await run(seed, canvas, scenario); }
  finally { vi.unstubAllGlobals(); }
});

test.each([true, false])("surface save oracle (canvas %s)", async canvas => {
  vi.stubGlobal("window", { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} });
  const sizes = [0, 0, 0];
  const failures = new Map<string, string>();
  let races = 0;
  try {
    for (let seed = 1; seed <= 320; seed++) {
      try {
        const { size, racedWriters } = await run(seed, canvas);
        sizes[size - 1]++;
        if (racedWriters) races++;
      } catch (err) {
        // Keep the first reproducer for each invariant so an early failure
        // doesn't hide an independent race later in the seed range.
        const reason = String((err as Error).cause);
        if (!failures.has(reason)) failures.set(reason, String(err));
      }
    }
    if (failures.size) throw new Error([...failures.values()].join("\n"));
    expect(sizes).toEqual([107, 106, 107]);
    if (canvas) expect(races).toBeGreaterThan(0);
  } finally { vi.unstubAllGlobals(); }
});
