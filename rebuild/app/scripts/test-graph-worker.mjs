#!/usr/bin/env node
// The graph's force simulation runs in a module worker. This opens the sample
// vault (not the 5k feel vault), checks that the real worker posts positions,
// that a drag pins the node under the pointer, and that hiding or closing the
// graph stops the ticks. The local graph uses the same path.
import assert from "node:assert/strict";
import { sleep, withBrowser } from "./browser.mjs";

await withBrowser(async ({ send, evaluate, run, move, point }) => {
  const note = await evaluate("ws.active.path");
  assert.ok(note, "a note is open");

  const sim = () => evaluate(`({ ticks: window.__graphSimTicks ?? 0, live: window.__graphSimLive === true, view: !!document.querySelector(".graph-view"), local: !!document.querySelector(".graph-view.mod-local"), type: ws.active.type ?? "" })`);
  const probe = () => evaluate("window.__graphProbe?.() ?? null");
  const waitFor = async (read, ok, message, ms = 5000) => {
    const start = Date.now();
    let last;
    while (Date.now() - start < ms) {
      last = await read();
      if (ok(last)) return last;
      await sleep(40);
    }
    assert.fail(`${message}: ${JSON.stringify(last)}`);
  };
  const mouse = (type, p, extra = {}) => send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1, ...extra });

  await run(() => window.grove.run("graph:open"));
  const opened = await waitFor(sim, (s) => s.view && s.ticks > 0, "graph worker posted a tick");
  assert.equal(opened.live, true, "simulation is live while the graph is open");
  const before = opened.ticks;
  await sleep(200);
  const moving = await sim();
  assert.ok(moving.ticks > before, `ticks advance while settling (${before} -> ${moving.ticks})`);

  const hit = await waitFor(probe, (p) => Array.isArray(p?.node), "a graph node is on screen");
  const [x, y] = hit.node;
  await move({ x, y });
  await mouse("mousePressed", { x, y }, { buttons: 1 });
  const x2 = x + 36;
  for (let i = 1; i <= 4; i++) {
    await mouse("mouseMoved", { x: x + (36 * i) / 4, y }, { buttons: 1 });
    await sleep(30);
  }
  const held = await probe();
  assert.ok(held?.node, "probe still sees a node while dragging");
  const [hx, hy] = held.node;
  assert.ok(Math.hypot(hx - x2, hy - y) <= 4, `dragged node stays on the pointer (${hx}, ${hy}) vs (${x2}, ${y})`);
  await mouse("mouseReleased", { x: x2, y }, { buttons: 0 });
  await sleep(50);

  // Opening the note in the graph's own tab would replace the graph. Switch
  // to the note's tab instead, so this graph is hidden and can resume.
  const cssAttr = (value) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const tab = (label) => `.workspace-tab-header[aria-label="${cssAttr(label)}"]`;
  const clickTab = async (label) => {
    const at = await point(tab(label));
    await move(at);
    await mouse("mousePressed", at);
    await mouse("mouseReleased", at);
    await sleep(80);
  };
  await clickTab(note);
  await waitFor(sim, (s) => s.type !== "graph" && s.live === false, "graph pauses when its tab is hidden");
  assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(tab("Graph view"))})`), true, "hidden graph tab stays open");
  await sleep(80);
  const paused = await sim();
  await sleep(300);
  const still = await sim();
  assert.equal(still.ticks, paused.ticks, "hidden graph does not keep ticking");
  assert.equal(still.live, false);

  await clickTab("Graph view");
  const resumed = await waitFor(sim, (s) => s.type === "graph" && s.ticks > still.ticks, "graph resumes when its tab is shown");
  assert.equal(resumed.live, true);

  await clickTab(note);
  await waitFor(sim, (s) => s.live === false, "graph pauses again");
  const closeAt = await point(`${tab("Graph view")} .workspace-tab-header-inner-close-button`);
  await move(closeAt);
  await mouse("mousePressed", closeAt);
  await mouse("mouseReleased", closeAt);
  await waitFor(
    () => evaluate(`!document.querySelector(${JSON.stringify(tab("Graph view"))})`),
    (gone) => gone === true,
    "graph tab closed",
  );
  await sleep(80);
  const closed = await sim();
  await sleep(300);
  const afterClose = await sim();
  assert.equal(afterClose.ticks, closed.ticks, "closed graph does not keep ticking");
  assert.equal(afterClose.live, false);
  assert.equal(await evaluate(`!!document.querySelector(".graph-view")`), false);

  await run(() => window.grove.run("graph:open-local"));
  const local = await waitFor(
    sim,
    (s) => s.local && s.ticks !== afterClose.ticks,
    "local graph worker posted its own ticks",
  );
  const seen = await probe();
  assert.ok(seen?.nodes >= 1, "local graph has its neighbourhood");
  await sleep(200);
  const localLater = await sim();
  assert.ok(localLater.ticks > local.ticks, "local graph keeps settling");
  assert.equal(localLater.local, true);
});
