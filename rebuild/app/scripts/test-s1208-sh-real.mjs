// S1208 SH: the settings dropdown's open native list, in the real app (WebKitGTK).
//
//   GROVE_DEV_BIN=/path/to/debug/grove node scripts/test-s1208-sh-real.mjs
//
// Headless Chromium draws a <select>'s list in a popup widget that CDP input
// does not reach, so this check runs the real app, a dev-URL debug build that
// loads http://localhost:1420, inside a private headless sway. It opens the
// "Embedded web pages" dropdown with a real pointer click, finds the open list
// on screen (grim, before/after), checks it lies within the card's left and
// right edges, clicks an option with the pointer, and reads the choice back
// from the page and from the vault's .grove/app.json. It does this at 1600px,
// at 720px (the window's minimum width), and at 720px with zoom 3 (the most
// Grove allows).
//
// Everything lives under /tmp/grove-s1208-sh-real-*: the run dir (sway's
// socket), the app's config, data and cache, the vault and the screenshots.
// The app, grim and the input driver (scripts/ra-day/vinput.py) only see that
// socket, with GDK_BACKEND=wayland and DISPLAY unset. All of it is stopped at
// the end. Needs sway, grim, xkbcli and python3; port 1420 must be free.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const APP = fileURLToPath(new URL('../', import.meta.url));
const BIN = process.env.GROVE_DEV_BIN;
const PREFIX = '/tmp/grove-s1208-sh-real-';
const RUN = `${PREFIX}run`, HOME2 = `${PREFIX}home`, VAULT = `${PREFIX}vault`, SHOTS = process.env.SH_REAL_SHOTS ?? `${PREFIX}shots`;
const W0 = 1600, H = 1000;
const SEL = 'select[aria-label="Embedded web pages"]';
const OBSIDIAN_APP = '{\n  "alwaysUpdateLinks": true\n}';

assert.ok(BIN && existsSync(BIN), 'GROVE_DEV_BIN names a dev-URL debug build of Grove');
assert.ok(SHOTS.startsWith(PREFIX) || SHOTS.startsWith(APP), 'screenshots go under /tmp/grove-s1208-sh-real-* or the app folder');
const portBusy = await new Promise((resolve) => {
  const s = createConnection({ host: '127.0.0.1', port: 1420 }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});
assert.ok(!portBusy, 'port 1420 is free (the debug build loads http://localhost:1420)');

let failures = 0;
const check = (ok, message) => { console.log(ok ? 'PASS' : 'FAIL', message); if (!ok) failures++; };

for (const dir of [RUN, HOME2, VAULT]) { assert.ok(dir.startsWith(PREFIX)); rmSync(dir, { recursive: true, force: true }); }
mkdirSync(RUN, { mode: 0o700 });
mkdirSync(join(HOME2, 'config/com.benaghca.grove'), { recursive: true });
mkdirSync(join(HOME2, 'data'), { recursive: true });
mkdirSync(join(HOME2, 'cache'), { recursive: true });
mkdirSync(join(VAULT, '.obsidian'), { recursive: true });
mkdirSync(SHOTS, { recursive: true });
writeFileSync(join(VAULT, 'Welcome.md'), '# Welcome\n\nA test note for SH.\n');
writeFileSync(join(VAULT, '.obsidian/app.json'), OBSIDIAN_APP);
writeFileSync(join(HOME2, 'config/com.benaghca.grove/config.json'), JSON.stringify({ vault: VAULT }));

// Only the private session's variables: never the user's display.
const base = { ...process.env };
for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'SWAYSOCK', 'I3SOCK', 'HYPRLAND_INSTANCE_SIGNATURE']) delete base[k];
base.XDG_RUNTIME_DIR = RUN;
const procs = [];
const start = (cmd, args, env, opts = {}) => {
  const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  p.stdout.on('data', () => {});
  p.stderr.on('data', () => {});
  procs.push(p);
  return p;
};

let sock, swaysock, fifo;
try {
  writeFileSync(join(RUN, 'sway.conf'), `output HEADLESS-1 resolution ${W0}x${H}\ndefault_border none\nfocus_follows_mouse no\n`);
  start('sway', ['-c', join(RUN, 'sway.conf')], { ...base, WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1', WLR_RENDERER: 'pixman' });
  for (let i = 0; i < 50 && !sock; i++) {
    await sleep(200);
    const name = readdirSync(RUN).find((n) => /^wayland-\d+$/.test(n));
    if (name && statSync(join(RUN, name)).uid === process.getuid()) sock = join(RUN, name);
  }
  assert.ok(sock?.startsWith(RUN), 'the private sway is up');
  swaysock = join(RUN, readdirSync(RUN).find((n) => /^sway-ipc\..*\.sock$/.test(n)));
  const priv = { ...base, WAYLAND_DISPLAY: sock, GDK_BACKEND: 'wayland' };

  writeFileSync(join(RUN, 'us.xkb'), execFileSync('xkbcli', ['compile-keymap', '--layout', 'us']));
  fifo = join(RUN, 'in.fifo');
  start('python3', [join(APP, 'scripts/ra-day/vinput.py'), fifo, String(W0), String(H), join(RUN, 'us.xkb')], priv);
  start(process.execPath, ['node_modules/vite/bin/vite.js', '--config', 'scripts/sh-real/probe.config.mjs', '--port', '1420', '--strictPort'], base, { cwd: APP });
  for (let i = 0; i < 100; i++) { try { await fetch('http://localhost:1420/'); break; } catch { await sleep(200); } }
  start(BIN, [], { ...priv, XDG_CONFIG_HOME: join(HOME2, 'config'), XDG_DATA_HOME: join(HOME2, 'data'), XDG_CACHE_HOME: join(HOME2, 'cache') });

  const ask = async (op, ...args) => {
    const r = await (await fetch('http://localhost:1420/__sh/ask', { method: 'POST', body: JSON.stringify({ op, args }) })).json();
    if (r.error) throw new Error(`${op}: ${r.error}`);
    return r.value;
  };
  for (let i = 0; i < 150; i++) {
    const { lastPoll } = await (await fetch('http://localhost:1420/__sh/status')).json();
    if (lastPoll && Date.now() - lastPoll < 20000) break;
    await sleep(200);
  }
  await sleep(1500);
  check(!!(await ask('info')), 'the real app is up and its page answers the probe');

  let width = W0;
  // Pointer coordinates go to the input driver in the output's first size.
  const input = async (...lines) => {
    const mark = join(RUN, `mark.${Date.now()}`);
    writeFileSync(fifo, [...lines, `mark ${mark}`].join('\n') + '\n');
    for (let i = 0; i < 600 && !existsSync(mark); i++) await sleep(50);
    assert.ok(existsSync(mark), 'input delivered');
    rmSync(mark);
  };
  const clickAt = (x, y) => input(`click ${Math.round((x * W0) / width)} ${Math.round(y)}`);
  const grab = () => {
    const ppm = execFileSync('grim', ['-t', 'ppm', '-g', `0,0 ${width}x${H}`, '-'], { env: priv, maxBuffer: 64 << 20 });
    const m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.subarray(0, 32).toString('latin1'));
    return { w: Number(m[1]), h: Number(m[2]), data: ppm.subarray(m[0].length) };
  };
  const png = (name) => execFileSync('grim', ['-g', `0,0 ${width}x${H}`, join(SHOTS, `${name}.png`)], { env: priv });
  // The box of the first block of changed rows between two screenshots,
  // from a line down to the first rows that stay the same. (Elsewhere a
  // narrow window can repaint a strip of its own, such as the modal's bottom
  // edge; the list is the block right under the dropdown.)
  const changed = (a, b, fromY, toY = a.h) => {
    let top = -1, bottom = -1, left = Infinity, right = -1;
    for (let y = Math.max(0, Math.ceil(fromY)); y < Math.min(a.h, toY); y++) {
      let rowLeft = -1, rowRight = -1;
      for (let x = 0; x < a.w; x++) {
        const i = (y * a.w + x) * 3;
        if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) {
          if (rowLeft < 0) rowLeft = x;
          rowRight = x;
        }
      }
      if (rowLeft >= 0) {
        if (top < 0) top = y;
        bottom = y;
        left = Math.min(left, rowLeft);
        right = Math.max(right, rowRight);
      } else if (top >= 0 && y - bottom > 4) break;
    }
    return top < 0 ? null : { top, bottom: bottom + 1, left, right: right + 1 };
  };
  const resize = async (w) => {
    execFileSync('swaymsg', ['output', 'HEADLESS-1', 'resolution', `${w}x${H}`], { env: { ...priv, SWAYSOCK: swaysock } });
    width = w;
    await sleep(1200);
  };
  const groveApp = () => { try { return JSON.parse(readFileSync(join(VAULT, '.grove/app.json'), 'utf8')); } catch { return {}; } };

  // Open Settings with the keyboard and narrow it to the one row.
  await input('key ctrl+,');
  await sleep(600);
  check((await ask('info')).settings, 'Ctrl+, opens Settings in the real app');
  await input('type Embedded web');
  await sleep(500);

  const options = (await ask('select', SEL)).options;
  check(options.join(' | ') === 'Always load | Click to load | Off (show the link)', `the dropdown offers ${options.join(', ')}`);
  for (const [w, level, pick] of [[1600, 0, 2], [720, 0, 1], [720, 3, 2]]) {
    if (w !== width) await resize(w);
    await ask('zoom', level);
    await sleep(800);
    const at = `real app, ${w}px, zoom ${level}`;
    await ask('scroll', SEL);
    await sleep(200);
    const info = await ask('info');
    const scale = width / info.width;
    const sel = await ask('rect', SEL), card = await ask('rect', SEL, '.setting-items');
    const px = (r) => ({ left: r.left * scale, right: r.right * scale, top: r.top * scale, bottom: r.bottom * scale });
    const s = px(sel), c = px(card);
    check(s.left >= c.left - 1 && s.right <= c.right + 1, `${at}: the closed dropdown is inside its card (${Math.round(s.left)}..${Math.round(s.right)} in ${Math.round(c.left)}..${Math.round(c.right)})`);
    const natural = await ask('natural', SEL);
    check(sel.width >= natural - 0.5, `${at}: the dropdown keeps its full width (${sel.width.toFixed(0)} of ${natural.toFixed(0)} CSS px)`);

    const closed = grab();
    const t0 = Date.now();
    await clickAt((s.left + s.right) / 2, (s.top + s.bottom) / 2);
    await sleep(500);
    const open = grab();
    const list = changed(closed, open, s.bottom + 4);
    check(!!list && list.bottom - list.top > 30, `${at}: a real click opens the list (${list ? `${list.left}..${list.right} x ${list.top}..${list.bottom}` : 'nothing changed'}, shown within ${Date.now() - t0}ms)`);
    if (!list) continue;
    png(`list-open-${w}-zoom${level}`);
    check(list.left >= c.left - 1 && list.right <= c.right + 1,
      `${at}: the open list lies within the card's left and right edges (list ${list.left}..${list.right}, card ${Math.round(c.left)}..${Math.round(c.right)})`);
    // Three options, one row each, from the select's bottom edge to the list's.
    const top = Math.max(s.bottom, list.top - 4);
    const row = (list.bottom - top) / 3;
    await clickAt((list.left + list.right) / 2, top + row * (pick + 0.5));
    await sleep(700);
    const chosen = await ask('select', SEL);
    check(chosen.value === ['always', 'click', 'off'][pick] && chosen.label === options[pick], `${at}: clicking "${options[pick]}" in the list chooses it (${chosen.value}, "${chosen.label}")`);
    const gone = changed(closed, grab(), list.top, list.bottom);
    check(!gone, `${at}: the list closes after the click${gone ? ` (still changed: ${gone.left}..${gone.right} x ${gone.top}..${gone.bottom})` : ''}`);
    let saved = {};
    for (let i = 0; i < 30; i++) { saved = groveApp(); if (saved.webEmbeds === chosen.value) break; await sleep(100); }
    check(saved.webEmbeds === chosen.value, `${at}: .grove/app.json holds "webEmbeds": "${chosen.value}" (${JSON.stringify(saved)})`);
    check(readFileSync(join(VAULT, '.obsidian/app.json'), 'utf8') === OBSIDIAN_APP, `${at}: .obsidian/app.json is untouched`);
    const sel2 = await ask('rect', SEL), fits = await ask('natural', SEL);
    const s2 = px(sel2);
    check(s2.left >= c.left - 1 && s2.right <= c.right + 1 && sel2.width >= fits - 0.5, `${at}: "${chosen.label}" shows whole, inside the card (${Math.round(s2.left)}..${Math.round(s2.right)})`);
    png(`chosen-${w}-zoom${level}`);
  }
  await ask('zoom', 0);
} finally {
  for (const p of procs.reverse()) { try { p.kill('SIGTERM'); } catch {} }
  await sleep(1000);
  for (const p of procs) { if (p.exitCode === null && p.signalCode === null) { try { p.kill('SIGKILL'); } catch {} } }
}
console.log(`screenshots: ${SHOTS}`);
assert.equal(failures, 0, `${failures} checks failed`);
