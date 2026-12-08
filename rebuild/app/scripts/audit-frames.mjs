// Which files may create an iframe, and what the PDF frame module may do. Shared by
// audit-offline.mjs and its test.

export const FRAME_MAKER = "src/editor/webEmbed.ts";
export const PDF_FRAME_MAKER = "src/pdfFrame.ts";

// Every way the source makes a frame: createElement, markup, or the h() helper.
const MAKES_FRAME = /createElement\(\s*["'`]iframe|<iframe\b|\bh\(\s*["'`]iframe/gi;

/** The code of a file without its comments. */
export const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** One message for each file other than the two makers that creates an iframe. `files` is [{ file, text }]. */
export function strayFrames(files) {
  return files
    .filter(({ file, text }) => file !== FRAME_MAKER && file !== PDF_FRAME_MAKER && text.match(MAKES_FRAME))
    .map(({ file }) => `${file}: makes an iframe; only ${FRAME_MAKER} and ${PDF_FRAME_MAKER} may`);
}

/**
 * Problems in the source of the PDF frame module, which the stray-frame scan exempts. It makes
 * exactly one frame (with createElement), and the frame's src is assigned in exactly one place:
 * the very value that a `blob:` check just passed, after a check that throws.
 */
export function pdfFrameProblems(source) {
  const code = stripComments(source);
  const problems = [];
  const made = code.match(MAKES_FRAME) ?? [];
  if (made.length !== 1 || !/^createElement/i.test(made[0])) {
    problems.push(`${PDF_FRAME_MAKER}: must make exactly one iframe, with createElement (found ${made.length})`);
  }
  const guarded = /if\s*\(\s*!\s*(\w+)\.startsWith\(\s*["']blob:["']\s*\)\s*\)\s*throw\b[^;]*;\s*\w+\.src\s*=\s*\1\s*;/.test(code);
  // Every way to write a frame's src, srcdoc or allow: property, bracket or computed-key writes, any
  // setAttribute call (HTML lowercases the name, so SRC counts too), markup, and bulk assignment.
  const sets = code.match(
    /\.(?:src|srcdoc|allow)\s*=(?!=)|\[[^\]\n]*\]\s*=(?!=)|\bsetAttribute\w*\s*\(|\.attributes\b|\.(?:setHTML\w*|innerHTML|outerHTML|insertAdjacentHTML)\b|\b(?:Object\.assign|Object\.defineProperty|Reflect\.set)\b/gi,
  ) ?? [];
  if (!guarded || sets.length !== 1) {
    problems.push(`${PDF_FRAME_MAKER}: the frame's src must be assigned once, from the value a blob: check that throws just passed (nothing else may set src, srcdoc, allow, an attribute or markup)`);
  }
  return problems;
}
