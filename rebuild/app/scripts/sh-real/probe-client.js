// S1208 SH: the page side of scripts/sh-real/probe.mjs. Answers a fixed list of questions.
const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
const ops = {
  info: () => ({ width: innerWidth, height: innerHeight, settings: !!document.querySelector('.modal.mod-settings'), focus: document.activeElement?.className ?? null }),
  rect: (sel, closest) => { let el = document.querySelector(sel); if (el && closest) el = el.closest(closest); return el && el.offsetParent ? rect(el) : null; },
  scroll: (sel) => { document.querySelector(sel)?.scrollIntoView({ block: 'center' }); return true; },
  select: (sel) => { const el = document.querySelector(sel); return el && { value: el.value, label: el.selectedOptions[0]?.textContent ?? null, options: [...el.options].map((o) => o.textContent) }; },
  // A control's own width: a hidden copy beside it, out of the flow (a select's fits its longest option).
  natural: (sel) => {
    const el = document.querySelector(sel);
    const copy = el.cloneNode(true);
    Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0' });
    el.parentElement.append(copy);
    const w = copy.getBoundingClientRect().width;
    copy.remove();
    return w;
  },
  zoom: async (level) => { const { settings } = await import('/src/settings/store.ts'); await settings.set('appearance.json', 'zoomLevel', level); return level; },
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
