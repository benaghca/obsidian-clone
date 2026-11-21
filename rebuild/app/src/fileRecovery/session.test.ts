import { expect, test } from "vitest";
import { actionsReady, beginRestore, createSession, endRestore, publish, selectPath, selectSnapshot } from "./session";

test("changing the file drops the previous snapshot before the next one loads", () => {
  let session = selectPath(createSession(), "A.md", 1);
  const generation = session.generation;
  session = publish(session, generation, "from A", "current A");
  expect(actionsReady(session)).toBe(true);
  session = selectPath(session, "B.md", 2);
  expect(session.loaded).toBeNull();
  expect(actionsReady(session)).toBe(false);
  expect(beginRestore(session).loaded).toBeNull();
  session = publish(session, generation, "from A", "current A");
  expect(session.loaded).toBeNull();
  session = publish(session, session.generation, "from B", "current B");
  expect(beginRestore(session).loaded).toEqual({ path: "B.md", id: 2, text: "from B", preview: "current B" });
});

test("a second restore does nothing while the first is still running", () => {
  let session = publish(selectPath(createSession(), "A.md", 1), 1, "snap", "now");
  const first = beginRestore(session);
  session = first.session;
  expect(first.loaded?.text).toBe("snap");
  expect(beginRestore(session).loaded).toBeNull();
  session = endRestore(session);
  expect(beginRestore(session).loaded?.text).toBe("snap");
});

test("changing the snapshot drops the loaded text", () => {
  let session = publish(selectPath(createSession(), "A.md", 1), 1, "older", "now");
  session = selectSnapshot(session, 2);
  expect(actionsReady(session)).toBe(false);
  expect(beginRestore(session).loaded).toBeNull();
});
