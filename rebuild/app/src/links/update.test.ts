import { Text } from "@codemirror/state";
import { beforeEach, expect, test, vi } from "vitest";
import { readFrontmatter } from "../editor/frontmatter";
import { attachCanvas, discardCanvases, snapshotCanvases } from "../canvas/pending";
import { updateNoteText, writeRetargeted } from "../fileOps";
import { Workspace } from "../workspace";
import { pathCmp } from "../listPatch";
import { resolveLink, rewriteLinks } from "./internal";
import { moveReach, updateLinks, wrongRewrite } from "./update";

vi.mock("../fileOps", () => ({ updateNoteText: vi.fn().mockResolvedValue(undefined), isMoving: () => false, movesSettled: async () => {}, writeRetargeted: vi.fn(async () => "done") }));
/** A workspace with only what a test sets, plus no moves, no saves and no loaded notes. */
const fake = (w: { vault: object; editors: object }) =>
  ({ onMove: () => () => {}, ...w, vault: { onModified: () => () => {}, ...w.vault }, editors: { doc: () => undefined, ...w.editors } }) as unknown as Workspace;
const style = { format: "shortest", wikilinks: true } as const;
beforeEach(() => vi.clearAllMocks());

test("rewrites from a pre-rename source list", async () => {
  const before = [{ path: "Old.md", name: "Old" }, { path: "Source.md", name: "Source" }];
  const ws = fake({
    vault: { notes: [{ path: "New.md", name: "New" }, before[1]], links: { outgoing: {} } },
    editors: { text: vi.fn().mockResolvedValue("[[Old]] and [label](Old.md#Heading)") },
  });
  const ask = vi.fn().mockResolvedValue(true);
  expect(await updateLinks(ws, "Old.md", "New.md", before, ["Source.md"], style, ask)).toBe(2);
  expect(ask).toHaveBeenCalledWith(2, 1);
  // The text the rewrite was computed from goes with it, so a note changed since is merged, not overwritten.
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Source.md", "[[New]] and [label](New.md#Heading)", "[[Old]] and [label](Old.md#Heading)", "tracked.links");
});

test("maps sources inside a moved folder forward exactly once and uses live editor text", async () => {
  const before = [{ path: "Old/Target.md", name: "Target" }, { path: "Old/Source.md", name: "Source" }];
  const ws = fake({
    vault: { notes: before.map(n => ({ ...n, path: n.path.replace("Old/", "New/") })), links: { outgoing: {} } },
    editors: { text: vi.fn().mockResolvedValue("unsaved [[Old/Target]]") },
  });
  expect(await updateLinks(ws, "Old", "New", before, ["Old/Source.md"], style, null)).toBe(1);
  expect(ws.editors.text).toHaveBeenCalledWith("New/Source.md");
  expect(updateNoteText).toHaveBeenCalledWith(ws, "New/Source.md", "unsaved [[Target]]", expect.any(String), "tracked.links");
});

test("declining the rename-link confirmation leaves source text untouched", async () => {
  const before = [{ path: "Old.md", name: "Old" }, { path: "Source.md", name: "Source" }];
  const ws = fake({ vault: { notes: [{ path: "New.md", name: "New" }, before[1]] }, editors: { text: async () => "[[Old]]" } });
  expect(await updateLinks(ws, "Old.md", "New.md", before, ["Source.md"], style, async () => false)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
});

test("a 50-note folder move rewrites every linking note", async () => {
  const moved = Array.from({ length: 50 }, (_, i) => ({ path: `Old/Note${i}.md`, name: `Note${i}` }));
  const linkers = Array.from({ length: 50 }, (_, i) => ({ path: `Link${i}.md`, name: `Link${i}` }));
  const before = [...moved, ...linkers];
  const after = before.map((n) => n.path.startsWith("Old/") ? { ...n, path: `New/${n.path.slice(4)}` } : n);
  const ws = fake({
    vault: { notes: after },
    editors: {
      text: vi.fn(async (path: string) => {
        const i = /^Link(\d+)\.md$/.exec(path)?.[1];
        return i === undefined ? "" : `[[Old/Note${i}]]`;
      }),
    },
  });
  expect(await updateLinks(ws, "Old", "New", before, linkers.map((n) => n.path), style, null)).toBe(50);
  expect(updateNoteText).toHaveBeenCalledTimes(50);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Link0.md", "[[Note0]]", expect.any(String), "tracked.links");
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Link49.md", "[[Note49]]", expect.any(String), "tracked.links");
});

test("renaming a drawing rewrites its embeds, keeps their size, and leaves a same-named note's links", async () => {
  const before = [
    { path: "Sketch.md", name: "Sketch" },
    { path: "Source.md", name: "Source" },
    { path: "Sketch.excalidraw", name: "Sketch.excalidraw" },
  ];
  const ws = fake({
    vault: { notes: before.slice(0, 2) },
    editors: { text: vi.fn().mockResolvedValue("![[Sketch.excalidraw]]\n![[Sketch.excalidraw|400]] [[Sketch]] ![[Sketch]]\n![drawn](Sketch.excalidraw)") },
  });
  expect(await updateLinks(ws, "Sketch.excalidraw", "Plan 2.excalidraw", before, ["Source.md"], style, null)).toBe(3);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Source.md", "![[Plan 2.excalidraw]]\n![[Plan 2.excalidraw|400]] [[Sketch]] ![[Sketch]]\n![drawn](Plan%202.excalidraw)", expect.any(String), "tracked.links");
});

test("a drawing moved into a folder with a same-named drawing is linked by its path", async () => {
  const before = [
    { path: "Source.md", name: "Source" },
    { path: "Sketch.excalidraw", name: "Sketch.excalidraw" },
    { path: "Other/Sketch.excalidraw", name: "Sketch.excalidraw" },
  ];
  const ws = fake({
    vault: { notes: before.slice(0, 1) },
    editors: { text: vi.fn().mockResolvedValue("![[Sketch.excalidraw]] and ![[Other/Sketch.excalidraw|200]]") },
  });
  // Shortest: the bare name now matches two drawings, so the moved one is written as its path.
  expect(await updateLinks(ws, "Sketch.excalidraw", "Archive/Sketch.excalidraw", before, ["Source.md"], style, null)).toBe(1);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Source.md", "![[Archive/Sketch.excalidraw]] and ![[Other/Sketch.excalidraw|200]]", expect.any(String), "tracked.links");
});

test("a folder move rewrites links to its notes and embeds of its drawings together", async () => {
  const before = [
    { path: "Old/Note.md", name: "Note" },
    { path: "Old/Map.excalidraw", name: "Map.excalidraw" },
    { path: "Index.md", name: "Index" },
  ];
  const ws = fake({
    vault: { notes: [{ path: "New/Note.md", name: "Note" }, before[2]] },
    editors: { text: vi.fn().mockResolvedValue("[[Old/Note]] ![[Old/Map.excalidraw]]") },
  });
  const ask = vi.fn().mockResolvedValue(true);
  expect(await updateLinks(ws, "Old", "New", before, ["Index.md"], { format: "absolute", wikilinks: true }, ask)).toBe(2);
  expect(ask).toHaveBeenCalledWith(2, 1);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Index.md", "[[New/Note]] ![[New/Map.excalidraw]]", expect.any(String), "tracked.links");
});

test("renaming a note leaves embeds of a drawing with the same stem alone", async () => {
  const before = [{ path: "Sketch.md", name: "Sketch" }, { path: "Source.md", name: "Source" }, { path: "Sketch.excalidraw", name: "Sketch.excalidraw" }];
  const ws = fake({
    vault: { notes: [{ path: "Renamed.md", name: "Renamed" }, before[1]] },
    editors: { text: vi.fn().mockResolvedValue("[[Sketch]] ![[Sketch.excalidraw|300]]") },
  });
  expect(await updateLinks(ws, "Sketch.md", "Renamed.md", before, ["Source.md"], style, null)).toBe(1);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Source.md", "[[Renamed]] ![[Sketch.excalidraw|300]]", expect.any(String), "tracked.links");
});

// A small vault for the one-pass folder move: names that clash across folders,
// headings and aliases, relative and partial paths, Markdown links with
// spaces and escaped parentheses, embeds of images and drawings, code spans,
// fences and CRLF. 64 notes move with "Moved".
function moveVault() {
  const files: { path: string; name: string }[] = [];
  const add = (path: string) => files.push({ path, name: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "") });
  for (let i = 0; i < 64; i++) add(`Moved/${["", "Sub/", "Sub/Deep/", "Other (x)/"][i % 4]}Note ${i}.md`);
  for (const p of ["Moved/Plan.md", "Plan.md", "Elsewhere/Plan.md", "Moved/Sub/Deep/Plan.md", "Index.md", "Elsewhere/Hub.md", "Elsewhere/Deeper/Leaf.md"]) add(p);
  for (const p of ["Moved/photo.png", "photo.png", "Moved/Sub/Map.excalidraw", "Moved/Sub/README", "Elsewhere/doc.pdf"]) add(p);
  const pick = (i: number) => files[i % 64];
  const linkLines = (i: number) => {
    const a = pick(i), b = pick(i * 7 + 3), c = pick(i * 13 + 5);
    const stem = (p: string) => p.replace(/\.md$/, "");
    return [
      `See [[${a.name}]] and [[${stem(b.path)}#Part|shown]] and ![[${c.name}]].`,
      `[x](${encodeURI(b.path)}) [y](${b.path.replace(/ /g, "%20").replace(/[()]/g, "\\$&")}#Top) [z](<not a link>)`,
      `Partial [[Sub/${pick(i * 4 + 1).name}]], [[Deep/${pick(i * 4 + 2).name}]] and [[Plan]] [[Moved/Plan]] [[Sub/Deep/Plan|p]].`,
      `Files: ![[photo.png|300]] ![[Moved/photo.png]] ![m](Moved/Sub/Map.excalidraw) ![[Map.excalidraw]] [[Moved/Sub/README]] [[doc.pdf]]`,
      `Code \`[[${a.name}]]\` and \`\`[[Plan]]\`\` stay; [[Missing ${i}]] stays; [web](https://x.test/${a.name}) stays.`,
      "```md", `[[${a.name}]]`, "```",
      `Relative [[../${a.name}]] and [r](../Sub/${encodeURI(pick(i * 4 + 1).path.split("/").pop()!)}) and [[./${pick(i).name}]]`,
    ];
  };
  const texts = new Map<string, string>();
  files.forEach((f, i) => {
    if (!f.path.endsWith(".md")) return;
    const text = [`# ${f.name}`, ...linkLines(i), ...linkLines(i + 11)].join("\n");
    texts.set(f.path, i % 9 === 4 ? text.replace(/\n/g, "\r\n") : text);
  });
  return { files, texts };
}

/** Today's loop before the one-pass rewrite: every moved pair rewrites the text again. */
function perPairMove(text: string, src: string, now: string, from: string, to: string, before: { path: string; name: string }[], notesAfter: { path: string; name: string }[], linkStyle: { format: "shortest" | "relative" | "absolute"; wikilinks: boolean }) {
  const swap = (p: string) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
  const notesBefore = before.filter((n) => n.path.endsWith(".md"));
  const filesAfter = before.map((n) => (swap(n.path) === n.path ? n : { name: swap(n.path).split("/").pop()!.replace(/\.md$/, ""), path: swap(n.path) }));
  let count = 0;
  for (const n of before) {
    if (swap(n.path) === n.path) continue;
    const note = n.path.endsWith(".md");
    const r = note ? rewriteLinks(text, src, n.path, swap(n.path), notesBefore, notesAfter, linkStyle, now) : rewriteLinks(text, src, n.path, swap(n.path), before, filesAfter, linkStyle, now);
    text = r.text;
    count += r.count;
  }
  return { text, count };
}

/** A move on `moveVault` through `updateLinks`: the links changed and each written note. */
async function moveOnce(from: string, to: string, linkStyle: { format: "shortest" | "relative" | "absolute"; wikilinks: boolean }) {
  const { files, texts } = moveVault();
  const swap = (p: string) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
  const after = files.filter((f) => f.path.endsWith(".md")).map((f) => ({ path: swap(f.path), name: swap(f.path).split("/").pop()!.replace(/\.md$/, "") }));
  const old = new Map([...texts.keys()].map((s) => [swap(s), s]));
  vi.mocked(updateNoteText).mockClear();
  const ws = fake({ vault: { notes: after }, editors: { text: async (p: string) => texts.get(old.get(p)!)! } });
  const failed = vi.fn();
  const links = await updateLinks(ws, from, to, files, [...texts.keys()], linkStyle, null, failed);
  const written = new Map(vi.mocked(updateNoteText).mock.calls.map(([, path, text]) => [path, text]));
  const skipped: string[] = failed.mock.calls.flatMap(([paths]) => paths);
  return { files, texts, swap, after, links, written, skipped };
}

test("a 64-note folder move in one pass writes exactly what one pass per moved file wrote", async () => {
  const linkStyle = { format: "shortest", wikilinks: true } as const;
  const { files, texts, swap, after, links, written } = await moveOnce("Moved", "Renamed", linkStyle);
  let expected = 0;
  for (const [src, text] of texts) {
    const r = perPairMove(text, src, swap(src), "Moved", "Renamed", files, after, linkStyle);
    expected += r.count;
    expect(written.get(swap(src)), src).toBe(r.count ? r.text : undefined);
  }
  expect(links).toBe(expected);
  expect(links).toBeGreaterThan(500);
});

// Hashes of what the per-pair code wrote (rebuild/integration 9f78826) for
// each move and link format. The Wikilinks setting does not change a
// rewrite (a link keeps its own syntax), so both settings must match.
// The six moves of "Moved" were 1972 links until S1208 TC: 36 links to "Moved/Other%20(x)/…", with
// their parentheses as they are, were left on the old folder. Nothing else in those texts changed.
const BEFORE_P1 = `
Moved|Renamed|shortest|2008|e293c69d33fa7b911accbad0335b716c9be23621f4906fc4ab062d1bc50e360b
Moved|Renamed|relative|2008|5105cedcb750edfc0b5c630868ce2d351bd164fe23b40d23094a01d7ab5da5d9
Moved|Renamed|absolute|2008|7720f4e23a617e040d3b8ce480083c18a87eaf26b7f4b609c23bd3706d7660fa
Moved|Elsewhere/Moved|shortest|2008|faaf7c1eaca99204019f352d775c2cf78002c838620d7c20095c69311210be46
Moved|Elsewhere/Moved|relative|2008|71f063b9d4942ebde0606413cde78a2e9f3c7038ee11195cfc235136298e8455
Moved|Elsewhere/Moved|absolute|2008|3ac87a90706cf0c2d254ba3d2b759e78364070bc14b8a91355dbc115bf23fd8e
Moved/Sub|Sub|shortest|1321|fbd220b5439f9f50fd45504e36ce7d5b82be2aa2df8391b5121006f2af56fa1e
Moved/Sub|Sub|relative|1321|34379a65456fa6560e5d6bf654565467138087574e23278bfd56a9078255ed00
Moved/Sub|Sub|absolute|1321|80ecda9b9cc4e70da42e1c8bdf7adfcada75097b050c192d1f77850c0396b686
Moved/Plan.md|Elsewhere/Deeper/Plan.md|shortest|142|fa661ef68c5028b9df4a92673f2d132ca4bdf1ca762d5f4d9cbd592a663644cc
Moved/Plan.md|Elsewhere/Deeper/Plan.md|relative|142|112a6ea85689143bcd9ab96b81308efc6afe0a53fabc9ea67f3b62334eb2a1fc
Moved/Plan.md|Elsewhere/Deeper/Plan.md|absolute|142|fa661ef68c5028b9df4a92673f2d132ca4bdf1ca762d5f4d9cbd592a663644cc
Moved/photo.png|Elsewhere/photo 2.png|shortest|142|3aa5b869d4de61334cd78212470cea913b727021047c24fa5f219a61ce9eed89
Moved/photo.png|Elsewhere/photo 2.png|relative|142|bd65f4cb5116961712309e1a63f49c1ac5a59ad3625816c72f0198b3a35cf96c
Moved/photo.png|Elsewhere/photo 2.png|absolute|142|d2fe418201d293e199a630fdcef1e04325b2879bae43140f79f44e8351ff98b1`.trim().split("\n").map((line) => line.split("|"));

test("folder, subfolder, note and image moves write what the per-pair code wrote, in every link format", async () => {
  for (const [from, to, format, count, hash] of BEFORE_P1) for (const wikilinks of [true, false]) {
    const linkStyle = { format: format as "shortest", wikilinks };
    const { files, texts, swap, after, links, written, skipped } = await moveOnce(from, to, linkStyle);
    const what = `${from} → ${to}, ${format}, wikilinks ${wikilinks}`;
    // The per-pair code still writes what it wrote then.
    const ref = new Map<string, { text: string; count: number; src: string }>();
    for (const [src, text] of texts) {
      const r = perPairMove(text, src, swap(src), from, to, files, after, linkStyle);
      if (r.count) ref.set(swap(src), { ...r, src });
    }
    const calls = [...ref].map(([path, r]) => `${path}\0${r.text}`).sort();
    const total = [...ref.values()].reduce((n, r) => n + r.count, 0);
    expect(total, what).toBe(Number(count));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${total}\0${calls.join("\0")}`));
    expect([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""), what).toBe(hash);
    // The update writes the same, except a note where that would write a link to a moved file that the
    // lookup reads as another file: it is left as it is and reported (S1208 SV r5). With relative links a
    // note in the moved folder gets ![[photo.png]] for its own picture, which opens the vault's "photo.png".
    // It also keeps every link on its file (S1208 TI): `[[../Note 12]]` in a moved note, which the per-pair code did
    // not write, and a link it did write that opens another file. Only such links differ.
    const targets = /(?<=\[\[)[^\]|#\n]*|(?<=\]\()(?:\\.|\([^()\s]*\)|[^\\()\s])+/g;
    // In the order the vault lists them then, which settles a link two files answer (review r1).
    const at = files.map((f) => ({ name: swap(f.path).split("/").pop()!.replace(/\.md$/, ""), path: swap(f.path) })).sort((a, b) => pathCmp(a.path, b.path));
    const [notesBefore, notesNow] = [files, at].map((list) => list.filter((n) => n.path.endsWith(".md")));
    const srcOf = new Map([...texts.keys()].map((src) => [swap(src), src]));
    const repaired = new Map<string, number>();
    for (const [path, text] of written) {
      const src = srcOf.get(path)!, old = ref.get(path)?.text ?? texts.get(src)!;
      expect(text.replace(targets, "@"), `${what}: ${path}`).toBe(old.replace(targets, "@"));
      const [first, was, now] = [texts.get(src)!, old, text].map((t) => t.match(targets)!);
      now.forEach((target, i) => {
        if (target === was[i]) return;
        const old = resolveLink(first[i], src, notesBefore) ?? resolveLink(first[i], src, files), file = old && swap(old);
        if (was[i] === first[i]) repaired.set(path, (repaired.get(path) ?? 0) + 1); // not counted by the per-pair code
        const opens = (t: string) => resolveLink(t, path, notesNow) ?? resolveLink(t, path, at);
        expect(file, `${what}: ${path}: ${first[i]}`).toBeTruthy();
        expect(opens(was[i]), `${what}: ${path}: ${was[i]}`).not.toBe(file);
        expect(opens(target), `${what}: ${path}: ${target}`).toBe(file);
      });
    }
    expect([...skipped].sort(), what).toEqual([...ref.keys()].filter((path) => !written.has(path)).sort());
    for (const path of skipped) {
      const { text, src } = ref.get(path)!;
      const was = [...texts.get(src)!.matchAll(/\[\[([^\]|#\n]*)/g)].map((m) => resolveLink(m[1], src, files));
      const now = [...text.matchAll(/\[\[([^\]|#\n]*)/g)].map((m) => resolveLink(m[1], path, at));
      expect(was.some((hit, i) => hit && !hit.endsWith(".md") && swap(hit) !== hit && now[i] !== swap(hit)), `${what}: ${path}`).toBe(true);
    }
    expect(links, what).toBe([...written.keys()].reduce((n, path) => n + (ref.get(path)?.count ?? 0) + (repaired.get(path) ?? 0), 0));
  }
  // 30 moves, each run through the updater and the per-pair reference: about 4.3 s alone, so the 5 s
  // default ran out once under the full suite's load (S1208 SV r6).
}, 30_000);

test("a long move lets other tasks run while it rewrites and writes", async () => {
  // Every read settles at once (a loaded note, or the browser mock), and each note takes 5 ms.
  let clock = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => (clock += 5));
  let ticks = 0;
  const tick = () => { ticks++; if (ticks < 1000) setTimeout(tick, 0); };
  setTimeout(tick, 0);
  try {
    const { written } = await moveOnce("Moved", "Renamed", { format: "shortest", wikilinks: true });
    expect(written.size).toBeGreaterThan(60);
    expect(ticks).toBeGreaterThan(20);
  } finally {
    now.mockRestore();
    ticks = 1000;
  }
});

test("an embed that a note and an image both answer keeps showing the image", async () => {
  const image = { path: "Move/Img/photo.png", name: "photo.png" };
  const note = { path: "Move/Note/photo.png.md", name: "photo.png" };
  const source = { path: "Move/Img/Source.md", name: "Source" };
  // An embed shows any file, here the image beside the note, whichever is first in the file list. The per-pair code
  // (9f78826) let the note's pair take it when that came first: absolute links then showed the note (review r2).
  for (const [files, format, expected, count] of [
    [[source, image, note], "absolute", "![[New/Img/photo.png|300]]", 1],
    [[source, note, image], "absolute", "![[New/Img/photo.png|300]]", 1],
    [[source, image, note], "shortest", "![[New/Img/photo.png|300]]", 1],
    [[source, note, image], "shortest", "![[New/Img/photo.png|300]]", 1],
  ] as const) {
    vi.mocked(updateNoteText).mockClear();
    const after = [source, note].map((n) => ({ ...n, path: n.path.replace("Move/", "New/") }));
    const ws = fake({ vault: { notes: after }, editors: { text: async () => "![[photo.png|300]]" } });
    expect(await updateLinks(ws, "Move", "New", [...files], [source.path], { format, wikilinks: true }, null), `${format} ${files[1].path}`).toBe(count);
    expect(updateNoteText, `${format} ${files[1].path}`).toHaveBeenCalledWith(ws, "New/Img/Source.md", expected, expect.any(String), "tracked.links");
  }
});

test("a plain link that a note and an image both answer keeps opening the note, as a click does (S1208 TI review r2)", async () => {
  const refs = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, "") }));
  const click = (files: ReturnType<typeof refs>, target: string, from: string) =>
    Workspace.prototype.resolve.call({ vault: { notes: files.filter((n) => n.path.endsWith(".md")), fileRefs: () => files } } as never, target, from);
  const targets = /(?<=\[\[)[^\]|#]*|(?<=\]\()[^)#]*/g;
  const text = "[[photo.png]] [[photo.png#Top|p]] [p](photo.png) [p](photo.png#Top)";
  for (const [from, to, src, now, paths] of [
    ["Move", "New", "Move/Img/Source.md", "New/Img/Source.md", ["Move/Img/Source.md", "Move/Img/photo.png", "Move/Note/photo.png.md"]],
    // Only the image moves, or only the note.
    ["Img", "New", "Home.md", "Home.md", ["Home.md", "Img/photo.png", "Note/photo.png.md"]],
    ["Note", "New", "Home.md", "Home.md", ["Home.md", "Img/photo.png", "Note/photo.png.md"]],
  ] as const) for (const format of ["absolute", "shortest", "relative"] as const) {
    vi.mocked(updateNoteText).mockClear();
    const swap = (path: string) => path.replace(new RegExp(`^${from}/`), `${to}/`);
    const before = refs(...paths), after = refs(...paths.map(swap)).sort((a, b) => pathCmp(a.path, b.path));
    const ws = fake({ vault: { notes: after.filter((n) => n.path.endsWith(".md")), fileRefs: () => after }, editors: { text: async () => text } });
    const failed = vi.fn(), what = `${from}, ${format}`;
    await updateLinks(ws, from, to, before, [src], { format, wikilinks: true }, null, failed);
    expect(failed, what).not.toHaveBeenCalled();
    const written = vi.mocked(updateNoteText).mock.calls[0]?.[2] ?? text;
    const [was, is] = [text, written].map((t) => t.match(targets)!);
    expect(was, what).toHaveLength(4);
    was.forEach((target, i) => {
      const note = click(before, target, src);
      expect(note, what).toMatch(/Note\/photo\.png\.md$/);
      expect(click(after, is[i], now), `${what}: ${is[i]}`).toBe(swap(note!));
    });
    if (from === "Img") expect(written, what).toBe(text);
  }
});

test("an accepted update names the notes it could not change", async () => {
  // S1208 RA review r10: a note whose write the backend refused, or that could not be read,
  // counted as zero and was only logged. The caller now gets those notes, to tell the user.
  const before = [{ path: "Old.md", name: "Old" }, { path: "A.md", name: "A" }, { path: "B.md", name: "B" }, { path: "C.md", name: "C" }];
  const ws = fake({
    vault: { notes: [{ path: "New.md", name: "New" }, ...before.slice(1)] },
    editors: {
      text: vi.fn(async (path: string) => {
        if (path === "C.md") throw new Error("unreadable");
        return "[[Old]]";
      }),
    },
  });
  vi.mocked(updateNoteText).mockImplementation(async (_ws, path) => {
    if (path === "B.md") throw new Error("refused by the backend");
  });
  const failed = vi.fn();
  const report = failed as (paths: string[]) => void;
  const run = updateLinks as (...args: unknown[]) => Promise<number>;
  expect(await run(ws, "Old.md", "New.md", before, ["A.md", "B.md", "C.md"], style, async () => true, report)).toBe(1);
  expect(failed).toHaveBeenCalledOnce();
  expect([...failed.mock.calls[0][0]].sort()).toEqual(["B.md", "C.md"]);
  vi.mocked(updateNoteText).mockResolvedValue(undefined);
});

test("the failure notice names the notes and says their links may still be old", async () => {
  // S1208 RA review r10: main.ts shows it as a notice.
  const update = await import("./update");
  const lines = (update as { linkFailureLines?: (from: string, to: string, failed: string[]) => string[] }).linkFailureLines;
  expect(lines?.("Old.md", "New.md", ["B.md", "C.md"])).toEqual([
    "Grove could not update the links to “New” in 2 notes: B.md, C.md.",
    "Their links may still point at “Old”.",
  ]);
  expect(lines?.("Old.md", "New.md", ["B.canvas"])?.join(" ")).toMatch(/conflicted copies.*B\.canvas.*Old/);
  expect(lines?.("Old.md", "New.md", ["1.md", "2.md", "3.md", "4.md", "5.md", "6.md", "7.md"])?.[0]).toBe(
    "Grove could not update the links to “New” in 7 notes: 1.md, 2.md, 3.md, 4.md, 5.md and 2 more.",
  );
  const { default: main } = await import("../main.ts?raw");
  expect(main).toMatch(/updateLinks\(ws, from, to, before, sources, ws\.linkStyle\(\), ask, failed, cancelled, copies\)/);
  expect(main).toMatch(/const failed = \(paths: string\[\]\) => notice\(linkFailureLines\(from, to, paths\)/);
});

// S1208 SV review r5. "Site%20A/pic.png" is renamed to "plan.png" beside "Site A/plan.png": a wikilink would be
// written ![[Site%20A/plan.png|200]], which the lookup reads as "Site A/plan.png"; a Markdown link is written
// encoded, "Site%2520A/plan.png", and opens the right file. The check before the move saw one text; the update
// may read another. Each rewrite it would write is checked again, and an unsafe note is left and reported.
const pair = [{ path: "Site%20A/pic.png", name: "pic.png" }, { path: "Site A/plan.png", name: "plan.png" }, { path: "Gallery.md", name: "Gallery" }];
const gallery = (text: () => Promise<string>, vault: object = {}, more: object = {}) =>
  fake({ vault: { notes: [pair[2]], ...vault }, editors: { text: vi.fn(text) }, ...more });
const renamePic = (ws: Workspace, ask: (links: number, notes: number) => Promise<boolean>, failed = vi.fn()) =>
  updateLinks(ws, "Site%20A/pic.png", "Site%20A/plan.png", pair, ["Gallery.md"], style, ask, failed);

test("a Markdown link alone is rewritten encoded and still opens the file (S1208 SV r5 control)", async () => {
  const failed = vi.fn();
  expect(await renamePic(gallery(async () => "![shot](pic.png)"), async () => true, failed)).toBe(1);
  expect(updateNoteText).toHaveBeenCalledWith(expect.anything(), "Gallery.md", "![shot](Site%2520A/plan.png)", "![shot](pic.png)", "tracked.links");
  expect(failed).not.toHaveBeenCalled();
});

test("a note changed to a wikilink while Update is asked is left and reported, not redirected (S1208 SV r5)", async () => {
  let text = "![shot](pic.png)";
  let modified!: (path: string) => void;
  const ws = gallery(async () => text, { onModified: (fn: (path: string) => void) => { modified = fn; return () => {}; } });
  const failed = vi.fn();
  const ask = async () => {
    text = "![[pic.png|200]]"; // changed on disk while the question is open
    modified("Gallery.md");
    return true;
  };
  expect(await renamePic(ws, ask, failed)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith(["Gallery.md"]);
});

test("a note the check could not read is checked when the update reads it (S1208 SV r5)", async () => {
  let reads = 0;
  const ws = gallery(async () => {
    if (!reads++) throw new Error("busy"); // the check before the move
    return "![[pic.png|200]]";
  });
  (ws as { linkStyle: () => typeof style }).linkStyle = () => style;
  expect(await wrongRewrite(ws, "Site%20A/pic.png", "Site%20A/plan.png", pair, ["Gallery.md"])).toBeNull();
  const failed = vi.fn();
  expect(await renamePic(ws, async () => true, failed)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith(["Gallery.md"]);
});

test("a rewrite redone after a later move is checked too (S1208 SV r5)", async () => {
  // Safe at first ("plan.png" is unique, so ![[plan.png|200]]); a later move brings "Other/z.png" to
  // "Site A/plan.png" while Update is asked, and the redone rewrite would write the path.
  const before = [...pair.slice(0, 1), { path: "Other/z.png", name: "z.png" }, pair[2]];
  let later!: (move: (path: string) => string) => void;
  const ws = gallery(async () => "![[pic.png|200]]", {}, { onMove: (fn: typeof later) => { later = fn; return () => {}; } });
  const failed = vi.fn();
  const ask = async (links: number) => {
    expect(links).toBe(1);
    later((p) => (p === "Other/z.png" ? "Site A/plan.png" : p));
    return true;
  };
  expect(await updateLinks(ws, "Site%20A/pic.png", "Site%20A/plan.png", before, ["Gallery.md"], style, ask, failed)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith(["Gallery.md"]);
});

// S1208 SV review r6: a file added while the question is open. Root "pic.png" is renamed to "plan.png"; then
// the note "plan.png.md" appears, and the lookup tries it first, so ![[plan.png|200]] would open the note.
// The vault's file list is replaced as Grove installs it; there is no move event.
const addedNote = (text: () => string, modified?: (fn: (path: string) => void) => void) => {
  let refs = [{ path: "plan.png", name: "plan.png" }, { path: "Gallery.md", name: "Gallery" }];
  const ws = fake({
    vault: {
      notes: [refs[1]],
      fileRefs: () => refs,
      onModified: (fn: (path: string) => void) => { modified?.(fn); return () => {}; },
    },
    editors: { text: vi.fn(async () => text()) },
  });
  const add = () => { refs = [...refs, { path: "plan.png.md", name: "plan.png" }]; };
  return { ws, add };
};
const before6 = [{ path: "pic.png", name: "pic.png" }, { path: "Gallery.md", name: "Gallery" }];

test("a note added and Gallery changed to a wikilink while Update is asked: Gallery is left and reported (S1208 SV r6)", async () => {
  let text = "![shot](pic.png)";
  let changed!: (path: string) => void;
  const { ws, add } = addedNote(() => text, (fn) => { changed = fn; });
  const failed = vi.fn();
  const ask = async () => {
    add();
    text = "![[pic.png|200]]";
    changed("Gallery.md");
    return true;
  };
  expect(await updateLinks(ws, "pic.png", "plan.png", before6, ["Gallery.md"], style, ask, failed)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith(["Gallery.md"]);
});

test("a note added while Update is asked is checked against the rewrite kept from before (S1208 SV r6)", async () => {
  const { ws, add } = addedNote(() => "![[pic.png|200]]");
  const failed = vi.fn();
  const ask = async () => { add(); return true; };
  expect(await updateLinks(ws, "pic.png", "plan.png", before6, ["Gallery.md"], style, ask, failed)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith(["Gallery.md"]);
  // Without the added note, the same rename writes ![[plan.png|200]].
  const plain = addedNote(() => "![[pic.png|200]]");
  expect(await updateLinks(plain.ws, "pic.png", "plan.png", before6, ["Gallery.md"], style, async () => true)).toBe(1);
  expect(updateNoteText).toHaveBeenCalledWith(plain.ws, "Gallery.md", "![[plan.png|200]]", "![[pic.png|200]]", "tracked.links");
});

// S1208 SV review r7: the vault's list, once Grove has installed the move, is taken as it is. A file at the
// old path can be a new one, and a destination can be gone; the list is replaced while Update is asked.
const installed = (start: { path: string; name: string }[], text: string) => {
  let refs = start;
  const ws = fake({ vault: { notes: [{ path: "Gallery.md", name: "Gallery" }], fileRefs: () => refs }, editors: { text: vi.fn(async () => text) } });
  return { ws, install: (next: typeof refs) => { refs = next; } };
};
const moved7 = [{ path: "Art/pic.png", name: "pic.png" }, { path: "Gallery.md", name: "Gallery" }];
const before7 = [{ path: "pic.png", name: "pic.png" }, { path: "Gallery.md", name: "Gallery" }];

test("a new file at the old path while Update is asked: the rewritten link would open it, so Gallery is left (S1208 SV r7)", async () => {
  // ![[./pic.png|200]] opens the root picture; moved to Art, it is written ![[pic.png|200]], and a new root
  // "pic.png" is what that opens: the lookup tries the exact path before the name.
  const { ws, install } = installed(moved7, "![[./pic.png|200]]");
  const failed = vi.fn();
  const ask = async () => {
    install([...moved7, { path: "pic.png", name: "pic.png" }]);
    return true;
  };
  expect(await updateLinks(ws, "pic.png", "Art/pic.png", before7, ["Gallery.md"], style, ask, failed)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith(["Gallery.md"]);
});

test("the move without a new file there writes ![[pic.png|200]] (S1208 SV r7 control)", async () => {
  const { ws } = installed(moved7, "![[./pic.png|200]]");
  const failed = vi.fn();
  expect(await updateLinks(ws, "pic.png", "Art/pic.png", before7, ["Gallery.md"], style, async () => true, failed)).toBe(1);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Gallery.md", "![[pic.png|200]]", "![[./pic.png|200]]", "tracked.links");
  expect(failed).not.toHaveBeenCalled();
});

test("a destination removed while Update is asked: the link would open nothing, so Gallery is left (S1208 SV r7)", async () => {
  const { ws, install } = installed([{ path: "plan.png", name: "plan.png" }, { path: "Gallery.md", name: "Gallery" }], "![[pic.png|200]]");
  const failed = vi.fn();
  const ask = async () => {
    install([{ path: "Gallery.md", name: "Gallery" }]);
    return true;
  };
  expect(await updateLinks(ws, "pic.png", "plan.png", before7, ["Gallery.md"], style, ask, failed)).toBe(0);
  expect(updateNoteText).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith(["Gallery.md"]);
});

test("the reach of a move: files whose name it takes, and moved notes that link to what stays (S1208 TI)", () => {
  const before = ["Inbox/Draft.md", "Notes/Deep work.md", "Work/Plan.md", "Work/Loose.md", "Work/Sub/Inner.md"].map((path) => ({ path, name: path.replace(/^.*\//, "").slice(0, -3) }));
  const links = { outgoing: { "Work/Plan.md": ["Notes/Deep work.md"], "Work/Sub/Inner.md": ["Work/Plan.md"] }, markdown: {} };
  expect(moveReach(before, "Inbox/Draft.md", "Inbox/deep work.md", links, () => false)).toEqual({ rivals: ["Notes/Deep work.md"], movers: [] });
  expect(moveReach(before, "Work", "Archive/Work", links, () => false)).toEqual({ rivals: [], movers: ["Work/Plan.md"] });
  expect(moveReach(before, "Work", "Archive/Work", links, (path) => path === "Work/Loose.md").movers).toEqual(["Work/Plan.md", "Work/Loose.md"]);
  // The index was not read yet: every moved note is.
  expect(moveReach(before, "Work", "Archive/Work", { outgoing: {} }, () => false).movers).toHaveLength(3);
});

test("a moved note's own links are updated, and a link that would open the moved note keeps its file (S1208 TI)", async () => {
  // With two notes of a name, the one nearer the vault folder opens: the moved one, after the move.
  const before = ["Inbox/Week/Draft.md", "Notes/Old/Deep work.md", "Inbox/Plan.md", "Daily.md"].map((path) => ({ path, name: path.replace(/^.*\//, "").slice(0, -3) }));
  const texts: Record<string, string> = { "Daily.md": "[[Deep work]]", "Work/Deep work.md": "[a](../Plan.md)" };
  const ws = fake({
    vault: { notes: before.map((n) => (n.path === "Inbox/Week/Draft.md" ? { path: "Work/Deep work.md", name: "Deep work" } : n)) },
    editors: { text: async (path: string) => texts[path] },
  });
  expect(await updateLinks(ws, "Inbox/Week/Draft.md", "Work/Deep work.md", before, ["Daily.md", "Inbox/Week/Draft.md"], style, null)).toBe(2);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Daily.md", "[[Notes/Old/Deep work]]", "[[Deep work]]", "tracked.links");
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Work/Deep work.md", "[a](Plan.md)", "[a](../Plan.md)", "tracked.links");
});

test("a folder that moves ahead of another in the vault's order does not take its links (S1208 TI review r1)", async () => {
  const refs = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, "") }));
  const before = refs("Home.md", "M/Plan.md", "Z/Plan.md"), after = refs("A/Plan.md", "Home.md", "M/Plan.md");
  const text = "[[Plan]] [p](Plan.md#Goals) [[Z/Plan]]";
  const ws = fake({ vault: { notes: after, fileRefs: () => after }, editors: { text: async () => text } });
  const { rivals } = moveReach(before, "Z", "A", undefined, () => false);
  expect(rivals).toEqual(["M/Plan.md"]);
  expect(await updateLinks(ws, "Z", "A", before, ["Home.md"], style, null)).toBe(3);
  const written = vi.mocked(updateNoteText).mock.calls[0][2];
  expect(written).toBe("[[M/Plan]] [p](M/Plan.md#Goals) [[A/Plan]]");
  expect([...written.matchAll(/\[\[([^\]]+)/g)].map((m) => resolveLink(m[1], "Home.md", after))).toEqual(["M/Plan.md", "A/Plan.md"]);
});

test("a repair writes a link that opens its note when the short one opens another (S1208 TI review r1)", async () => {
  const refs = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, "") }));
  const before = refs("Sub/Deep/Plan.md", "Sub/Topic.md", "Topic.md"), after = refs("Sub/Plan.md", "Sub/Topic.md", "Topic.md");
  const ws = fake({ vault: { notes: after, fileRefs: () => after }, editors: { text: async () => "[[../Topic]] [t](../Topic.md#A)" } });
  const failed = vi.fn();
  expect(await updateLinks(ws, "Sub/Deep/Plan.md", "Sub/Plan.md", before, ["Sub/Deep/Plan.md"], { format: "relative", wikilinks: true }, null, failed)).toBe(2);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Sub/Plan.md", "[[./Topic]] [t](./Topic.md#A)", expect.any(String), "tracked.links");
  expect(failed).not.toHaveBeenCalled();
});

test("links to a note whose new name no link can hold stay on the old name, and are reported (S1208 TI)", async () => {
  const before = ["Habit.md", "A.md", "B.md", "C.md"].map((path) => ({ path, name: path.slice(0, -3) }));
  const texts: Record<string, string> = { "A.md": "[[Habit]]", "B.md": "[h](Habit.md#Top)", "C.md": "[[B]]" };
  const run = async (to: string) => {
    const failed = vi.fn();
    const ws = fake({ vault: { notes: before.map((n) => (n.path === "Habit.md" ? { path: to, name: to.slice(0, -3) } : n)) }, editors: { text: async (path: string) => texts[path] } });
    const count = await updateLinks(ws, "Habit.md", to, before, ["A.md", "B.md", "C.md"], style, null, failed);
    return [count, failed.mock.calls[0]?.[0] ?? null];
  };
  expect(await run("Issue #12.md")).toEqual([0, ["A.md", "B.md"]]);
  expect(await run("Plan [x].md")).toEqual([1, ["A.md"]]); // a Markdown link can
  expect(await run("Issue 12.md")).toEqual([2, null]);
});

// S1208 TI review r3: Home.md is not moved, and neither is the note its links open, but they need its folder now.
const collision = async (text: string, folder = "O'Brien") => {
  const refs = (...paths: string[]) => paths.map((path) => ({ path, name: path.replace(/^.*\//, "").replace(/\.md$/, "") })).sort((a, b) => pathCmp(a.path, b.path));
  const before = refs("Home.md", `${folder}/Plan.md`, "Z/Plan.md"), after = refs("0/Plan.md", "Home.md", `${folder}/Plan.md`);
  const ws = fake({ vault: { notes: after, fileRefs: () => after }, editors: { text: async () => text } });
  const failed = vi.fn();
  await updateLinks(ws, "Z", "0", before, ["Home.md"], style, null, failed);
  const written = vi.mocked(updateNoteText).mock.calls[0]?.[2] ?? null;
  const props = (note: string) => Object.fromEntries((readFrontmatter(Text.of(note.split(/\r?\n/)))?.props ?? []).map((p) => [p.key, p.type === "unknown" ? null : p.value]));
  return { written, props: props(written ?? text), failed: failed.mock.calls[0]?.[0] ?? null };
};

test("a link written in a note's properties leaves their YAML readable (S1208 TI review r3)", async () => {
  const note = ["---", "related: '[[Plan]]'", "list:", "  - '[[Plan|a]] it''s'", '  - "[[Plan]]"', "flow: ['[[Plan]]', \"[p](Plan.md)\"]", "plain: see [[Plan]]", "title: it's", "---", "[[Plan]] '[[Plan]]'"];
  for (const eol of ["\n", "\r\n"]) {
    vi.mocked(updateNoteText).mockClear();
    const { written, props, failed } = await collision(note.join(eol));
    expect(failed).toBeNull();
    expect(written!.split(eol)).toEqual(["---", "related: '[[O''Brien/Plan]]'", "list:", "  - '[[O''Brien/Plan|a]] it''s'", `  - "[[O'Brien/Plan]]"`, `flow: ['[[O''Brien/Plan]]', "[p](O'Brien/Plan.md)"]`, "plain: see [[O'Brien/Plan]]", "title: it's", "---", "[[O'Brien/Plan]] '[[O'Brien/Plan]]'"]);
    expect(props).toEqual({ related: "[[O'Brien/Plan]]", list: ["[[O'Brien/Plan|a]] it's", "[[O'Brien/Plan]]"], flow: ["[[O'Brien/Plan]]", "[p](O'Brien/Plan.md)"], plain: "see [[O'Brien/Plan]]", title: "it's" });
  }
  // The other kind of quote, in double quotes.
  vi.mocked(updateNoteText).mockClear();
  const other = await collision("---\nrelated: \"[[Plan]]\"\n---\n", 'The "O"');
  expect(other.written).toBe('---\nrelated: "[[The \\"O\\"/Plan]]"\n---\n');
  expect(other.props).toEqual({ related: '[[The "O"/Plan]]' });
});

test("a link that a note's properties hold with doubled apostrophes is followed (S1208 TI review r3)", async () => {
  const before = [{ path: "Home.md", name: "Home" }, { path: "O'Brien/Plan.md", name: "Plan" }], after = [before[0], { path: "D'Arcy/Plan.md", name: "Plan" }];
  const ws = fake({ vault: { notes: after, fileRefs: () => after }, editors: { text: async () => "---\nrelated: '[[O''Brien/Plan]]'\n---\n" } });
  expect(await updateLinks(ws, "O'Brien", "D'Arcy", before, ["Home.md"], { format: "absolute", wikilinks: true }, null)).toBe(1);
  expect(vi.mocked(updateNoteText).mock.calls[0][2]).toBe("---\nrelated: '[[D''Arcy/Plan]]'\n---\n");
});

test("a link the properties' YAML can't hold is left, and its note reported (S1208 TI review r3)", async () => {
  // Without quotes `[[Plan]]` is a list in a list, and a comma would split it.
  const { written, failed } = await collision("---\nrelated: [[Plan]]\n---\n[[Plan]]", "Smith, John");
  expect(written).toBeNull();
  expect(failed).toEqual(["Home.md"]);
  expect((await collision("---\nrelated: [[Plan]]\n---\n")).written).toBe("---\nrelated: [[O'Brien/Plan]]\n---\n");
});

test("a link right after a quoted name in the properties' brackets is escaped as well (S1208 TI review r4)", async () => {
  const { written, failed } = await collision(`---\nmeta: {"related":'[[Plan]]'}\n---\n`);
  expect(failed).toBeNull();
  expect(written).toBe(`---\nmeta: {"related":'[[O''Brien/Plan]]'}\n---\n`);
  // Read again: with its single quotes made double this map is JSON, and JSON.parse takes no text that ends too soon.
  const [meta] = readFrontmatter(Text.of(written!.split("\n")))!.props!;
  const read = (yaml: string) => JSON.parse(yaml.replace(/'((?:[^']|'')*)'/g, (_, text: string) => JSON.stringify(text.replace(/''/g, "'"))));
  expect(read(meta.value as string)).toEqual({ related: "[[O'Brien/Plan]]" });
  expect(() => read(`{"related":'[[O'Brien/Plan]]'}`)).toThrow();
});

const link = "related: '[[Plan]]'\n";
test.each([
  ["too long", link + Array.from({ length: 2000 }, (_, i) => `k${i}: ${i}\n`).join("")],
  ["not YAML", `${link}other: 'a' b\n`],
  ["a name twice", `${link}other: 1\nother: 2\n`],
  ["a name twice, deeper", `${link}other: {"a": 1, "a": 2}\n`],
  ["an indented --- in a block", `description: |\n  ---\n${link}`],
  ["the same, too long", `description: |\n${"  x\n".repeat(2000)}  ---\n${link}`],
  ["a name that would become another's", "'[[Plan]]': first\n'[[M/Plan]]': second\n"],
  ["an escape YAML has not", `${link}other: "bad\\q"\n`],
  ["an escape cut short", `${link}other: "\\x4"\n`],
  ["an empty name twice, deeper", `${link}other: {"": 1, "": 2}\n`],
  ["the same, the first without a value", `${link}other: {"", "": 2}\n`],
  ["the same, the second without a value", `${link}other: {"": 1, ""}\n`],
  ["a name without a value, first", "other: {'[[Plan]]', '[[M/Plan]]': second}\n"],
  ["a name without a value, last", "other: {'[[M/Plan]]': first, '[[Plan]]'}\n"],
  ["a name from an alias, first", "related: &k '[[Plan]]'\nother: {*k : first, '[[M/Plan]]': second}\n"],
  ["a name from an alias, last", "related: &k '[[Plan]]'\nother: {'[[M/Plan]]': first, *k : second}\n"],
  ["a name in eight digits, first", `${link}other: {"\\U00000041": 1, "A": 2}\n`],
  ["a name in eight digits, last", `${link}other: {"A": 1, "\\U00000041": 2}\n`],
  // `!!str Null` is the string "Null", in either order. Other tags are refused: stripping them misses the other spelling.
  ["a string tag spelling Null, first", `${link}other: {!!str Null: 1, "Null": 2}\n`],
  ["a string tag spelling Null, last", `${link}other: {"Null": 1, !!str Null: 2}\n`],
  ["a string tag spelling 01, first", `${link}other: {!!str 01: 1, "01": 2}\n`],
  ["a string tag spelling 01, last", `${link}other: {"01": 1, !!str 01: 2}\n`],
  ["a string tag spelling 1.0, first", `${link}other: {!!str 1.0: 1, "1.0": 2}\n`],
  ["a string tag spelling 1.0, last", `${link}other: {"1.0": 1, !!str 1.0: 2}\n`],
  ["a float tag spelling 1, first", `${link}other: {!!float "1.0": 1, 1.0: 2}\n`],
  ["a float tag spelling 1, last", `${link}other: {1.0: 1, !!float "1.0": 2}\n`],
  ["an int tag spelling 16, first", `${link}other: {!!int "0x10": 1, 16: 2}\n`],
  ["an int tag spelling 16, last", `${link}other: {16: 1, !!int "0x10": 2}\n`],
  ["a bool tag spelling true, first", `${link}other: {!!bool "True": 1, true: 2}\n`],
  ["a bool tag spelling true, last", `${link}other: {true: 1, !!bool "True": 2}\n`],
  ["a null tag spelling null, first", `${link}other: {!!null "~": 1, ~: 2}\n`],
  ["a null tag spelling null, last", `${link}other: {~: 1, !!null "~": 2}\n`],
  ["a local tag spelling Null, first", `${link}other: {!str Null: 1, "Null": 2}\n`],
  ["a local tag spelling Null, last", `${link}other: {"Null": 1, !str Null: 2}\n`],
  ["a non-specific tag spelling Null, first", `${link}other: {! Null: 1, "Null": 2}\n`],
  ["a non-specific tag spelling Null, last", `${link}other: {"Null": 1, ! Null: 2}\n`],
  // `TrUe` is the string "TrUe", in either order. So are `FaLse`, `nUll`, and numbers the core schema does not resolve (review r10).
  ["a mixed-case true, the tag first", `${link}other: {!!str TrUe: 1, TrUe: 2}\n`],
  ["a mixed-case true, the tag last", `${link}other: {TrUe: 1, !!str TrUe: 2}\n`],
  ["a mixed-case false, the tag first", `${link}other: {!!str FaLse: 1, FaLse: 2}\n`],
  ["a mixed-case false, the tag last", `${link}other: {FaLse: 1, !!str FaLse: 2}\n`],
  ["a mixed-case null, the tag first", `${link}other: {!!str nUll: 1, nUll: 2}\n`],
  ["a mixed-case null, the tag last", `${link}other: {nUll: 1, !!str nUll: 2}\n`],
  ["an uppercase hex, the tag first", `${link}other: {!!str 0X10: 1, 0X10: 2}\n`],
  ["an uppercase hex, the tag last", `${link}other: {0X10: 1, !!str 0X10: 2}\n`],
  ["a binary number, the tag first", `${link}other: {!!str 0b10: 1, 0b10: 2}\n`],
  ["a binary number, the tag last", `${link}other: {0b10: 1, !!str 0b10: 2}\n`],
  ["an uppercase octal, the tag first", `${link}other: {!!str 0O10: 1, 0O10: 2}\n`],
  ["an uppercase octal, the tag last", `${link}other: {0O10: 1, !!str 0O10: 2}\n`],
  ["a mixed-case infinity, the tag first", `${link}other: {!!str .iNf: 1, .iNf: 2}\n`],
  ["a mixed-case infinity, the tag last", `${link}other: {.iNf: 1, !!str .iNf: 2}\n`],
  // `Plan\u00A0` and `"Plan\u00A0"` are one name, in either order (review r11).
  ["a no-break space, the plain key first", `${link}other: {Plan\u00A0: 1, "Plan\\u00A0": 2}\n`],
  ["a no-break space, the plain key last", `${link}other: {"Plan\\u00A0": 1, Plan\u00A0: 2}\n`],
  ["a no-break space on its own line, the plain key first", `${link}Plan\u00A0: 1\n"Plan\\u00A0": 2\n`],
  ["a no-break space on its own line, the plain key last", `${link}"Plan\\u00A0": 1\nPlan\u00A0: 2\n`],
  // `1e400` and `+1e400` are one infinity, in either order. So are `-1e400` and `-.inf`. `.nan` is not (review r12).
  ["an overflow, the plain key first", `${link}other: {1e400: 1, +1e400: 2}\n`],
  ["an overflow, the plain key last", `${link}other: {+1e400: 1, 1e400: 2}\n`],
  ["an overflow on its own line, the plain key first", `${link}1e400: 1\n+1e400: 2\n`],
  ["an overflow on its own line, the plain key last", `${link}+1e400: 1\n1e400: 2\n`],
  ["a negative overflow, first", `${link}other: {-1e400: 1, -1e500: 2}\n`],
  ["a negative overflow, last", `${link}other: {-1e500: 1, -1e400: 2}\n`],
  ["an overflow and infinity, the number first", `${link}other: {1e400: 1, .inf: 2}\n`],
  ["an overflow and infinity, the number last", `${link}other: {.inf: 1, 1e400: 2}\n`],
  ["an overflow and +.inf, the number first", `${link}other: {+1e400: 1, +.inf: 2}\n`],
  ["an overflow and +.inf, the number last", `${link}other: {+.INF: 1, 1e400: 2}\n`],
  ["a negative overflow and -.inf, the number first", `${link}other: {-1e400: 1, -.inf: 2}\n`],
  ["a negative overflow and -.inf, the number last", `${link}other: {-.INF: 1, -1e500: 2}\n`],
  ["an overflow on the boundary and infinity", `${link}other: {2e308: 1, .inf: 2}\n`],
  ["an overflow beside infinity on its own line", `${link}1e400: 1\n.inf: 2\n`],
])("nothing is written in properties that Grove can't follow, whatever the name, and the note is reported (S1208 TI review r5 to r12): %s", async (_, lines) => {
  for (const folder of ["M", "O'Brien"]) {
    vi.mocked(updateNoteText).mockClear();
    const { written, failed } = await collision(`---\n${lines}---\n[[Plan]]\n`, folder);
    expect(written, folder).toBeNull();
    expect(failed, folder).toEqual(["Home.md"]);
  }
});

test("links in the text below properties that Grove can't follow are followed as ever (S1208 TI review r5)", async () => {
  expect((await collision("---\nother: 'a' b\n---\n[[Plan]]\n")).written).toBe("---\nother: 'a' b\n---\n[[O'Brien/Plan]]\n");
});

test("a string tag that is not another name is still followed (S1208 TI review r9)", async () => {
  // `!!str Null` is the string "Null". `~` is null, so the link is written. `!!str Note` is a different name.
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {!!str Null: 1, ~: 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {!!str Null: 1, ~: 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {!!str Note: 1, \"Null\": 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {!!str Note: 1, \"Null\": 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
});

test("a mixed-case spelling the core schema leaves as a string is still followed (S1208 TI review r10)", async () => {
  // `TrUe` is not true, and `0X10` is not 16, so the link is written.
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {TrUe: 1, true: 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {TrUe: 1, true: 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {!!str TrUe: 1, true: 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {!!str TrUe: 1, true: 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {0X10: 1, 16: 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {0X10: 1, 16: 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {!!str 0b10: 1, 2: 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {!!str 0b10: 1, 2: 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
});

test("an overflow that is not the same value is still followed (S1208 TI review r12)", async () => {
  // `1e400` is not `-1e400` or `.nan`. `1e308` is finite. A string keeps its spelling, so it is not infinity.
  const check = async (body: string) => {
    vi.mocked(updateNoteText).mockClear();
    const note = `---\n${body}related: '[[Plan]]'\n---\n`;
    expect((await collision(note)).written, body).toBe(note.replace("[[Plan]]", "[[O''Brien/Plan]]"));
  };
  await check("other: {1e400: 1, -1e400: 2}\n");
  await check("other: {-1e400: 1, 1e400: 2}\n");
  await check("other: {1e400: 1, .nan: 2}\n");
  await check("other: {.nan: 1, +1e400: 2}\n");
  await check("other: {-1e400: 1, .inf: 2}\n");
  await check("other: {.inf: 1, -1e500: 2}\n");
  await check("other: {-.inf: 1, 1e400: 2}\n");
  await check("other: {.nan: 1, .inf: 2}\n");
  await check("other: {1e308: 1, .inf: 2}\n");
  await check("other: {.inf: 1, 1e307: 2}\n");
  await check("other: {1e2: 1, 1e3: 2}\n");
  await check("other: {0e400: 1, 1: 2}\n");
  await check("other: {1e-400: 1, .inf: 2}\n");
  await check("other: {-1e-400: 1, -.inf: 2}\n");
  await check("other: {1e-10000: 1, -.inf: 2}\n");
  await check("other: {-1e10000: 1, .inf: 2}\n");
  await check("other: {!!str 1e400: 1, \"+1e400\": 2}\n");
  await check("other: {\"+1e400\": 1, !!str 1e400: 2}\n");
  await check("other: {!!str 1e400: 1, 1e400: 2}\n");
  await check("other: {1e400: 1, !!str +1e400: 2}\n");
  await check("other: {\"1e400\": 1, \"+1e400\": 2}\n");
  await check("other: {\"+1e400\": 1, 1e400: 2}\n");
  await check("other: {1e400: 1, \"1e400\": 2}\n");
});

test("a canvas text card and a drawing text element follow a rename (S1208 TL)", async () => {
  const canvas = '{"nodes":[{"id":"t","type":"text","text":"see [[Old#H|a]]"},{"id":"f","type":"file","file":"Old.md"},{"id":"g","type":"group","label":"[[Old]]"}],"edges":[{"id":"e","label":"[[Old]]"}]}';
  const drawing = '{"type":"excalidraw","elements":[{"id":"t","type":"text","text":"[[Old]]","originalText":"[[Old]]"},{"id":"r","type":"rectangle","text":"[[Old]]"}]}';
  const before = [
    { path: "Old.md", name: "Old" },
    { path: "Source.md", name: "Source" },
    { path: "Board.canvas", name: "Board.canvas" },
    { path: "Sketch.excalidraw", name: "Sketch.excalidraw" },
  ];
  const texts: Record<string, string> = { "Source.md": "[[Old]]", "Board.canvas": canvas, "Sketch.excalidraw": drawing };
  const ws = fake({
    vault: { notes: [{ path: "New.md", name: "New" }, before[1]] },
    editors: { text: async (path: string) => texts[path] ?? "" },
  });
  const ask = vi.fn().mockResolvedValue(true);
  vi.mocked(writeRetargeted).mockClear();
  // The count comes from the version actually staged for each write.
  const write: typeof writeRetargeted = async (_ws, path, change, stage) => {
    stage!(texts[path], change(texts[path]))?.(true);
    return "done";
  };
  vi.mocked(writeRetargeted).mockImplementationOnce(write).mockImplementationOnce(write);
  // The drawing stores the link in text and originalText, so both count.
  expect(await updateLinks(ws, "Old.md", "New.md", before, ["Source.md"], style, ask)).toBe(4);
  expect(ask).toHaveBeenCalledWith(4, 3);
  expect(updateNoteText).toHaveBeenCalledWith(ws, "Source.md", "[[New]]", "[[Old]]", "tracked.links");
  const calls = new Map(vi.mocked(writeRetargeted).mock.calls.map((call) => [call[1], call[2] as (text: string) => string | null]));
  expect(calls.get("Board.canvas")?.(canvas)).toBe(canvas.replace("see [[Old#H|a]]", "see [[New#H|a]]"));
  expect(calls.get("Sketch.excalidraw")?.(drawing)).toBe(drawing.replace('"text":"[[Old]]","originalText":"[[Old]]"', '"text":"[[New]]","originalText":"[[New]]"'));
  expect(calls.get("Board.canvas")?.(canvas)).toContain('"file":"Old.md"');
  vi.mocked(writeRetargeted).mockClear();
  vi.mocked(updateNoteText).mockClear();
  const decline = fake({
    vault: { notes: [{ path: "New.md", name: "New" }] },
    editors: { text: async () => canvas },
  });
  expect(await updateLinks(decline, "Old.md", "New.md", before.slice(0, 3), [], style, async () => false)).toBe(0);
  expect(writeRetargeted).not.toHaveBeenCalled();
  expect(updateNoteText).not.toHaveBeenCalled();
});

test("a dirty canvas keeps an unsaved move and takes the link in that text (S1208 TL)", async () => {
  // The disk splice and the unsaved drag must advance together. Only the
  // link goes into the versioned write. The drag stays in the pending save.
  const diskText = '{"nodes":[{"id":"t","type":"text","text":"see [[Old]]","x":0},{"id":"f","type":"file","file":"Old.md"}],"edges":[]}';
  const dirty = diskText.replace('"x":0', '"x":40');
  vi.stubGlobal("window", {
    setTimeout: (fn: TimerHandler, ms?: number, ...rest: unknown[]) => globalThis.setTimeout(fn, ms, ...rest),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
  });
  const owned = attachCanvas("Board.canvas");
  owned.setBase(diskText);
  owned.setText(dirty);
  owned.touch();
  try {
    const before = [
      { path: "Old.md", name: "Old" },
      { path: "Board.canvas", name: "Board.canvas" },
    ];
    const ws = fake({
      vault: { notes: [{ path: "New.md", name: "New" }] },
      editors: { text: async () => diskText },
    });
    vi.mocked(writeRetargeted).mockImplementationOnce(async (_ws, _path, change, stage) => {
      const next = change(diskText);
      expect(next).toBe(diskText.replace("[[Old]]", "[[New]]"));
      stage!(diskText, next)?.(true);
      return "done";
    });
    expect(await updateLinks(ws, "Old.md", "New.md", before, [], style, null)).toBe(1);
    expect(writeRetargeted).toHaveBeenCalledOnce();
    expect(snapshotCanvases()[0].base).toBe(diskText.replace("[[Old]]", "[[New]]"));
    const held = snapshotCanvases().find((row) => row.path === "Board.canvas")?.text ?? "";
    expect(held).toContain('"x":40');
    expect(held).toContain("see [[New]]");
    expect(held).toContain('"file":"Old.md"');
  } finally {
    discardCanvases(() => true);
    owned.detach();
    vi.unstubAllGlobals();
  }
});

test("a no-break space in a different name is still followed (S1208 TI review r11)", async () => {
  // `Plan\u00A0` is not `Plan`, so the link is written.
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {Plan\u00A0: 1, \"Plan\": 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {Plan\u00A0: 1, \"Plan\": 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {\"Plan\": 1, Plan\u00A0: 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {\"Plan\": 1, Plan\u00A0: 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
  vi.mocked(updateNoteText).mockClear();
  expect((await collision("---\nother: {!!str Plan\u00A0: 1, \"Plan\": 2}\nrelated: '[[Plan]]'\n---\n")).written).toBe("---\nother: {!!str Plan\u00A0: 1, \"Plan\": 2}\nrelated: '[[O''Brien/Plan]]'\n---\n");
});
