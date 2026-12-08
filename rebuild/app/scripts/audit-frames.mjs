// Which files may create an iframe. Shared by audit-offline.mjs and its test.

export const FRAME_MAKER = "src/editor/webEmbed.ts";
export const PDF_FRAME_MAKER = "src/pdfFrame.ts";

const MAKES_FRAME = /createElement\(\s*["'`]iframe|<iframe\b|\bh\(\s*["'`]iframe/i;

/** One message for each file other than the two makers that creates an iframe. `files` is [{ file, text }]. */
export function strayFrames(files) {
  return files
    .filter(({ file, text }) => file !== FRAME_MAKER && file !== PDF_FRAME_MAKER && MAKES_FRAME.test(text))
    .map(({ file }) => `${file}: makes an iframe; only ${FRAME_MAKER} and ${PDF_FRAME_MAKER} may`);
}
