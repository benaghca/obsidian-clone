import { expect, test } from "vitest";
import { actionsReady, beginRestore, copyReady, createSession, endRestore, finishFlight, publish, selectPath, selectSnapshot, watchFlight } from "./session";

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
  const begun = beginRestore(session);
  expect(begun.loaded).toEqual({ path: "B.md", id: 2, text: "from B", preview: "current B", vault: "" });
  endRestore(begun.session);
});

test("a second restore does nothing while the first is still running", () => {
  let session = publish(selectPath(createSession(), "A.md", 1), 1, "snap", "now");
  const first = beginRestore(session);
  session = first.session;
  expect(first.loaded?.text).toBe("snap");
  expect(beginRestore(session).loaded).toBeNull();
  session = endRestore(session);
  const again = beginRestore(session);
  expect(again.loaded?.text).toBe("snap");
  endRestore(again.session);
});

test("changing the snapshot drops the loaded text", () => {
  let session = publish(selectPath(createSession(), "A.md", 1), 1, "older", "now");
  session = selectSnapshot(session, 2);
  expect(actionsReady(session)).toBe(false);
  expect(beginRestore(session).loaded).toBeNull();
});

test("a selection change or a dismissed dialog does not clear the in-flight restore", () => {
  let session = publish(selectPath(createSession("vault-a"), "A.md", 1), 1, "snap", "now");
  const first = beginRestore(session);
  expect(first.flight).toBeGreaterThan(0);
  session = selectPath(first.session, "B.md", 2);
  expect(session.restoring).toBe(true);
  expect(session.flight).toBe(first.flight);
  expect(beginRestore(session).loaded).toBeNull();
  const other = publish(selectPath(createSession("vault-a"), "C.md", 3), 1, "other", "disk");
  expect(beginRestore(other).loaded).toBeNull();
  finishFlight(first.flight);
  const begun = beginRestore(other);
  expect(begun.loaded?.text).toBe("other");
  endRestore(begun.session);
});

test("copy stays ready while a restore flight is active", () => {
  const session = publish(selectPath(createSession("vault-a"), "A.md", 1), 1, "snap", "now");
  const first = beginRestore(session);
  expect(copyReady(first.session)).toBe(true);
  expect(actionsReady(first.session)).toBe(false);
  finishFlight(first.flight);
  expect(actionsReady(first.session)).toBe(false);
  expect(copyReady(first.session)).toBe(true);
});

test("watchFlight fires once when the flight settles", () => {
  const session = publish(selectPath(createSession("vault-a"), "A.md", 1), 1, "snap", "now");
  const first = beginRestore(session);
  let hits = 0;
  const stop = watchFlight(() => {
    hits += 1;
  });
  finishFlight(first.flight);
  finishFlight(first.flight);
  expect(hits).toBe(1);
  stop();
  const next = publish(selectPath(createSession("vault-a"), "C.md", 3), 1, "other", "disk");
  expect(actionsReady(next)).toBe(true);
  expect(copyReady(next)).toBe(true);
});

test("a restore whose vault does not match the session is refused", () => {
  let session = publish(selectPath(createSession("vault-a"), "A.md", 1), 1, "snap", "now");
  session = { ...session, vault: "vault-b" };
  expect(beginRestore(session).loaded).toBeNull();
  expect(actionsReady(session)).toBe(false);
});
