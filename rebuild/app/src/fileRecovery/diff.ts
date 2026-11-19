// Line diff for File recovery. A deletion is text only in the snapshot; an
// addition is text only in the current note. Too-large notes return null so
// the modal can still copy or restore them.

export type DiffKind = "same" | "add" | "del";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/** Combined characters, or line count, past which the comparison is not drawn. */
export const DIFF_MAX_CHARS = 200_000;
export const DIFF_MAX_LINES = 8_000;

export const DIFF_TOO_BIG = "This note is too large to compare here. You can still copy or restore the snapshot.";

/**
 * Myers line diff of `snapshot` against `current`.
 * `del` lines are only in the snapshot; `add` lines are only in the current note.
 * `null` when the notes are too large to compare here.
 */
export function lineDiff(snapshot: string, current: string): DiffLine[] | null {
  if (snapshot.length + current.length > DIFF_MAX_CHARS) return null;
  const a = snapshot.split("\n");
  const b = current.split("\n");
  if (a.length + b.length > DIFF_MAX_LINES) return null;
  return myers(a, b);
}

function myers(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 1).fill(-1);
  const trace: Int32Array[] = [];
  v[offset + 1] = 0;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
      let x = down ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, offset, a, b, d, x, y);
    }
  }
  return backtrack(trace, offset, a, b, max, n, m);
}

function backtrack(trace: Int32Array[], offset: number, a: string[], b: string[], dEnd: number, x0: number, y0: number): DiffLine[] {
  const out: DiffLine[] = [];
  let x = x0;
  let y = y0;
  for (let d = dEnd; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const fromDown = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]);
    const prevK = fromDown ? k + 1 : k - 1;
    const prevX = prev[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      out.push({ kind: "same", text: a[x - 1] });
      x--;
      y--;
    }
    if (x === prevX) {
      out.push({ kind: "add", text: b[y - 1] });
      y--;
    } else {
      out.push({ kind: "del", text: a[x - 1] });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    out.push({ kind: "same", text: a[x - 1] });
    x--;
    y--;
  }
  while (x > 0) {
    out.push({ kind: "del", text: a[x - 1] });
    x--;
  }
  while (y > 0) {
    out.push({ kind: "add", text: b[y - 1] });
    y--;
  }
  out.reverse();
  return out;
}
