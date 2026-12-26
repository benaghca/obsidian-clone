// Where a PDF opens, and what its viewer and the page say to each other. The frames themselves are made in
// pdfFrame.ts, which the offline audit holds to the few statements it knows.

/** What a link or embed says after a PDF's name: "#page=5", "#page=2&height=300". */
export function pdfPlace(target: string): { page?: number; height?: number } {
  const hash = target.indexOf("#");
  const number = (key: string) => {
    const m = hash < 0 ? null : new RegExp(`[#&]${key}=(\\d{1,6})(?:&|$)`).exec(target.slice(hash));
    return Number(m?.[1]) || undefined;
  };
  return { page: number("page"), height: number("height") };
}

/** A PDF blob's URL at a page of it, for `showPdf`. */
export const pdfAt = (url: string, page?: number) => (page ? `${url}#page=${page}` : url);

/** Only `showPdf` points a frame at a blob; a web page's frame has its http(s) address. */
const isPdfFrame = (frame: HTMLIFrameElement) => frame.src.startsWith("blob:");

/** The PDF frame of this page that `source` (a window in it, or in a frame of it) belongs to. */
function frameOf(source: MessageEventSource | null): HTMLIFrameElement | null {
  const frames = [...document.querySelectorAll("iframe")].filter(isPdfFrame);
  for (let win = source as Window | null, up = 0; win && up < 3; win = win.parent, up++) {
    const frame = frames.find((f) => f.contentWindow === win);
    if (frame) return frame;
  }
  return null;
}

/**
 * A page hears nothing of what is typed in a frame, so with the keyboard in a PDF no hotkey worked: Ctrl+O,
 * Ctrl+P, Ctrl+W, Ctrl+Tab. WebKit's viewer now hands on the presses that are not its own (the backend's
 * PDF_FRAME_SCRIPT, in lockdown.rs), and they run as if pressed on the frame. Only a PDF frame of this page is
 * listened to, never a web page's. The viewer also asks here for the page to open at, which WebKit does not tell it.
 */
export function listenToPdfFrames() {
  // A press in the frame does not reach its pane either: the pane becomes the active one, so a hotkey is meant for it.
  const focused = (frame: Element | null) => frame?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  window.addEventListener("blur", () => setTimeout(() => {
    const frame = document.activeElement;
    if (frame instanceof HTMLIFrameElement && isPdfFrame(frame)) focused(frame);
  }));
  window.addEventListener("message", (e) => {
    const data = e.data as { groveKey?: KeyboardEventInit; groveAsks?: string } | null;
    const frame = data?.groveKey || data?.groveAsks ? frameOf(e.source) : null;
    if (!frame) return;
    // The viewer, opening: at the page the frame was pointed at (`pdfAt`), if any.
    const place = frame.src.split("#")[1];
    if (data!.groveAsks === "place" && place) (e.source as Window).postMessage({ grovePlace: place }, "*");
    const press = data!.groveKey;
    if (!press) return;
    const { key, code, ctrlKey, metaKey, altKey, shiftKey, repeat } = press;
    focused(frame);
    frame.dispatchEvent(new KeyboardEvent("keydown", { key, code, ctrlKey, metaKey, altKey, shiftKey, repeat, bubbles: true, cancelable: true }));
  });
}
