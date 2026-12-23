// The body of a Canvas card on a PDF, audio or video file: the PDF viewer or the player, from the
// file's bytes, as an embed in a note shows it. A PDF is a page of its own, so it takes one of the
// board's frame slots (webFrames.ts) and is unloaded when it loses it; its name stands in for it.

import type { MediaKind } from "../media";
import { canPlayMedia, MEDIA_PLAY_FAIL, mediaFailText, NO_PLAYER } from "../media";
import { fileName } from "../paths";
import { createPdfFrame, showPdf } from "../pdfFrame";
import type { Workspace } from "../workspace";
import type { CanvasNode } from "./model";

interface MediaHost {
  slotted(id: string): boolean;
  ready(node: CanvasNode): void;
}

export function mediaBody(ws: Workspace, node: CanvasNode, kind: MediaKind, content: HTMLElement, host: MediaHost) {
  const path = node.file!;
  let held: ReturnType<typeof ws.embeds.media> | null = null;
  let shown: HTMLElement | null = null;
  // One subscription from the first load until the card is let go. A load never renews it: it runs
  // inside the file's own notification, which would then reach the renewed one again without end.
  let unwatch: (() => void) | undefined;

  const text = (value: string) => { content.classList.add("is-note"); content.textContent = value; };
  const drop = () => {
    if (shown instanceof HTMLMediaElement) shown.pause();
    shown?.removeAttribute("src");
    shown = null;
    held?.release();
    held = null;
  };

  function load() {
    drop();
    const mine = (held = ws.embeds.media(path));
    mine.url.then((url) => {
      if (held !== mine) return;
      if (kind === "pdf") {
        const frame = createPdfFrame(fileName(path));
        shown = frame;
        content.classList.remove("is-note");
        content.replaceChildren(frame);
        showPdf(frame, url);
      } else {
        const player = document.createElement(kind);
        player.controls = true;
        player.preload = "metadata";
        if (player instanceof HTMLVideoElement) player.playsInline = true;
        player.addEventListener("error", () => { if (shown === player) { drop(); text(MEDIA_PLAY_FAIL); } });
        shown = player;
        content.classList.remove("is-note");
        content.replaceChildren(player);
        player.src = url;
      }
      host.ready(node);
    }, (err) => {
      if (held !== mine) return;
      text(mediaFailText(err, kind));
      host.ready(node);
    });
  }

  return {
    element: content,
    frame: kind === "pdf",
    wantsFrame: () => true,
    ensure() {
      if (kind === "pdf" && !host.slotted(node.id)) { if (!content.firstChild) text(fileName(path)); return; }
      if (kind !== "pdf" && !canPlayMedia()) { text(NO_PLAYER); return; }
      if (held) return;
      unwatch ??= ws.embeds.watch(path, load);
      load();
    },
    release() {
      unwatch?.();
      unwatch = undefined;
      drop();
      content.replaceChildren();
    },
    ready: () => !!content.firstChild,
  };
}
