// S1208 SY (from SS): the page side of the day pass's probe (scripts/sh-real/probe.mjs,
// served only by scripts/sy-day/probe.config.mjs). Answers a fixed list of
// questions about the app's state, and records how long each input takes to
// show on screen. The page allows no eval, so every question is named here.
const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
const short = (s, n = 90) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const label = (el) => el ? `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}` : null;
// The active tab group's shown note editor (the group's element has mod-active).
const view = () => {
  const content = [...document.querySelectorAll('.mod-active .cm-content, .cm-content')].find((el) => shown(el) && !el.closest('.markdown-embed, .popover'));
  return content?.cmTile?.root?.view ?? null; // CodeMirror's EditorView.findFromDOM
};

// The recorder: each key or pointer press starts a wait; the first frame after
// the page's DOM changed ends it. Frame gaps over 50ms are kept as hitches.
const rec = { on: false, entries: [], hitches: [], pending: null, last: 0 };
const startWait = (e) => {
  if (!rec.on) return;
  const what = e.type === 'keydown' ? `key ${[e.ctrlKey && 'ctrl', e.shiftKey && 'shift', e.altKey && 'alt', e.key].filter(Boolean).join('+')}` : `${e.type} ${label(e.target)}`;
  rec.pending = { what, t: performance.now(), mut: null };
};
for (const type of ['keydown', 'pointerdown', 'pointerup']) window.addEventListener(type, startWait, true);
new MutationObserver(() => { if (rec.pending && rec.pending.mut === null) rec.pending.mut = performance.now(); })
  .observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
const frame = (now) => {
  if (rec.on) {
    if (rec.last && now - rec.last > 50) rec.hitches.push({ at: Math.round(rec.last), gap: Math.round(now - rec.last), after: rec.entries.at(-1)?.what ?? null });
    const p = rec.pending;
    if (p && p.mut !== null) {
      rec.entries.push({ what: p.what, dom: Math.round(p.mut - p.t), frame: Math.round(performance.now() - p.t) });
      rec.pending = null;
    }
  }
  rec.last = now;
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);

const ops = {
  // S1208 SY: the graph view's own dev probe (src/graph/probe.ts), read only.
  graph: () => { const g = window.__graphProbe?.(); return g && JSON.parse(JSON.stringify(g, (k, v) => (Array.isArray(v) && v.length > 12 ? { length: v.length, head: v.slice(0, 6) } : v))); },
  vaultLinks: () => { const o = window.ws?.vault?.links?.outgoing ?? {}; const k = Object.keys(o); return { notes: k.length, links: k.reduce((n, p) => n + (o[p]?.length ?? Object.keys(o[p] ?? {}).length), 0), sample: k.slice(0, 2).map((p) => [p, o[p]]), owed: window.ws?.vault?.linksOwed, req: window.ws?.vault?.linksRequest }; },
  graphStats: () => ({ nodes: window.__graphNodes, running: window.__graphRunning, ticks: window.__graphSimTicks, live: window.__graphSimLive }),
  ua: () => ({ ua: navigator.userAgent, vendor: navigator.vendor }),
  // S1208 SY: who sets the DOM selection (Selection methods, with callers) and the mouse events around it.
  sellog: (cmd) => {
    const t = (window.__suSel ??= { on: false, log: [] });
    const inCell = (n) => !!(n && (n.nodeType === 1 ? n : n.parentElement)?.closest('.cm-table-cell'));
    const where = (n, o) => n ? `${label(n.nodeType === 1 ? n : n.parentElement).slice(0, 40)}${inCell(n) ? '[cell]' : ''}@${o}` : 'null';
    if (!t.patched) {
      t.patched = true;
      for (const m of ['collapse', 'setBaseAndExtent', 'addRange', 'removeAllRanges', 'extend', 'setPosition', 'selectAllChildren']) {
        const f = Selection.prototype[m];
        Selection.prototype[m] = function (...a) { if (t.on) t.log.push([m, where(a[0]?.startContainer ?? a[0], a[0]?.startOffset ?? a[1]), (new Error().stack ?? '').split('\n').slice(1, 6).map((l) => l.replace(/https?:\/\/[^/]+/, '').replace(/\?[^:]*/, '').slice(0, 90)).join(' < ')]); return f.apply(this, a); };
      }
      document.addEventListener('selectionchange', () => { if (t.on) { const s = document.getSelection(); t.log.push(['selectionchange', where(s.anchorNode, s.anchorOffset), label(document.activeElement).slice(0, 40)]); } });
      for (const type of ['mousedown', 'mouseup', 'click']) window.addEventListener(type, (e) => { if (t.on) setTimeout(() => t.log.push([type, label(e.target).slice(0, 40), 'prevented=' + e.defaultPrevented]), 0); }, true);
    }
    if (cmd === 'start') { t.on = true; t.log = []; }
    if (cmd === 'stop') t.on = false;
    return t.log;
  },
  // S1208 SY: where the keyboard and the DOM selection are, and the open table cell's editor.
  cellsel: () => {
    const sel = document.getSelection();
    const where = (n) => n ? `${label(n.nodeType === 1 ? n : n.parentElement)}${n.closest?.('.cm-table-cell') || n.parentElement?.closest('.cm-table-cell') ? ' [in cell]' : ''}` : null;
    const cell = document.querySelector('.cm-table-cell');
    const iv = cell?.querySelector('.cm-content')?.cmTile?.root?.view ?? null;
    const v = view();
    return { active: label(document.activeElement), activeInCell: !!document.activeElement?.closest('.cm-table-cell'), anchor: where(sel?.anchorNode), offset: sel?.anchorOffset, focus: where(sel?.focusNode), cellOpen: !!cell, cellConnected: !!cell?.isConnected, cellHasFocus: iv?.hasFocus ?? null, cellDoc: iv?.state.doc.toString() ?? null, cellSel: iv ? iv.state.selection.main.head : null, mainHasFocus: v?.hasFocus ?? null, cellEditable: cell?.querySelector('.cm-content')?.contentEditable ?? null };
  },
  state: () => {
    const ws = window.ws, a = ws?.active;
    return {
      path: a?.path ?? null, mode: a?.mode ?? null, type: a?.type ?? null, viewFile: a?.viewFile ?? null,
      groups: ws?.groups().map((g) => ({ tabs: g.tabs.map((t) => t.path ?? t.type ?? '(empty)'), active: g.tabs.indexOf(g.active) })),
      title: document.title,
      focus: label(document.activeElement),
      modal: label(document.querySelector('.modal')),
      menu: !!document.querySelector('.menu'),
      prompt: short(document.querySelector('.prompt-input')?.value ?? null),
      notices: [...document.querySelectorAll('.notice')].map((n) => short(n.textContent, 160)),
      size: [innerWidth, innerHeight],
    };
  },
  // Visible elements matching a selector: text and box, for picking click targets.
  q: (sel, n = 40) => [...document.querySelectorAll(sel)].filter(shown).slice(0, n).map((el) => ({ text: short(el.textContent), ...rect(el) })),
  text: (sel) => { const el = document.querySelector(sel); return el ? el.textContent : null; },
  html: (sel, n = 4000) => { const el = document.querySelector(sel); return el ? el.outerHTML.slice(0, n) : null; },
  style: (sel, ...props) => { const el = document.querySelector(sel); if (!el) return null; const cs = getComputedStyle(el); return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)])); },
  scroll: (sel) => { document.querySelector(sel)?.scrollIntoView({ block: 'center' }); return true; },
  // The active editor: its text, selection and the caret's line.
  doc: () => {
    const v = view();
    if (!v) return null;
    const s = v.state, sel = s.selection.main, line = s.doc.lineAt(sel.head);
    return { length: s.doc.length, text: s.doc.toString(), head: sel.head, anchor: sel.anchor, line: line.number, lineText: line.text, focus: v.hasFocus };
  },
  // The box of a document position in the active editor, for clicking at it.
  coords: (pos) => { const v = view(); const c = v?.coordsAtPos(pos); return c && { x: Math.round(c.left), y: Math.round((c.top + c.bottom) / 2) }; },
  props: (sel) => { const el = document.querySelector(sel); return el && Object.keys(el).concat(Object.getOwnPropertyNames(el)).filter((k, i, a) => a.indexOf(k) === i); },
  // Whether the app's KaTeX loaded (the app's own module instance), and the error if not.
  math: async () => {
    const m = await import('/src/editor/math.ts');
    let error = null;
    try { await import('katex'); } catch (e) { error = String(e); }
    return { ready: m.mathReady(), bareImport: error };
  },
  imp: async (url) => { try { const m = await import(url); return Object.keys(m).slice(0, 10); } catch (e) { return 'error: ' + String(e); } },
  // The innermost shown element under sel whose text has the given words, as HTML.
  find: (sel, words, n = 1500) => {
    const all = [...document.querySelectorAll(sel)].filter((el) => shown(el) && el.textContent.includes(words));
    const inner = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
    return inner.slice(0, 3).map((el) => ({ ...rect(el), html: el.outerHTML.slice(0, n) }));
  },
  // Scroll offsets of the shown scrollers (the note's own scroller first).
  scrollers: () => [...document.querySelectorAll('.cm-scroller, .markdown-reading-view, .view-content, .workspace-leaf-content *')]
    .filter((el) => shown(el) && el.scrollHeight > el.clientHeight + 4 && getComputedStyle(el).overflowY !== 'visible' && getComputedStyle(el).overflowY !== 'hidden')
    .slice(0, 8).map((el) => ({ el: label(el).slice(0, 60), top: Math.round(el.scrollTop), height: el.scrollHeight, ...rect(el) })),
  // Who scrolls a note: stacks of scrollTop writes and scroll calls on .view-content / .cm-scroller.
  trace: (cmd) => {
    const t = (window.__skTrace ??= { on: false, log: [] });
    if (!t.patched) {
      t.patched = true;
      const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
      const note = (el, what, v) => {
        if (t.on && el.matches?.('.view-content, .cm-scroller')) t.log.push({ what, v: Math.round(Number(v)), before: Math.round(desc.get.call(el)), at: Math.round(performance.now()), stack: (new Error().stack ?? '').split('\n').slice(2, 12).map((l) => l.replace(/https?:\/\/[^/]+/, '').slice(0, 140)) });
      };
      Object.defineProperty(Element.prototype, 'scrollTop', { ...desc, set(v) { note(this, 'scrollTop=', v); desc.set.call(this, v); } });
      for (const m of ['scrollTo', 'scrollBy']) { const f = Element.prototype[m]; Element.prototype[m] = function (...a) { note(this, m, JSON.stringify(a)); return f.apply(this, a); }; }
      const call = (what, el, a) => { if (t.on) t.log.push({ what: `${what} ${label(el).slice(0, 50)} ${JSON.stringify(a ?? null)}`, at: Math.round(performance.now()), stack: (new Error().stack ?? '').split('\n').slice(2, 12).map((l) => l.replace(/https?:\/\/[^/]+/, '').slice(0, 140)) }); };
      const focus = HTMLElement.prototype.focus; HTMLElement.prototype.focus = function (o) { call('focus', this, o); return focus.call(this, o); };
      const into = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (o) { call('scrollIntoView', this, o); return into.call(this, o); };
      document.addEventListener('scroll', (e) => { if (t.on && e.target.matches?.('.view-content, .cm-scroller')) t.log.push({ what: 'scroll event', v: Math.round(e.target.scrollTop), at: Math.round(performance.now()) }); }, true);
    }
    if (cmd === 'start') { t.on = true; t.log = []; }
    if (cmd === 'stop') t.on = false;
    return t.log;
  },
  // Focus the shown note's content from the top: where does its scroller end up?
  focusTest: async (prevent) => {
    const content = [...document.querySelectorAll('.mod-active .cm-content')].find(shown);
    const scroller = content.closest('.view-content');
    document.activeElement?.blur();
    scroller.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 100));
    const editable = content.contentEditable;
    content.focus(prevent === 'none' ? undefined : { preventScroll: prevent === 'yes' });
    const now = scroller.scrollTop;
    await new Promise((r) => setTimeout(r, 300));
    return { editable, now, later: scroller.scrollTop, focused: document.activeElement === content };
  },
  rec: (cmd) => {
    if (cmd === 'start') Object.assign(rec, { on: true, entries: [], hitches: [], pending: null, last: 0 });
    if (cmd === 'stop') rec.on = false;
    return { entries: rec.entries, hitches: rec.hitches };
  },
  // S1208 SS: focus moves and modals coming and going, with times (ms since start).
  flog: (cmd) => {
    const f = (window.__ssFlog ??= { on: false, t0: 0, log: [] });
    if (cmd === 'start' && !f.on) {
      Object.assign(f, { on: true, t0: performance.now(), log: [] });
      const at = () => Math.round(performance.now() - f.t0);
      f.focus = (e) => f.on && f.log.push([at(), 'focus', label(e.target)]);
      f.key = (e) => f.on && f.log.push([at(), 'key', e.key, label(document.activeElement)]);
      document.addEventListener('focusin', f.focus, true);
      window.addEventListener('keydown', f.key, true);
      f.mo = new MutationObserver((ms) => { for (const m of ms) { for (const n of m.addedNodes) if (n.classList?.contains('modal-container')) f.log.push([at(), 'modal+']); for (const n of m.removedNodes) if (n.classList?.contains('modal-container')) f.log.push([at(), 'modal-']); } });
      f.mo.observe(document.body, { childList: true });
    }
    if (cmd === 'stop' && f.on) {
      f.on = false;
      document.removeEventListener('focusin', f.focus, true);
      window.removeEventListener('keydown', f.key, true);
      f.mo.disconnect();
    }
    return f.log;
  },
};
(async () => {
  for (;;) {
    try {
      const q = await (await fetch('/__sh/next')).json();
      if (!q.id) continue;
      let value = null, error = null;
      try { value = await ops[q.op](...q.args); } catch (e) { error = String(e); }
      await fetch('/__sh/result', { method: 'POST', body: JSON.stringify({ id: q.id, value, error }) });
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
})();
