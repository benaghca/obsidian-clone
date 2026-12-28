// The oracle owns the disk and the operation log. It never calls a Grove
// rewriter or merger to decide which edits, paths or bytes should survive.
import { test, vi } from "vitest";
import { api } from "./api";
import { editCanvas, rebaseCanvas, retargetFileCards } from "./canvas/document";
import type { CanvasNode } from "./canvas/model";
import { attachCanvas, checkBoard, discardCanvases, loadCanvas, trackCanvas, useCanvasCopies } from "./canvas/pending";
import { attachDrawing, checkDrawing, commitDrawing, discardDrawings, loadDrawing, trackDrawing, useDrawingCopies } from "./drawing/pending";
import { followBoardMove, writeRetargeted } from "./fileOps";
import { updateLinks } from "./links/update";
import type { Workspace } from "./workspace";

vi.mock("./api", () => ({ isTauri: false, api: { readNote: vi.fn(), noteVersion: vi.fn(), writeNote: vi.fn() } }));

const plain = (s: string) => s.replaceAll("\r\n", "\n");
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
function check(ok: boolean, why: string) { if (!ok) throw new Error(why); }

async function run(seed: number, canvas: boolean) {
  let state = seed;
  const pick = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  };
  const path = canvas ? "B.canvas" : "D.excalidraw";
  const [attach, track, load, watch, copies, discard] = canvas
    ? [attachCanvas, trackCanvas, loadCanvas, checkBoard, useCanvasCopies, discardCanvases] as const
    : [attachDrawing, trackDrawing, loadDrawing, checkDrawing, useDrawingCopies, discardDrawings] as const;
  const log: string[] = [], local: string[] = [], kept: string[] = [];
  const fields = (text: string) => {
    const data = JSON.parse(text);
    return canvas ? data.nodes : data.elements;
  };
  // The first text and file path are controlled by outside edits and
  // renames only. Each split appends unique tokens to its own text field.
  let link = "Start", file = "Start.md", outside = "", version = 1;
  let eol = seed % 2 ? "\r\n" : "\n";
  const style = (text: string) => plain(text).replaceAll("\n", eol);
  const nodes: CanvasNode[] = ["main", "a", "b", "c"].map((id, i) => ({
    id, type: "text", text: i ? id : "[[Start]]", x: 0, y: i * 40, width: 100, height: 30,
  }));
  let disk = style(canvas
    ? editCanvas("{}", [], undefined, [...nodes, { id: "f", type: "file", file, x: 0, y: 200, width: 100, height: 30 }])
    : JSON.stringify({ type: "excalidraw", elements: [{ ...nodes[0], originalText: "see [[Start]]" }, ...nodes.slice(1)], files: {}, extra: "A" }, null, 2).replace('"A"', '"\\u0041"'));
  // Removing just the permitted field changes must recover the exact
  // fixture, including whitespace, escapes and unknown keys.
  const untouched = (text: string) => plain(text)
    .replace(/<L\d+>/g, "").replace(/E\d+ /g, "")
    .replaceAll(/\[\[\w+\]\]/g, "[[Start]]").replace(/"file":"[^"]+"/, '"file":"Start.md"');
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
    } else {
      const token = `E${version} `;
      outside += token;
      if (!pick(3)) eol = eol === "\n" ? "\r\n" : "\n";
      put(disk.replace("[[", token + "[["));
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
  vi.mocked(api.noteVersion).mockImplementation(async () => {
    if (failVersion) throw new Error("version unavailable");
    return { text: plain(disk), version: { mtime_ms: version, dev: 1, ino: 1, size: disk.length } };
  });
  let unchecked = false, draining = false;
  vi.mocked(api.writeNote).mockImplementation(async (_path, text, expected, _vault, _approved, base) => {
    if (race) { race = false; external(!!pick(2)); }
    if (expected) {
      if (expected.mtime_ms !== version) throw new Error("note-changed-on-disk");
    } else {
      if (base === undefined) unchecked = true;
      else if (plain(base) !== plain(disk)) throw new Error("note-changed-since-read\n" + plain(disk));
    }
    put(text);
    if (pick(2)) watch(path); // echo before the write resolves
    if (!draining && !pick(5)) views[pick(views.length)].edit(!!pick(2)); // during a write
  });
  function split(index: number) {
    let model: string | null = null, typing = "";
    const replace = (text: string) => { model = text; };
    const handle = attach(path, {
      current: () => model,
      adopt(text) { finish(); replace(!canvas && handle.dirty ? handle.text() : text); },
    });
    function finish() {
      if (!typing || model === null) return;
      const before = fields(model)[index].text;
      const edited = canvas
        ? editCanvas(model, [{ ...nodes[index], text: before + typing }])
        : model.replace(`"text": "${before}"`, `"text": "${before}${typing}"`);
      typing = "";
      if (canvas) {
        model = handle.dirty ? rebaseCanvas(model, edited, handle.text()) : edited;
        handle.setText(model);
        handle.touch();
      } else model = commitDrawing(handle, model, edited);
    }
    const stop = track({
      path, replace, finishInput: finish, save: async () => { finish(); await handle.flush(); },
      move(change) { if (model !== null) model = change(model) ?? model; },
    });
    return {
      handle, stop, finish, model: () => model, typing: () => typing,
      read(fail: boolean) {
        if (model !== null) return;
        failRead = fail;
        load(handle, replace, () => {});
        failRead = false;
      },
      edit(live: boolean) {
        if (model === null) {
          const old = handle.text(), dirty = handle.dirty;
          handle.setText("{}");
          handle.touch();
          check(handle.text() === old && handle.dirty === dirty, "unread split could edit");
          return;
        }
        const token = `<L${local.length}>`;
        local.push(token);
        typing += token;
        if (canvas || !live) finish();
      },
    };
  }
  const views = Array.from({ length: 1 + pick(3) }, (_, i) => split(i + 1));
  const owner = views[0].handle;
  const deliver = async () => { for (const resolve of late.splice(0).reverse()) resolve(); await tick(); };
  async function rename(accept: boolean) {
    const from = link, to = "Name" + version;
    const ws = {
      onMove: () => () => {}, editors: { text: () => api.readNote(path) },
      vault: { onModified: () => () => {}, written() {}, notes: [{ path: to + ".md", name: to }] },
    } as unknown as Workspace;
    const before = [{ path: from + ".md", name: from }, { path, name: path }];
    followBoardMove(from + ".md", to + ".md");
    const cards = async () => {
      if (!canvas) return;
      const original = disk;
      await writeRetargeted(ws, path, s => retargetFileCards(s, from + ".md", to + ".md"));
      if (file === from + ".md") file = to + ".md";
      check(disk === original.replace(`"file":"${from}.md"`, `"file":"${to}.md"`), "file splice");
    };
    const cardsFirst = !!pick(2);
    if (cardsFirst) await cards();
    let missed = false;
    failVersion = !pick(12);
    race = !pick(6);
    const at = disk;
    await updateLinks(ws, from + ".md", to + ".md", before, [], { format: "shortest", wikilinks: true },
      async () => accept, paths => { missed = paths.includes(path); });
    failVersion = race = false;
    if (accept && !missed) link = to;
    if (!accept || missed) check(at === disk, "declined or failed rename wrote text");
    else check(disk === style(at.replace(/(E\d+ )*\[\[.*?\]\]/, outside + "[[" + link + "]]")
      .replace("see [[" + from + "]]", "see [[" + link + "]]")
      .replace(/"file":"[^"]+"/, `"file":"${file}"`)), "accepted rename missed or changed unrelated bytes");
    if (!cardsFirst) await cards();
  }
  function verify(final = false) {
    check(!unchecked, "unchecked write");
    check(disk === style(disk) && untouched(disk) === originalBytes, "changed untouched bytes");
    const saved = fields(disk);
    check(saved[0].text === outside + "[[" + link + "]]", "lost outside text or accepted link");
    if (canvas) check(saved.at(-1).file === file, "lost outside redirect");
    else check(saved[0].originalText === "see [[" + link + "]]", "lost originalText link");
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
        if (!owner.dirty) check(plain(model) === plain(base), "clean split diverged");
      }
    }
    const accounted = [disk, ...kept];
    if (!final) accounted.push(owner.dirty ? owner.text() : "", ...views.map(v => v.typing()));
    for (const token of local) check(accounted.some(text => text.includes(token)), "lost " + token);
  }
  try {
    for (const v of views) { v.read(!pick(4)); await tick(); }
    for (let i = 0; i < 24; i++) {
      const k = pick(views.length), view = views[k], op = pick(13);
      log.push(op + "@" + k);
      switch (op) {
        case 0: case 1: case 2: case 3: view.edit(op < 2); break;
        case 4: case 5: external(op === 4); if (pick(2)) watch(path); break;
        case 6: delay = true; watch(path); delay = false; break;
        case 7: await deliver(); watch(path); break;
        case 8: case 9: await rename(op === 8 || !pick(2)); break;
        case 10: view.read(!pick(3)); break;
        default: view.finish(); race = !pick(5); await owner.flush(); race = false;
      }
      await tick();
      verify();
    }
    draining = true;
    await deliver();
    for (const v of views) v.finish();
    await owner.flush();
    watch(path);
    await tick();
    check(!owner.dirty, "still dirty");
    verify(true);
  } catch (err) {
    throw new Error(`seed ${seed} ${path}: ${log.join(" ")} — ${err}`, { cause: err });
  } finally {
    views.forEach(v => v.stop());
    discard(() => true);
  }
}

test("surface save oracle: edits, split loads, disk races, renames and watcher order", async () => {
  vi.stubGlobal("window", { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} });
  try {
    for (let seed = 1; seed <= 320; seed++) {
      await run(seed, true);
      await run(seed, false);
    }
  } finally { vi.unstubAllGlobals(); }
});
