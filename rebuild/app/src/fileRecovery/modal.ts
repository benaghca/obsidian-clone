// File recovery: pick a note, compare a snapshot with the current text, then
// copy the snapshot or restore it. Escape and a click outside close it.
// Hotkeys wait while it is open.

import { api, type RecoveryPage } from "../api";
import { backendRoot } from "../vaultRoot";
import { writeClipboard } from "../editor/clipboard";
import { animateOut } from "../motion";
import { settings } from "../settings/store";
import { h, keyButton } from "../shell/dom";
import { icon } from "../shell/icons";
import { notice } from "../shell/notice";
import type { Workspace } from "../workspace";
import { compareAsync } from "./diff";
import { recoveryHost } from "./host";
import {
  RECOVERY_COMPARING,
  RECOVERY_COPY,
  RECOVERY_EMPTY,
  RECOVERY_LOADING,
  RECOVERY_RESTORE,
  RECOVERY_TITLE,
  type ListedFile,
  type ListedSnap,
  pickFile,
  recoveryView,
} from "./model";
import { restoreSnapshot } from "./restore";
import { actionsReady, beginRestore, copyReady, createSession, endRestore, finishFlight, publish, selectPath, selectSnapshot, watchFlight, type RecoverySession } from "./session";

let openCount = 0;

const NOTE_PAGE = 40;
const REV_PAGE = 30;

/** Whether File recovery is open (hotkeys stand aside meanwhile). */
export const isRecoveryOpen = () => openCount > 0;

export async function openFileRecovery(ws: Workspace): Promise<void> {
  if (openCount > 0) return;
  openCount++;
  const vault = backendRoot();
  const restoreFocus = document.activeElement as HTMLElement | null;
  const status = h("p", { class: "file-recovery-status" }, RECOVERY_LOADING);
  const fileSelect = h("select", { class: "file-recovery-files", "aria-label": "File" });
  const moreFiles = h("button", { type: "button", class: "file-recovery-more" }, "Show more files");
  const snapList = h("div", { class: "file-recovery-snaps", role: "listbox", "aria-label": "Snapshots" });
  const moreSnaps = h("button", { type: "button", class: "file-recovery-more" }, "Show more snapshots");
  const diffHost = h("div", { class: "file-recovery-compare" });
  const copy = h("button", { type: "button" }, RECOVERY_COPY);
  const restore = h("button", { type: "button", class: "mod-cta" }, RECOVERY_RESTORE);
  copy.disabled = true;
  restore.disabled = true;
  const closeBtn = keyButton(icon("x", 16), "Close", () => done(), "modal-close-button");
  const modal = h(
    "div",
    { class: "modal mod-file-recovery", role: "dialog", "aria-modal": "true", "aria-label": RECOVERY_TITLE },
    h("div", { class: "modal-title" }, RECOVERY_TITLE),
    closeBtn,
    h("div", { class: "modal-content" }, status, fileSelect, moreFiles, h("div", { class: "file-recovery-body" }, snapList, diffHost), moreSnaps),
    h("div", { class: "modal-button-row" }, h("div", { class: "modal-button-container" }, copy, restore)),
  );
  const overlay = h("div", { class: "modal-container mod-dim mod-file-recovery" }, h("div", { class: "modal-bg", onclick: () => done() }), modal);
  let finished = false;
  let listed: ListedFile[] = [];
  let noteTotal = 0;
  /** How many notes the pages read so far held: where the next page starts. */
  let notesRead = 0;
  let revTotal = 0;
  let session: RecoverySession = createSession(vault);
  let diffLines: { kind: "same" | "add" | "del"; text: string }[] | null = null;
  let diffPending = false;
  let tooBig = false;
  const unwatch = watchFlight(() => {
    if (!finished) paint();
  });

  function done() {
    if (finished) return;
    unwatch();
    finished = true;
    session = selectPath(session, "", null);
    openCount--;
    void animateOut(overlay);
    restoreFocus?.focus({ preventScroll: true });
  }

  function paint() {
    const view = recoveryView({
      files: listed,
      active: ws.active.path,
      exists: (path) => ws.vault.files.some((file) => file.path === path && !file.is_dir),
      snapshotText: session.loaded?.text ?? null,
      currentText: session.loaded?.preview ?? "",
      selected: session.path,
      selectedId: session.id,
      diffLines,
      diffPending,
      tooBig,
    });
    status.textContent = view.empty ?? (view.tooBig ? view.tooBig : view.header);
    fileSelect.replaceChildren(...view.files.map((file) => h("option", { value: file.path }, file.label)));
    if (view.selected) fileSelect.value = view.selected;
    fileSelect.hidden = view.files.length === 0;
    moreFiles.hidden = notesRead >= noteTotal;
    snapList.replaceChildren(
      ...view.snapshots.map((snap) => {
        const row = h("button", { type: "button", class: snap.id === view.selectedId ? "is-active" : "", role: "option" }, snap.label);
        row.addEventListener("click", () => {
          if (session.id === snap.id) return;
          chooseSnapshot(snap.id);
        });
        return row;
      }),
    );
    const shown = listed.find((file) => file.path === session.path)?.snapshots.length ?? 0;
    moreSnaps.hidden = !session.path || shown >= revTotal;
    diffHost.replaceChildren(renderDiff(view.diff, view.tooBig));
    copy.disabled = !copyReady(session);
    restore.disabled = !actionsReady(session);
  }

  function chooseSnapshot(id: number) {
    session = selectSnapshot(session, id);
    diffLines = null;
    diffPending = false;
    tooBig = false;
    paint();
    void loadTexts();
  }

  async function currentOf(path: string): Promise<{ text: string; tooBig: boolean }> {
    const doc = ws.editors.doc(path);
    if (doc) {
      const text = doc.toString();
      if (text.length > 200_000) return { text: "", tooBig: true };
      return { text, tooBig: false };
    }
    const preview = await api.readNotePreview(vault, path, 200_000);
    if (preview.too_big) return { text: "", tooBig: true };
    return { text: preview.missing ? "" : preview.text, tooBig: false };
  }

  async function loadTexts() {
    const generation = session.generation;
    const path = session.path;
    const id = session.id;
    if (!path || id === null) {
      paint();
      return;
    }
    status.textContent = RECOVERY_LOADING;
    try {
      const [current, text] = await Promise.all([currentOf(path), api.readSnapshot(vault, path, id)]);
      if (generation !== session.generation || finished) return;
      tooBig = current.tooBig;
      session = publish(session, generation, text, current.text);
      diffLines = null;
      diffPending = !tooBig;
      paint();
      if (tooBig) return;
      const diff = await compareAsync(text, current.text);
      if (generation !== session.generation || finished) return;
      diffLines = diff;
      diffPending = false;
      if (diff === null) tooBig = true;
    } catch (err) {
      if (generation !== session.generation || finished) return;
      session = selectSnapshot(session, id);
      tooBig = false;
      diffLines = null;
      diffPending = false;
      status.textContent = `Couldn't read the snapshot. ${err}`;
      copy.disabled = true;
      restore.disabled = true;
      return;
    }
    paint();
  }

  function rememberNotes(page: RecoveryPage, append: boolean) {
    noteTotal = page.note_total;
    if (!append) listed = [];
    notesRead = page.note_offset + page.notes.length;
    for (const note of page.notes) {
      if (!listed.some((file) => file.path === note.path)) listed.push({ path: note.path, snapshots: [] });
    }
  }

  function rememberRevisions(path: string, page: RecoveryPage, append: boolean) {
    revTotal = page.revision_total;
    const snaps: ListedSnap[] = page.revisions.map((snap) => ({ id: snap.id, size: snap.size }));
    const file = listed.find((item) => item.path === path);
    if (!file) return;
    file.snapshots = append ? [...file.snapshots, ...snaps.filter((snap) => !file.snapshots.some((have) => have.id === snap.id))] : snaps;
  }

  async function loadNotes(offset: number) {
    const page = await api.listSnapshots({ vault, noteOffset: offset, noteLimit: NOTE_PAGE });
    if (finished) return;
    rememberNotes(page, offset > 0);
    if (!session.path) {
      await listActive();
      if (finished) return;
      const path = pickFile(listed.map((file) => file.path), ws.active.path);
      if (path) session = selectPath(session, path, null);
    }
    paint();
  }

  /** The open note comes first when it has snapshots but is past the first page (they go by path): the dialog opens on it. */
  async function listActive() {
    const path = ws.active.path;
    if (!path || notesRead >= noteTotal || listed.some((file) => file.path === path)) return;
    const page = await api.listSnapshots({ vault, noteOffset: 0, noteLimit: 1, path, revisionOffset: 0, revisionLimit: 1 });
    if (page.revision_total && !listed.some((file) => file.path === path)) listed.unshift({ path, snapshots: [] });
  }

  async function loadRevisions(path: string, offset: number) {
    const page = await api.listSnapshots({
      vault,
      noteOffset: 0,
      noteLimit: 1,
      path,
      revisionOffset: offset,
      revisionLimit: REV_PAGE,
    });
    if (finished || session.path !== path) return;
    rememberRevisions(path, page, offset > 0);
    const snaps = listed.find((file) => file.path === path)?.snapshots ?? [];
    if (snaps.length === 0) session = { ...session, id: null, loaded: null };
    else if (!snaps.some((snap) => snap.id === session.id)) session = selectSnapshot(session, snaps[0].id);
    paint();
    if (session.id !== null) await loadTexts();
  }

  fileSelect.addEventListener("change", () => {
    const path = fileSelect.value;
    session = selectPath(session, path, null);
    diffLines = null;
    diffPending = false;
    tooBig = false;
    revTotal = 0;
    paint();
    void loadRevisions(path, 0);
  });
  moreFiles.addEventListener("click", () => {
    void loadNotes(notesRead).catch((err) => {
      if (!finished) status.textContent = `Couldn't load snapshots. ${err}`;
    });
  });
  moreSnaps.addEventListener("click", () => {
    const path = session.path;
    if (!path) return;
    const have = listed.find((file) => file.path === path)?.snapshots.length ?? 0;
    void loadRevisions(path, have);
  });
  copy.addEventListener("click", () => {
    const loaded = session.loaded;
    if (!copyReady(session) || !loaded) return;
    writeClipboard(loaded.text);
    notice(["Copied the snapshot to the clipboard."]);
  });
  restore.addEventListener("click", () => {
    const begun = beginRestore(session);
    session = begun.session;
    if (!begun.loaded) return;
    const flight = begun.flight;
    paint();
    const loaded = begun.loaded;
    void restoreSnapshot(recoveryHost(ws, vault), loaded.path, loaded.text, loaded.preview, vault)
      .then(() => {
        notice(["Restored the snapshot."]);
        done();
      })
      .catch((err) => {
        session = endRestore(session);
        if (!finished) paint();
        notice([`Couldn't restore the snapshot. ${err}`]);
      })
      .finally(() => finishFlight(flight));
  });
  overlay.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    done();
  });

  document.body.append(overlay);
  try {
    await settings.flush();
    if (finished) return;
    await loadNotes(0);
    if (finished || !session.path) {
      paint();
      return;
    }
    await loadRevisions(session.path, 0);
  } catch (err) {
    if (finished) return;
    listed = [];
    session = createSession(vault);
    paint();
    status.textContent = `Couldn't load snapshots. ${err}`;
  }
  if (!finished) fileSelect.focus();
}

function renderDiff(lines: ReturnType<typeof recoveryView>["diff"], tooBig: string | null): HTMLElement {
  if (tooBig) return h("p", { class: "file-recovery-too-big" }, tooBig);
  if (!lines) return h("p", { class: "file-recovery-empty" }, RECOVERY_EMPTY);
  if (lines.every((line) => line.kind === "same")) {
    return h("div", { class: "file-recovery-diff" }, h("p", { class: "file-recovery-same" }, RECOVERY_COMPARING), ...lines.map(lineRow));
  }
  return h("div", { class: "file-recovery-diff" }, ...lines.map(lineRow));
}

function lineRow(line: { kind: string; text: string }): HTMLElement {
  const mark = line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ";
  return h("div", { class: `file-recovery-line is-${line.kind}` }, h("span", { class: "file-recovery-mark", "aria-hidden": "true" }, mark), line.text.length ? line.text : " ");
}
