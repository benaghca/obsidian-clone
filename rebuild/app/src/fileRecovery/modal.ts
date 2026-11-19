// File recovery: pick a note, compare a snapshot with the current text, then
// copy the snapshot or restore it. Escape and a click outside close it.
// Hotkeys wait while it is open.

import { api } from "../api";
import { writeClipboard } from "../editor/clipboard";
import { animateOut } from "../motion";
import { settings } from "../settings/store";
import { h, keyButton } from "../shell/dom";
import { icon } from "../shell/icons";
import { notice } from "../shell/notice";
import type { Workspace } from "../workspace";
import { recoveryHost } from "./host";
import {
  RECOVERY_COMPARING,
  RECOVERY_COPY,
  RECOVERY_EMPTY,
  RECOVERY_LOADING,
  RECOVERY_RESTORE,
  RECOVERY_TITLE,
  type ListedFile,
  pickFile,
  recoveryView,
} from "./model";
import { restoreSnapshot } from "./restore";

let openCount = 0;

/** Whether File recovery is open (hotkeys stand aside meanwhile). */
export const isRecoveryOpen = () => openCount > 0;

export async function openFileRecovery(ws: Workspace): Promise<void> {
  if (openCount > 0) return;
  openCount++;
  const restoreFocus = document.activeElement as HTMLElement | null;
  const status = h("p", { class: "file-recovery-status" }, RECOVERY_LOADING);
  const fileSelect = h("select", { class: "file-recovery-files", "aria-label": "File" });
  const snapList = h("div", { class: "file-recovery-snaps", role: "listbox", "aria-label": "Snapshots" });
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
    h("div", { class: "modal-content" }, status, fileSelect, h("div", { class: "file-recovery-body" }, snapList, diffHost)),
    h("div", { class: "modal-button-row" }, h("div", { class: "modal-button-container" }, copy, restore)),
  );
  const overlay = h("div", { class: "modal-container mod-dim mod-file-recovery" }, h("div", { class: "modal-bg", onclick: () => done() }), modal);
  let finished = false;
  let listed: ListedFile[] = [];
  let selected: string | null = null;
  let selectedId: number | null = null;
  let snapshotText: string | null = null;
  let currentText = "";
  let gen = 0;

  function done() {
    if (finished) return;
    finished = true;
    gen++;
    openCount--;
    void animateOut(overlay);
    restoreFocus?.focus({ preventScroll: true });
  }

  function paint() {
    const view = recoveryView({
      files: listed,
      active: ws.active.path,
      exists: (path) => ws.vault.files.some((file) => file.path === path && !file.is_dir),
      snapshotText,
      currentText,
      selected,
      selectedId,
    });
    status.textContent = view.empty ?? (view.tooBig ? view.tooBig : view.header);
    fileSelect.replaceChildren(
      ...view.files.map((file) => h("option", { value: file.path }, file.label)),
    );
    if (view.selected) fileSelect.value = view.selected;
    fileSelect.hidden = view.files.length === 0;
    snapList.replaceChildren(
      ...view.snapshots.map((snap) => {
        const row = h("button", { type: "button", class: snap.id === view.selectedId ? "is-active" : "", role: "option" }, snap.label);
        row.addEventListener("click", () => {
          if (selectedId === snap.id) return;
          selectedId = snap.id;
          void loadTexts();
        });
        return row;
      }),
    );
    diffHost.replaceChildren(renderDiff(view.diff, view.tooBig));
    const ready = view.selectedId !== null && snapshotText !== null;
    copy.disabled = !ready;
    restore.disabled = !ready;
  }

  async function currentOf(path: string): Promise<string> {
    const doc = ws.editors.doc(path);
    if (doc) return doc.toString();
    try {
      return await api.readNote(path);
    } catch {
      return "";
    }
  }

  async function loadTexts() {
    const mine = ++gen;
    if (!selected) {
      snapshotText = null;
      currentText = "";
      paint();
      return;
    }
    const file = listed.find((item) => item.path === selected);
    const snaps = [...(file?.snapshots ?? [])].sort((a, b) => b.id - a.id);
    if (selectedId === null || !snaps.some((snap) => snap.id === selectedId)) selectedId = snaps[0]?.id ?? null;
    status.textContent = RECOVERY_LOADING;
    try {
      const [current, text] = await Promise.all([
        currentOf(selected),
        selectedId === null ? Promise.resolve(null) : api.readSnapshot(selected, selectedId),
      ]);
      if (mine !== gen || finished) return;
      currentText = current;
      snapshotText = text;
    } catch (err) {
      if (mine !== gen || finished) return;
      snapshotText = null;
      currentText = "";
      status.textContent = `Couldn't read the snapshot. ${err}`;
      copy.disabled = true;
      restore.disabled = true;
      return;
    }
    paint();
  }

  fileSelect.addEventListener("change", () => {
    selected = fileSelect.value;
    selectedId = null;
    void loadTexts();
  });
  copy.addEventListener("click", () => {
    if (!selected || selectedId === null || snapshotText === null) return;
    writeClipboard(snapshotText);
    notice(["Copied the snapshot to the clipboard."]);
  });
  restore.addEventListener("click", () => {
    if (!selected || selectedId === null || snapshotText === null) return;
    const path = selected;
    const text = snapshotText;
    void restoreSnapshot(recoveryHost(ws), path, text)
      .then(() => {
        notice(["Restored the snapshot."]);
        done();
      })
      .catch((err) => notice([`Couldn't restore the snapshot. ${err}`]));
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
    listed = await api.listSnapshots();
    selected = pickFile(listed.map((file) => file.path), ws.active.path);
    selectedId = null;
    await loadTexts();
  } catch (err) {
    if (finished) return;
    listed = [];
    selected = null;
    snapshotText = null;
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
