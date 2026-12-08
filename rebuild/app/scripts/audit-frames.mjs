// Which files may create an iframe, and what the PDF frame module may do. Shared by
// audit-offline.mjs and its test.

export const FRAME_MAKER = "src/editor/webEmbed.ts";
export const PDF_FRAME_MAKER = "src/pdfFrame.ts";

// Every way the source makes a frame: createElement, markup, or the h() helper.
const MAKES_FRAME = /createElement\(\s*["'`]iframe|<iframe\b|\bh\(\s*["'`]iframe/gi;

/** One message for each file other than the two makers that creates an iframe. `files` is [{ file, text }]. */
export function strayFrames(files) {
  return files
    .filter(({ file, text }) => file !== FRAME_MAKER && file !== PDF_FRAME_MAKER && text.match(MAKES_FRAME))
    .map(({ file }) => `${file}: makes an iframe; only ${FRAME_MAKER} and ${PDF_FRAME_MAKER} may`);
}

// The PDF frame module, statement by statement. It is exempt from the stray-frame scan, and a list of
// forbidden mutators can always be got around (compound writes, cloneNode, aliased methods), so instead
// the module may hold exactly these lines, in this order, and nothing else. Add a line here on purpose.
// The guard throws before the assignment, and both use the same variable.
const PDF_FRAME_LINES = [
  'export function createPdfFrame(title = ""): HTMLIFrameElement {',
  'const frame = document.createElement("iframe");',
  "if (title) frame.title = title;",
  "return frame;",
  "}",
  "export function showPdf(frame: HTMLIFrameElement, url: string) {",
  /^if \(!url\.startsWith\("blob:"\)\) throw new Error\("[\w .:]*"\);$/,
  "frame.src = url;",
  "}",
];

// A line that is nothing but a comment. Nothing is stripped out of the middle of a line, so a comment
// marker inside a string literal can't hide code. A block comment must open and close on its own line.
const COMMENT_LINE = /^(?:\/\/.*|\/\*(?:(?!\*\/).)*\*\/)$/;

/**
 * Problems in the source of the PDF frame module: any line that is not a comment line or the next
 * expected statement. Lines split at every JavaScript line terminator, so a `//` comment can't be
 * ended by U+2028 with code after it.
 */
export function pdfFrameProblems(source) {
  const lines = source
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => line.trim())
    .filter((line) => line && !COMMENT_LINE.test(line));
  const problems = [];
  for (let i = 0; i < Math.max(lines.length, PDF_FRAME_LINES.length); i++) {
    const want = PDF_FRAME_LINES[i];
    const ok = lines[i] !== undefined && want !== undefined && (typeof want === "string" ? lines[i] === want : want.test(lines[i]));
    if (!ok) {
      problems.push(
        `${PDF_FRAME_MAKER}: line ${i + 1} of its code is ${lines[i] === undefined ? "missing" : JSON.stringify(lines[i])}; the module may hold only the audited statements (see PDF_FRAME_LINES in scripts/audit-frames.mjs)`,
      );
      break;
    }
  }
  return problems;
}
