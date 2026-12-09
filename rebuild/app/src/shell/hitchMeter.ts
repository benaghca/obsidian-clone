import { commands } from "../commands";
import { readStored } from "../storage";

/** Opt in on a dev build: localStorage.setItem('grove.dev.hitchMeter', 'true')
 * then reload, or start the dev server with VITE_GROVE_HITCH_MS=<gap ms>.
 * Works in WebKitGTK without Long Tasks/Event Timing support. With the
 * variable set it also reports each second's frames after input. The dev
 * server prints the page's console.warn, so a run of the real app can be
 * read from its terminal.
 * Logs event type/target only, never typed text or note contents.
 */
export function installHitchMeter(): () => void {
  const envGap = Number(import.meta.env.VITE_GROVE_HITCH_MS) || 0;
  if (!import.meta.env.DEV || (!envGap && readStored("grove.dev.hitchMeter", false) !== true)) return () => {};
  const limit = envGap || 50;
  const report = (data: Record<string, unknown>) => console.warn("[Grove hitch]", data);
  // This second's frames, reported when input came in during it.
  let second = { start: 0, frames: 0, over20: 0, max: 0, input: false };
  let last = "startup";
  let at = performance.now();
  let previous: number | undefined;
  let frame = 0;
  const record = (event: Event) => {
    const target = event.target instanceof Element ? event.target.tagName.toLowerCase() : "window";
    last = `${event.type} (${target})`;
    at = performance.now();
    second.input = true;
  };
  const types = ["keydown", "pointerdown", "input", "wheel", "change"];
  for (const type of types) window.addEventListener(type, record, true);
  // Capture command handlers themselves: hotkeys call cmd.run directly.
  // Wrappers exist only while this dev meter is enabled and are restored on stop.
  const wrapped = commands.all().map(command => {
    const original = command.run;
    const wrapper = () => {
      last = `command ${command.id}`;
      at = performance.now();
      second.input = true;
      return original.call(command);
    };
    command.run = wrapper;
    return () => { if (command.run === wrapper) command.run = original; };
  });
  const visibility = () => { previous = undefined; };
  document.addEventListener("visibilitychange", visibility);
  const tick = (time: number) => {
    if (!document.hidden) {
      if (previous !== undefined && time - previous > limit) {
        report({ gapMs: Math.round(time - previous), last, eventAgeMs: Math.round(performance.now() - at) });
      }
      if (envGap && previous !== undefined) {
        const gap = time - previous;
        second.frames++; second.max = Math.max(second.max, gap); if (gap > 20) second.over20++;
        if (time - second.start >= 1000) {
          if (second.input) report({ second: true, frames: second.frames, over20: second.over20, maxMs: Math.round(second.max), last });
          second = { start: time, frames: 0, over20: 0, max: 0, input: false };
        }
      }
      previous = time;
    } else previous = undefined;
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(frame);
    for (const type of types) window.removeEventListener(type, record, true);
    document.removeEventListener("visibilitychange", visibility);
    for (const restore of wrapped) restore();
  };
}
