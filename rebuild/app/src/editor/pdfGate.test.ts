import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { expect, it } from "vitest";
import { editedText } from "./embeds";

const start = (doc: string) => EditorState.create({ doc, extensions: [editedText] });
const edit = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;

it("records the app's own changes, mapped and merged, and not a change from disk", () => {
  let s = start("intro\n");
  s = edit(s, { changes: { from: 6, insert: "![[A" }, userEvent: "input.type" });
  s = edit(s, { changes: { from: 10, insert: ".pdf]]" }, userEvent: "input.type" });
  expect(s.field(editedText)).toEqual([{ from: 6, to: 16 }]);
  // A change with no user event (a command, a copy from another pane) counts too.
  s = edit(s, { changes: { from: 0, insert: "> " } });
  expect(s.field(editedText)).toEqual([{ from: 0, to: 2 }, { from: 8, to: 18 }]);
  // A change from disk does not count, and drops what it touches.
  s = edit(s, { changes: { from: 8, to: 18, insert: "![[B.pdf]]" }, userEvent: "external" });
  expect(s.field(editedText)).toEqual([{ from: 0, to: 2 }]);
});

it("keeps a deletion as an empty mark, through text typed before it", () => {
  let s = start("intro\n`![[A.pdf]]`\n");
  s = edit(s, { changes: { from: 6, to: 7 }, userEvent: "delete.forward" });
  expect(s.field(editedText)).toEqual([{ from: 6, to: 6 }]);
  s = edit(s, { changes: { from: 0, insert: "x" }, annotations: Transaction.userEvent.of("input.type") });
  expect(s.field(editedText)).toEqual([{ from: 0, to: 1 }, { from: 7, to: 7 }]);
});

it("is the same whatever the focus, for as long as the session", () => {
  let s = start("a\n");
  s = edit(s, { changes: { from: 2, insert: "![[A.pdf]]" }, userEvent: "input.paste" });
  for (let i = 0; i < 400; i++) s = edit(s, { changes: { from: 0, insert: "z " }, userEvent: "input.type" });
  // Hundreds of later changes elsewhere: the embed's mark is still there.
  expect(s.field(editedText)).toEqual([{ from: 0, to: 800 }, { from: 802, to: 812 }]);
});
