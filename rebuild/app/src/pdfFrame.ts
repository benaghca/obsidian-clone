// The one place a PDF iframe is made. The PDF view and PDF embeds both call this, and the offline
// audit allows no other file but this and webEmbed.ts to create a frame.
// The frame is not sandboxed (WebKit's PDF viewer needs its own scripts). It is safe because the
// caller attaches it only after the bytes loaded, and `showPdf` navigates it to a `blob:` URL only.

export function createPdfFrame(title = ""): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  if (title) frame.title = title;
  return frame;
}

/** Point the frame at a PDF blob. Anything that is not a `blob:` URL is refused. */
export function showPdf(frame: HTMLIFrameElement, url: string) {
  if (!url.startsWith("blob:")) throw new Error("a PDF frame shows a blob: URL only");
  frame.src = url;
}
