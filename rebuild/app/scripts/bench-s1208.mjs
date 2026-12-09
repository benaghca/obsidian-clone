#!/usr/bin/env node
// S1208 feel survey in headless Chromium on the mock's synthetic vault. Real
// input (CDP key and mouse events) where a user would act; frames, long tasks
// (>50 ms) and Event Timing (>16 ms) for each. Not part of npm test.
//
//   node scripts/bench-s1208.mjs [n] [only,comma,separated]
//
// Sections: switch, switcher, search, typing, graph, canvas, base.
// Search runs on the page in the mock (Rust does it in the app), so its
// numbers include the mock's own search cost.
import { sleep, withBrowser } from "./browser.mjs";

const n = Number(process.argv[2] ?? 5000);
const only = process.argv[3]?.split(",");
const want = (name) => !only || only.includes(name);

await withBrowser(async ({ send, evaluate, run, press, chord, click, move }) => {
  const base = await evaluate("location.origin + location.pathname");
  await send("Page.navigate", { url: `${base}?synthetic=${n}` });
  await sleep(300);
  for (let i = 0; i < 900 && !(await evaluate("!!window.ws?.active.path && ws.vault.notes.length > 1000").catch(() => false)); i++) await sleep(100);
  for (let i = 0; i < 900 && !(await evaluate("Object.keys(ws.vault.links.outgoing).length > 1000").catch(() => false)); i++) await sleep(200);
  await run(async () => {
    const { api } = await import("/src/api.ts");
    const links = JSON.stringify(ws.vault.links);
    const back = {};
    for (const [from, tos] of Object.entries(ws.vault.links.outgoing)) for (const to of tos) (back[to] ??= []).push({ from, line: 1, text: "" });
    api.linkIndex = async () => JSON.parse(links);
    api.backlinks = async (paths) => JSON.parse(JSON.stringify(Object.fromEntries(paths.filter((p) => back[p]).map((p) => [p, back[p]]))));
  });
  await sleep(500);
  await run(() => {
    const p = (window.__perf = { long: [], events: [], frames: [], observers: [] });
    const longObs = new PerformanceObserver((l) => l.getEntries().forEach((e) => p.long.push(e.duration)));
    longObs.observe({ type: "longtask" });
    const eventObs = new PerformanceObserver((l) => l.getEntries().forEach((e) => p.events.push({ name: e.name, d: e.duration })));
    eventObs.observe({ type: "event", durationThreshold: 16 });
    p.observers = [() => longObs.takeRecords().forEach((e) => p.long.push(e.duration)), () => eventObs.takeRecords().forEach((e) => p.events.push({ name: e.name, d: e.duration }))];
    const loop = (t) => { p.frames.push(t); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  });
  const reset = () => run(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const p = window.__perf;
    for (const flush of p.observers) flush();
    p.long = []; p.events = []; p.frames = [];
  });
  const take = () => run(async () => {
    await new Promise((r) => requestAnimationFrame(r));
    const p = window.__perf;
    for (const flush of p.observers) flush();
    const gaps = p.frames.slice(1).map((t, i) => t - p.frames[i]).sort((a, b) => a - b);
    const pick = (q) => Number((gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * q))] ?? 0).toFixed(1));
    return {
      frames: gaps.length, p95: pick(0.95), max: pick(1), over20: gaps.filter((g) => g > 20).length,
      long: p.long.map(Math.round), event_max: Math.round(Math.max(0, ...p.events.map((e) => e.d))),
      slow: [...new Set(p.events.filter((e) => e.d > 16).map((e) => `${e.name}:${Math.round(e.d)}`))].slice(0, 6),
    };
  });
  const typeText = async (text, gap) => {
    for (const ch of text) {
      if (ch === "\n") await press("Enter");
      else {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
      }
      await sleep(gap);
    }
  };
  const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
  const drag = async (x, y, dx, dy, steps = 30, gap = 16) => {
    await move({ x, y });
    await mouse("mousePressed", x, y, { buttons: 1 });
    for (let i = 1; i <= steps; i++) { await mouse("mouseMoved", x + (dx * i) / steps, y + (dy * i) / steps, { buttons: 1 }); await sleep(gap); }
    await mouse("mouseReleased", x + dx, y + dy, { buttons: 0 });
  };
  const wheel = async (x, y, deltaY, count = 12, gap = 30, modifiers = 0) => {
    for (let i = 0; i < count; i++) { await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY, modifiers }); await sleep(gap); }
  };
  const out = { n };
  // Arm before a key: resolves with ms from that key's keydown to the first frame where
  // \`ready(arg)\` holds (-1 after 3 s). \`ready\` runs in the page.
  const arm = (ready, arg) => run((src, arg) => {
    const ok = (0, eval)(src);
    window.__ready = new Promise((resolve) => {
      let start;
      addEventListener("keydown", () => { start ??= performance.now(); }, { capture: true, once: true });
      const tick = () => {
        if (start !== undefined && ok(arg)) resolve(Math.round(performance.now() - start));
        else if (start !== undefined && performance.now() - start > 3000) resolve(-1);
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }, String(ready), arg);
  const key1 = async (ch) => { await send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch }); };
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const timed = async (fn, ...args) => run(async (src, args) => {
    const fn = (0, eval)(src);
    await new Promise((r) => requestAnimationFrame(r));
    const t = performance.now();
    await fn(...args);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Math.round(performance.now() - t);
  }, String(fn), args);

  if (want("switch")) {
    // Cold: notes never opened in this page. Warm: the same notes again.
    const paths = await evaluate("ws.vault.notes.filter((_, i) => i % 991 === 7).slice(0, 8).map(n => n.path)");
    await reset();
    const cold = [];
    for (const p of paths) { cold.push(await timed((p) => ws.open(p), p)); await sleep(120); }
    out.switch_cold = { ms: cold, ...(await take()) };
    await reset();
    const warm = [];
    for (const p of paths) { warm.push(await timed((p) => ws.open(p), p)); await sleep(120); }
    out.switch_warm = { ms: warm, ...(await take()) };
    // Real input: click links in the file tree is covered by feel; here Ctrl+Tab style tab switch via the back command.
  }

  if (want("switcher")) {
    // Per key: keydown to the first frame whose list was rebuilt for the new query with an
    // existing note on top (not the "Enter to create" row). The query names a note both
    // the 5k and 20k synthetic vaults have (index 4), which must end up first.
    const query = "river signal 4";
    const trial = async () => {
      await reset();
      await chord("o");
      await sleep(150);
      const results = [];
      let typed = "";
      for (const ch of query) {
        typed += ch;
        await run(() => { window.__top = document.querySelector(".prompt-results .suggestion-item"); });
        await arm((q) => {
          const top = document.querySelector(".prompt-results .suggestion-item");
          return document.querySelector(".prompt-input")?.value === q && !!top && top !== window.__top && !top.querySelector(".suggestion-action") && !!top.querySelector(".suggestion-title")?.textContent;
        }, typed);
        await key1(ch);
        results.push(await evaluate("window.__ready"));
        await sleep(110);
      }
      await sleep(300);
      const top = await evaluate("document.querySelector('.prompt-results .suggestion-item .suggestion-title')?.textContent");
      if (top !== query || results.includes(-1)) throw new Error(`switcher: expected "${query}" on top with every key ready, got ${JSON.stringify({ top, results })}`);
      const r = { query, top, results_ms: results, results_max: Math.max(...results), results_median: median(results), ...(await take()) };
      await press("Escape");
      await sleep(200);
      return r;
    };
    await trial();
    out.switcher = [await trial(), await trial()];
  }

  if (want("search")) {
    await run(() => window.grove.run("global-search:open"));
    await sleep(400);
    const trial = async (q) => {
      await click(".search-view .search-input");
      await chord("a"); await press("Backspace"); await sleep(300);
      await reset();
      // Results time: last keydown to the last change of the results pane (stable for 600 ms).
      await run(() => {
        const s = (window.__search = { key: 0, change: 0 });
        s.keys = (e) => { s.key = performance.now(); };
        addEventListener("keydown", s.keys, { capture: true });
        s.obs = new MutationObserver(() => { s.change = performance.now(); });
        s.obs.observe(document.querySelector(".search-view"), { childList: true, subtree: true, characterData: true });
      });
      await typeText(q, 110);
      const settled = await run(async () => {
        const s = window.__search;
        while (performance.now() - Math.max(s.key, s.change) < 600) await new Promise((r) => setTimeout(r, 20));
        s.obs.disconnect(); removeEventListener("keydown", s.keys, { capture: true });
        return { results_ms: Math.round(Math.max(0, s.change - s.key)), count: document.querySelector(".search-view .search-results-result-count")?.textContent ?? "" };
      });
      const r = await take();
      return { q, ...settled, ...r };
    };
    await trial("river");
    out.search = [await trial("river stone"), await trial("garden 12")];
  }

  if (want("typing")) {
    // A 5,000-line note with inline and display math and footnotes.
    const lines = [];
    for (let i = 0; i < 5000; i++) {
      if (i % 50 === 0) lines.push(`## Section ${i / 50}`);
      else if (i % 37 === 0) lines.push("$$", `\\int_0^${i} x^2 \\, dx = \\frac{${i}^3}{3}`, "$$");
      else if (i % 23 === 0) lines.push(`[^f${i}]: Footnote ${i} with $a_${i}$ math.`);
      else lines.push(`Line ${i} has inline $e^{i\\pi} + ${i} = 0$ math and a note[^f${i - (i % 23)}] and [[river stone ${i}]].`);
    }
    out.long_note_lines = lines.length;
    await run(async (text) => {
      const { api } = await import("/src/api.ts");
      await api.createNote("Long math.md", text);
      await ws.vault.refreshFiles();
    }, lines.join("\n") + "\n");
    await reset();
    out.long_open_ms = await timed(() => ws.open("Long math.md"));
    out.long_open = await take();
    // Middle of the note, real click then keys.
    await run(() => { const v = ws.view; const line = v.state.doc.line(2600); v.dispatch({ selection: { anchor: line.to }, effects: v.constructor.scrollIntoView(line.to, { y: "center" }) }); v.focus(); });
    await sleep(600);
    await typeText(" x", 40); await press("Backspace"); await press("Backspace");
    await sleep(1500);
    await reset();
    await typeText(" typing $y^2$ in the middle[^f2599] of a long note\nand a new line", 40);
    await sleep(1800);
    out.long_typing = await take();
    // Scroll through it.
    await reset();
    await wheel(640, 500, 400, 30, 30);
    await sleep(500);
    out.long_scroll = await take();
    await run(() => { ws.view.dispatch({ selection: { anchor: 0 } }); });
    await reset();
    await typeText("start ", 40);
    await sleep(1800);
    out.long_typing_top = await take();
  }

  if (want("graph")) {
    await reset();
    await chord("g");
    await sleep(4000);
    out.graph_open = await take();
    const c = await run(() => { const r = document.querySelector(".graph-view canvas").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; });
    // Pan from an empty corner.
    await reset();
    await drag(c.x - c.w * 0.45, c.y - c.h * 0.45, 300, 200, 40);
    await sleep(300);
    out.graph_pan = await take();
    await reset();
    await wheel(c.x, c.y, -120, 15, 30);
    await wheel(c.x, c.y, 120, 15, 30);
    await sleep(300);
    out.graph_zoom = await take();
    const hit = await evaluate("window.__graphProbe?.()?.node ?? null");
    if (hit) {
      await reset();
      await drag(hit[0], hit[1], 120, 80, 40);
      await sleep(600);
      out.graph_drag = await take();
    }
    await chord("w");
    await sleep(300);
  }

  if (want("canvas")) {
    await run(async () => {
      const { api } = await import("/src/api.ts");
      await api.createNote("Lazy.md", "# Shared note\noriginal");
      const src = JSON.stringify({ nodes: Array.from({ length: 3000 }, (_, i) => ({ id: `n${i}`, type: i % 5 ? "text" : "file", ...(i % 5 ? { text: `## Card ${i}\n**body** [[Welcome]]` } : { file: "Lazy.md" }), x: (i % 60) * 280, y: Math.floor(i / 60) * 190, width: 250, height: 160 })), edges: Array.from({ length: 4000 }, (_, i) => ({ id: `e${i}`, fromNode: `n${i % 3000}`, toNode: `n${(i * 7 + 1) % 3000}`, color: String((i % 6) + 1), label: i % 25 === 0 ? "edge" : undefined })) });
      await api.createNote("Big.canvas", src);
      await ws.vault.refreshFiles();
    });
    const settle = async () => { for (let i = 0; i < 600 && !(await evaluate("window.__canvasProbe?.().pending === 0 && window.__canvasProbe?.().built")); i++) await sleep(15); };
    await reset();
    // Shells: every card on the page. Settled: no canvas work left (bodies, edge batches).
    const t = Date.now();
    const shown = run(async () => {
      const t0 = performance.now();
      void ws.open("Big.canvas");
      while (document.querySelectorAll(".canvas-node").length < 3000) await new Promise((r) => requestAnimationFrame(r));
      return Math.round(performance.now() - t0);
    });
    const shells_ms = await shown;
    await settle();
    out.canvas_open = { shells_ms, settled_ms: Date.now() - t, ...(await take()) };
    const v = await run(() => { const r = document.querySelector(".canvas-view").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    // Zoom in to content mode and out again (ctrl+wheel), then settle.
    for (const [dy, label] of [[-100, "canvas_zoom_in"], [100, "canvas_zoom_out"], [-100, "canvas_zoom_in2"]]) {
      await reset();
      await wheel(v.x, v.y, dy, 12, 30, 2);
      await sleep(500);
      await settle();
      await sleep(300);
      out[label] = await take();
    }
    await reset();
    await wheel(v.x, v.y, 120, 30, 20);
    await sleep(400); await settle();
    out.canvas_scroll = await take();
    await reset();
    await drag(v.x, v.y + 300, -400, -200, 40);
    await sleep(400); await settle();
    out.canvas_drag = await take();
  }

  if (want("base")) {
    await run(async () => {
      const { api } = await import("/src/api.ts");
      await api.createNote("Big.base", "views:\n  - type: table\n    name: All\n    order:\n      - file.name\n      - status\n      - rating\n      - file.mtime\n");
      await ws.vault.refreshFiles();
    });
    await reset();
    // Rows: ws.open to the first frame with table rows. Frames and long tasks then cover
    // the open plus a fixed 800 ms after the rows (not part of rows_ms).
    const rows_ms = await run(async () => {
      const t0 = performance.now();
      void ws.open("Big.base");
      while (document.querySelectorAll(".bases-table tbody tr").length <= 10) {
        if (performance.now() - t0 > 20000) return -1;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return Math.round(performance.now() - t0);
    });
    await sleep(800);
    out.base_open = { rows_ms, ...(await take()) };
    const box = await run(() => { const el = document.querySelector(".bases-scroll, .bases-view"); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await reset();
    await wheel(box.x, box.y, 200, 30, 20);
    await sleep(400);
    out.base_scroll = await take();
  }
  console.log(JSON.stringify(out, null, 1));
});
