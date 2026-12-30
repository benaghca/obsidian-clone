// Clipboard commands and the note's single native paste handler.
// The context menu uses native clipboard commands first and the async
// clipboard API as a fallback. Native HTML paste and that fallback share
// conversion; ordinary text stays with CodeMirror's clipboard handling.
// Also how the app copies paths, URLs, code blocks and images.

import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, Facet } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { clipboardFiles, isClipboardImage, splitClipboardImage, URI_LIST } from "./attachments";
import { dropInNote } from "./outsideFiles";
import { frontmatterField } from "./frontmatter";
import { editorHost, type Incoming } from "./host";
import { heldRanges } from "./heldRange";
import { htmlToMarkdown, htmlToText } from "./htmlToMarkdown";
import { isMac } from "../shell/keys";
import { notice } from "../shell/notice";

export const autoConvertHTML = Facet.define<boolean, boolean>({ combine: values => values[0] ?? true });

const selectedText = (view: EditorView) =>
  view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to)).join(view.state.lineBreak);

/** Put text on the clipboard (a code block's copy button, Copy path, Copy URL). False when it was refused. */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.warn("Grove could not write the clipboard", err);
    return false;
  }
}

let writes = 0;
/**
 * Copy `text` from a board or a drawing and, for a cut, take the originals away: only once the
 * clipboard holds them, and only if `same` says they are still what was copied and still selected.
 * Says so when nothing was copied or cut. Resolves to whether the clipboard took the text.
 */
export async function copyOrCut(text: string, cut?: { same(): boolean; remove(): void }): Promise<boolean> {
  const mine = ++writes;
  if (!(await writeClipboard(text))) {
    notice([cut ? "Nothing was cut: the clipboard could not be written." : "Nothing was copied: the clipboard could not be written."]);
    return false;
  }
  // A later copy or cut (the key held down) has the clipboard now.
  if (!cut || mine !== writes) return true;
  if (cut.same()) cut.remove();
  else notice(["Copied, but not cut: the selection changed meanwhile."]);
  return true;
}

/** What a paste carried. `bare` means a paste was seen with neither a file nor text. */
export interface ClipboardSnapshot {
  text: string;
  files: File[];
  bare: boolean;
  /** Files copied in a file manager, which only the backend can read (outsideFiles.ts). */
  copied?: Promise<Incoming>;
}

// GTK supplies an exact, single-use action before forwarding each paste key (S1208 TJ, TS).
// Rapid Ctrl+V presses can queue several native actions and interleaved modifier keydowns
// before their paste events run, so keep bounded FIFO queues (matching outside.rs MOST = 16).
const PASTE_QUEUE_MAX = 16;
const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);
const pendingPastes: number[] = [];
const pasteActions: number[] = [];
let currentPasteAction = 0;
let pasteClearTimer: ReturnType<typeof setTimeout> | undefined;
const enqueue = (queue: number[], id: number) => {
  if (queue.length >= PASTE_QUEUE_MAX) queue.shift();
  queue.push(id);
};
const clearPasteQueues = () => {
  pendingPastes.length = 0;
  pasteActions.length = 0;
  currentPasteAction = 0;
  clearTimeout(pasteClearTimer);
};
globalThis.window?.addEventListener?.("grove-paste", (event) => {
  const id = (event as CustomEvent<number>).detail;
  if (id > 0) enqueue(pendingPastes, id);
});
globalThis.window?.addEventListener?.("keydown", (event) => {
  if (!event.isTrusted || MODIFIER_KEYS.has(event.key)) return;
  const paste = !event.altKey && !event.metaKey && (
    event.key === "Paste" || event.shiftKey && !event.ctrlKey && event.key === "Insert" ||
    event.ctrlKey && !event.shiftKey && (event.code === "KeyV" || event.key.toLowerCase() === "v")
  );
  if (paste) enqueue(pasteActions, pendingPastes.shift() ?? 0);
  else clearPasteQueues();
}, true);
globalThis.window?.addEventListener?.("mousedown", (event) => {
  if (event.isTrusted) clearPasteQueues();
}, true);
// Consume one queued action per paste event on document capture (after any window-level test
// filter and before target paste handlers). Clear it in a macrotask (not a microtask, which
// browsers run between native event listeners) so plain-text pastes cannot leave a stale ID.
globalThis.document?.addEventListener?.("paste", () => {
  currentPasteAction = pasteActions.shift() ?? 0;
  clearTimeout(pasteClearTimer);
  pasteClearTimer = setTimeout(() => { currentPasteAction = 0; }, 0);
}, true);

function copiedFiles(): Promise<Incoming> {
  const at = currentPasteAction;
  currentPasteAction = 0;
  // Zero is never issued by GTK. The backend rejects it without touching another action.
  return import("./outsideFiles").then((m) => m.copiedFiles(at)).catch((err) => {
    console.warn("Grove could not read the copied files", err);
    return [];
  });
}

/** A menu can't paste copied files: only a paste key lets the backend hand them over (outside.rs). Says how to. */
const tellFilesKey = () => notice([`Copied files are pasted with ${isMac ? "Cmd" : "Ctrl"} + V.`]);

/**
 * The clipboard as the system has it (S1208 TJ), for a paste no paste event brings: a menu's, or a plain one.
 * WebKitGTK refuses the page's own read of what another program copied. Null where the page can read it itself.
 */
async function systemClipboard(): Promise<{ text: string; html: string; files: boolean } | null> {
  try {
    // Loaded here so note-only unit tests can import this module without `window`.
    return await (await import("../api")).api.readClipboardText();
  } catch (err) {
    console.warn("Grove could not read the system clipboard", err);
    return null;
  }
}

/** Copied HTML's words, where a program offers no plain text beside it. None for a copied image. */
const htmlText = (html: string) => (html && !onlyImage(html) ? htmlToText(html) : "");

/**
 * The native paste command first, then the async clipboard. The paste event is
 * consumed so it is not inserted into a focused editor as well. A command that
 * returns without an event is not bare: nothing was read, same as before.
 */
export function readClipboard(): Promise<ClipboardSnapshot> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (snap: ClipboardSnapshot) => {
      if (settled) return;
      settled = true;
      document.removeEventListener("paste", onPaste, true);
      resolve(snap);
    };
    const onPaste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const data = event.clipboardData;
      const snap = snapshotFromTransfer(data);
      if (snap.bare && data && [...data.types].some((t) => t.startsWith("image/"))) {
        settled = true;
        document.removeEventListener("paste", onPaste, true);
        void readAsyncClipboardImages().then((files) =>
          resolve(files.length ? { text: "", files, bare: false } : snap),
        );
        return;
      }
      finish(snap);
    };
    document.addEventListener("paste", onPaste, true);
    let commanded = false;
    try { commanded = document.execCommand("paste"); } catch { commanded = false; }
    if (settled) return;
    document.removeEventListener("paste", onPaste, true);
    if (commanded) { finish({ text: "", files: [], bare: false }); return; }
    void readAsyncClipboard().then(finish);
  });
}

/**
 * What a Ctrl+V pastes on a view that is no text field (a board, a drawing), from its keydown, whose
 * default must not be prevented. WebKitGTK lets a page read what another app copied only through a
 * paste the user makes in an editable field, so the key's own paste is caught in a hidden one in
 * `el`, and the focus goes back. With no paste event it falls back to `readClipboard`.
 */
export function readKeyPaste(el: HTMLElement): Promise<ClipboardSnapshot> {
  return new Promise((resolve) => {
    const before = document.activeElement;
    const field = document.createElement("textarea");
    field.setAttribute("aria-hidden", "true");
    field.tabIndex = -1;
    field.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none";
    let done = false;
    const finish = (snap: Promise<ClipboardSnapshot> | ClipboardSnapshot | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const had = document.activeElement === field;
      field.remove();
      if (had) (before instanceof HTMLElement && before.isConnected ? before : el).focus({ preventScroll: true });
      resolve(snap ?? readClipboard());
    };
    field.addEventListener("paste", (event) => {
      event.preventDefault();
      event.stopPropagation();
      finish(snapshotFromTransfer(event.clipboardData));
    });
    const timer = setTimeout(() => finish(null), 150);
    el.append(field);
    field.focus({ preventScroll: true });
  });
}

/** Plain text from `readClipboard`. */
export function readClipboardText(): Promise<string> {
  return readClipboard().then((snap) => snap.text);
}

function snapshotFromTransfer(data: DataTransfer | null): ClipboardSnapshot {
  if (!data) return { text: "", files: [], bare: true };
  const text = data.getData("text/plain") ?? "";
  const html = data.getData("text/html") ?? "";
  // Text wins, including a file that arrives with it. That stays a text paste.
  if (text || html) return { text, files: [], bare: false };
  const files = clipboardFiles(data);
  if (files.length) return { text: "", files, bare: false };
  if ([...data.types].includes(URI_LIST)) return { text: "", files: [], bare: false, copied: copiedFiles() };
  return { text: "", files: [], bare: true };
}

/** The images the browser's async clipboard API offers, not read yet, or `[]` when it is unavailable. */
async function clipboardImages(): Promise<{ item: ClipboardItem; type: string }[]> {
  if (!navigator.clipboard?.read) return [];
  try {
    return (await navigator.clipboard.read()).flatMap((item) => {
      // Text alongside an image stays a text paste (the file-bearing clipboard case).
      if (item.types.includes("text/plain") || item.types.includes("text/html")) return [];
      const type = item.types.find((t) => t.startsWith("image/"));
      return type ? [{ item, type }] : [];
    });
  } catch {
    // The page may not be allowed to read the clipboard. The native command is next.
    return [];
  }
}

const readImages = (images: { item: ClipboardItem; type: string }[]): Promise<File[]> =>
  Promise.all(images.map(async ({ item, type }) => new File([await item.getType(type)], "image.png", { type }))).catch(() => []);

const readAsyncClipboardImages = async (): Promise<File[]> => readImages(await clipboardImages());

async function readAsyncClipboard(): Promise<ClipboardSnapshot> {
  let text = "";
  try {
    text = await navigator.clipboard.readText();
  } catch (err) {
    const system = await systemClipboard();
    if (system?.files) {
      tellFilesKey();
      return { text: "", files: [], bare: false };
    }
    if (!system) console.warn("Grove could not read the clipboard", err);
    else text = system.text || htmlText(system.html);
  }
  if (text) return { text, files: [], bare: false };
  const files = await readAsyncClipboardImages();
  if (files.length) return { text: "", files, bare: false };
  return { text: "", files: [], bare: true };
}

/** The native clipboard image as a file, or null when there is none. */
export async function readClipboardImageFile(): Promise<File | null> {
  try {
    // Loaded here so note-only unit tests can import this module without `window`.
    const { api } = await import("../api");
    const packed = await api.readClipboardImage();
    if (!packed) return null;
    const image = splitClipboardImage(packed);
    if (!image) return null;
    const bytes = new Uint8Array(image.bytes.byteLength);
    bytes.set(image.bytes);
    return new File([bytes], "image.png", { type: image.mime });
  } catch (err) {
    console.warn("Grove could not read the clipboard image", err);
    return null;
  }
}

/** Copy an image as PNG (the image menu's "Copy image"). */
export async function copyImage(img: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext("2d")!.drawImage(img, 0, 0);
  const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  if (png) await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/** Whether `view` still has the note, the text and the selection it has now: a clipboard that answers late must not replace what was selected since (S1208 TH review r2). */
function untouched(view: EditorView): () => boolean {
  const note = () => view.state.facet(editorHost)?.embeds?.pathOf(view);
  const { doc, selection } = view.state, path = note();
  return () => note() === path && view.state.doc.eq(doc) && view.state.selection.eq(selection);
}

export async function copySelection(view: EditorView, cut: boolean) {
  view.focus();
  if (document.execCommand(cut ? "cut" : "copy")) return;
  const same = untouched(view);
  const text = selectedText(view);
  if (!text) return;
  await navigator.clipboard.writeText(text);
  if (cut && same()) view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut" });
}

// A nested editor shares its note's attachment storage and selection, but handles text itself.
type SavePaste = (files: Incoming | Promise<Incoming>, keepNames?: boolean) => Promise<boolean>;
export const attachmentPaste = Facet.define<SavePaste, SavePaste | undefined>({ combine: values => values[0] });

function savePaste(view: EditorView, files: Incoming | Promise<Incoming>, keepNames = false) {
  const save = view.state.facet(attachmentPaste);
  return save ? save(files, keepNames) : view.state.facet(editorHost)?.saveAttachments?.(view, files, null, keepNames);
}

/** Files copied in a file manager: WebKitGTK's paste event only says that there is a list of them. */
async function pasteCopiedFiles(view: EditorView): Promise<void> {
  // `copiedFiles` names this paste's action. A table cell saves them through its own handler.
  await savePaste(view, copiedFiles(), true);
}

/** WebKitGTK's empty paste: no file and no text, so ask `read_clipboard_image`. */
async function pasteImageFallback(view: EditorView, data: DataTransfer | null): Promise<void> {
  const typed = !!data && [...data.types].some((t) => t.startsWith("image/"));
  const files = (async () => {
    const images = typed ? await readAsyncClipboardImages() : [];
    if (images.length) return images;
    const file = await readClipboardImageFile();
    return file ? [file] : [];
  })();
  await savePaste(view, files);
}

export async function paste(view: EditorView, plain: boolean) {
  if (view.state.readOnly) return;
  view.focus();
  if (!plain && document.execCommand("paste")) return;
  const files = pasteAsync(view, plain);
  // Hold the note selection before the first clipboard await, even if the cell closes.
  const save = !plain && view.state.facet(attachmentPaste);
  if (save) { await save(files); return; }
  const images = await files;
  if (images.length && !view.state.readOnly) await savePaste(view, images);
}

/** Apply text locally, returning only files that need the note's attachment handler. */
async function pasteAsync(view: EditorView, plain: boolean): Promise<File[]> {
  const same = untouched(view);
  try {
    if (!plain) {
      const listed = await clipboardImages();
      if (listed.length && (view.state.facet(attachmentPaste) || view.state.facet(editorHost)?.saveAttachments)) {
        const bytes = readImages(listed);
        // A table cell was given this promise already, and holds its column. Anywhere else, hold the place
        // before the image itself is read, and not once the selection has moved.
        if (view.state.facet(attachmentPaste)) return bytes;
        if (same()) await savePaste(view, bytes);
        return [];
      }
    }
    if (!plain && navigator.clipboard.read) {
      const items = await navigator.clipboard.read().catch(() => []);
      const item = items.find(item => item.types.includes("text/html"));
      if (item) {
        const html = await (await item.getType("text/html")).text();
        const text = item.types.includes("text/plain") ? await (await item.getType("text/plain")).text() : "";
        if (!same() || insertRich(view, html, text)) return [];
      }
    }
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch (err) {
      const system = await systemClipboard();
      if (!same() || view.state.readOnly) return [];
      if (!plain && system?.files) {
        tellFilesKey();
        return [];
      }
      if (!plain && system && !onlyImage(system.html) && insertRich(view, system.html, system.text)) return [];
      text = system ? system.text || htmlText(system.html) : "";
      if (!system) console.warn("Grove could not read the clipboard", err);
    }
    if (!same() && !view.state.facet(attachmentPaste)) return [];
    if (!plain && !text) {
      const pending = readClipboardImageFile().then((file) => (file ? [file] : []));
      // Same split as the page's images: the cell saves what this promise returns; the note holds the place now.
      if (view.state.facet(attachmentPaste)) return pending;
      await savePaste(view, pending);
      return [];
    }
    if (text && same() && (plain || !insertUrl(view, text))) insertText(view, text);
  } catch (err) {
    console.warn("Grove could not read the clipboard", err);
  }
  return [];
}

// Protect YAML and code in both editing modes, including a selection that
// starts outside a code block but ends inside it. No scan runs while typing.
function protectedSelection(view: EditorView): boolean {
  const { state } = view;
  const fm = state.field(frontmatterField, false);
  if (fm && state.selection.ranges.some(r => r.from <= fm.end)) return true;
  const to = Math.max(...state.selection.ranges.map(r => r.to));
  const tree = ensureSyntaxTree(state, to, 100) ?? syntaxTree(state);
  let code = false;
  for (const r of state.selection.ranges) tree.iterate({ from: r.from, to: r.to, enter(node) {
    if (/^(FencedCode|CodeBlock|InlineCode)$/.test(node.name)) code = true;
  } });
  return code;
}

function insertText(view: EditorView, text: string) {
  if (view.state.readOnly) return;
  view.dispatch(view.state.replaceSelection(text), {
    userEvent: "input.paste", scrollIntoView: true, annotations: isolateHistory.of("full"),
  });
}

function insertRich(view: EditorView, html: string, plain: string): boolean {
  if (!html || !view.state.facet(autoConvertHTML) || protectedSelection(view)) return false;
  const markdown = htmlToMarkdown(html);
  if (markdown == null || markdown === plain) return false;
  insertText(view, markdown);
  return true;
}

function insertUrl(view: EditorView, text: string): boolean {
  if (/^(?:https?:\/\/|mailto:|xmpp:|www\.)\S+$/i.test(text) && view.state.selection.ranges.some(r => !r.empty) && !protectedSelection(view)) {
    const url = /^www\./i.test(text) ? "https://" + text : text;
    view.dispatch(view.state.changeByRange(r => {
      const insert = r.empty ? url : `[${view.state.sliceDoc(r.from, r.to)}](${url})`;
      // Over a selection the whole link stays selected, as in Obsidian. A bare URL leaves the caret after it.
      const range = r.empty ? EditorSelection.cursor(r.from + insert.length) : EditorSelection.range(r.from, r.from + insert.length);
      return { changes: { from: r.from, to: r.to, insert }, range };
    }), { userEvent: "input.paste", scrollIntoView: true, annotations: isolateHistory.of("full") });
    return true;
  }
  return false;
}

/** Whether copied HTML is an image and nothing to read ("Copy image" in a browser). */
const onlyImage = (html: string) => {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  return !!body.querySelector("img") && !body.textContent?.trim();
};

/** One paste handler, shared by native keyboard and context-menu paste. */
export const clipboard = [
  heldRanges,
  keymap.of([{ key: "Mod-Shift-v", run: view => { void paste(view, true); return true; } }]),
  EditorView.domEventHandlers({
    paste(event, view) {
      if (view.state.readOnly) return true;
      const data = event.clipboardData;
      // No clipboard data is the same as an empty event: neither a file nor text.
      if (!data) { void pasteImageFallback(view, null); return true; }
      const text = data.getData("text/plain");
      const html = data.getData("text/html");
      const files = clipboardFiles(data);
      // A file that arrives with text stays a plain paste, as before: CodeMirror
      // inserts the text and the HTML converter does not run. A file or image
      // with no text is saved as an attachment.
      // An image copied in a web page comes with an HTML <img> and no text: that is the image,
      // saved as Obsidian saves it (S1208 TE; it pasted nothing).
      if (files.length && (text || (html && !(files.every(isClipboardImage) && onlyImage(html))))) return false;
      if (files.length) {
        void savePaste(view, files);
        return true;
      }
      // No file and no text. An image type still tries the page clipboard first;
      // an empty event (WebKitGTK) goes straight to the native read.
      if (!text && !html) {
        if ([...data.types].includes(URI_LIST)) void pasteCopiedFiles(view);
        else void pasteImageFallback(view, data);
        return true;
      }
      if (insertRich(view, html, text)) return true;
      if (insertUrl(view, text)) return true;
      return false; // CodeMirror retains its ordinary, linewise and multi-cursor paste.
    },
    dragover(event, view) {
      const types = event.dataTransfer?.types;
      // WebKitGTK says "Files" for no drag: files from a file manager are a uri-list (outsideFiles.ts).
      if (!types || ![...types].some((type) => type === "Files" || type === URI_LIST)) return false;
      event.dataTransfer!.dropEffect = view.state.readOnly ? "none" : "copy";
      return true;
    },
    drop(event, view) {
      return !!event.dataTransfer && dropInNote(view, event.dataTransfer, event.clientX, event.clientY);
    },
  }),
];
