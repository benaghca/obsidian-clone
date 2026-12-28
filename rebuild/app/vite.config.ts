/// <reference types="vitest/config" />
/// <reference path="./vite-fs.d.ts" />
import { readFileSync, realpathSync } from "node:fs";
import { defineConfig } from "vite";
import tauriConf from "./src-tauri/tauri.conf.json" with { type: "json" };

// Settings follow the Tauri 2 + Vite guide: a fixed port the Tauri dev
// config can point at, and no watching of the Rust side.

// The Content-Security-Policy lives in src-tauri/tauri.conf.json. Tauri only
// applies it to pages it serves itself, and on desktop `tauri dev` loads the
// Vite server directly, so the dev server and `vite preview` send the same
// policy as a header. That way the browser, dev and release builds all run
// under it.
type Csp = Record<string, string | string[]>;
const security: { csp: Csp; devCsp?: Csp } = tauriConf.app.security;
const cspHeader = (csp: Csp) =>
  Object.entries(csp)
    .map(([directive, sources]) => `${directive} ${[sources].flat().join(" ")}`)
    .join("; ");

// KaTeX's stylesheet lists each font three times (woff2, woff, ttf). The webview reads woff2,
// so the other two are cut and only woff2 files are bundled.
const katexWoff2Only = {
  name: "grove-katex-woff2-only",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!/katex\/dist\/katex(?:\.min)?\.css(?:\?|$)/.test(id)) return null;
    return code.replace(/,url\([^)]*\.woff\) format\("woff"\),url\([^)]*\.ttf\) format\("truetype"\)/g, "");
  },
};

// This worktree links node_modules at another tree. Vite's allow list is the
// workspace root, so KaTeX's /@fs/ font URLs are 403 and formulas fall back.
// Putting that tree on the allow list makes one frame of a large base scroll
// miss its budget, so the dev server hands out the woff2 files itself.
const filePath = (url: URL) => decodeURIComponent(url.pathname);
const katexFonts = `${realpathSync(filePath(new URL("./node_modules", import.meta.url)))}/katex/dist/fonts`;
const katexFontFiles = {
  name: "grove-katex-font-files",
  configureServer(server: { middlewares: { use(fn: (req: { url?: string }, res: { statusCode: number; setHeader(name: string, value: string): void; end(body?: Uint8Array): void }, next: () => void) => void): void } }) {
    server.middlewares.use((req, res, next) => {
      const url = (req.url ?? "").split("?")[0];
      const mark = "/katex/dist/fonts/";
      const at = url.indexOf(mark);
      if (at < 0 || !url.endsWith(".woff2")) return next();
      let name: string;
      try {
        name = decodeURIComponent(url.slice(at + mark.length));
      } catch {
        res.statusCode = 400;
        return res.end();
      }
      if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) return next();
      try {
        const body = readFileSync(`${katexFonts}/${name}`);
        res.setHeader("Content-Type", "font/woff2");
        res.end(body);
      } catch {
        next();
      }
    });
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [katexWoff2Only, katexFontFiles],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
    headers: { "Content-Security-Policy": cspHeader(security.devCsp ?? security.csp) },
  },
  preview: {
    headers: { "Content-Security-Policy": cspHeader(security.csp) },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  // Tests read stylesheets as text (`?raw`); Vitest hands CSS over empty unless told otherwise.
  test: { css: true },
  build: {
    target: "es2022",
    // No source maps in release builds (the dev server always serves them);
    // `vite build --mode development` keeps them for debugging a bundle.
    sourcemap: mode !== "production",
    // The polyfill preloads chunks with the fetch API; the webview supports
    // modulepreload natively, and the bundle should hold no network calls.
    modulePreload: { polyfill: false },
    // lang-markdown brings the HTML/CSS/JS grammars for embedded HTML; the
    // bundle loads from disk inside Tauri, so ~600 kB is fine.
    chunkSizeWarningLimit: 1000,
  },
}));
