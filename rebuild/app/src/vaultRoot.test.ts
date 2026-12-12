import { beforeEach, expect, test } from "vitest";
import { sealWrites, unsealWrites } from "./saveSeal";
import { onPageRegainsDisk, pageRead, resetBackendRootForTests, rootGeneration, setBackendRoot, setPageVault, VaultMoved } from "./vaultRoot";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  unsealWrites();
  resetBackendRootForTests();
});

test("every backend root change is a new generation, a round trip included", () => {
  setBackendRoot("/a");
  const a = rootGeneration();
  setBackendRoot("/a");
  expect(rootGeneration()).toBe(a);
  setBackendRoot("/b");
  setBackendRoot("/a");
  expect(rootGeneration()).toBe(a + 2);
});

test("pageRead starts nothing while the page is held, and drops a reply across any root change", async () => {
  setBackendRoot("/a"); setPageVault("/a");
  let calls = 0;
  sealWrites();
  await expect(pageRead(async () => ++calls)).rejects.toBeInstanceOf(VaultMoved);
  unsealWrites();
  expect(calls).toBe(0);
  const late = pageRead(async () => { setBackendRoot("/b"); setBackendRoot("/a"); return "destination"; });
  await expect(late).rejects.toBeInstanceOf(VaultMoved);
  expect(await pageRead(async () => "home")).toBe("home");
});

test("a rollback tells listeners once the page owns the backend again; a finished switch does not", async () => {
  setBackendRoot("/a"); setPageVault("/a");
  let heard = 0;
  const stop = onPageRegainsDisk(() => heard++);
  // Rolled back: seal, move, move back, unseal. Heard once, after the unseal.
  sealWrites();
  setBackendRoot("/b");
  setBackendRoot("/a");
  await tick();
  expect(heard).toBe(0);
  unsealWrites();
  await tick();
  expect(heard).toBe(1);
  // Finished: the page stays on /a while the backend is /b, until the reload.
  sealWrites();
  setBackendRoot("/b");
  unsealWrites();
  await tick();
  expect(heard).toBe(1);
  stop();
  setBackendRoot("/a");
  await tick();
  expect(heard).toBe(1);
});

test("a peer window's seal cycle is a new generation although its root never moves", async () => {
  setBackendRoot("/a"); setPageVault("/a");
  const before = rootGeneration();
  // The read leaves before BARRIER; the shared backend serves B; THAW comes after the restore.
  const late = pageRead(async () => {
    sealWrites();
    unsealWrites();
    return "answered by B";
  });
  await expect(late).rejects.toBeInstanceOf(VaultMoved);
  expect(rootGeneration()).toBe(before + 2);
  expect(await pageRead(async () => "home")).toBe("home");
});

test("an unseal that finds the page unsealed (an abort before sealing) is not a new generation", async () => {
  setBackendRoot("/a"); setPageVault("/a");
  const before = rootGeneration();
  // The initiator unseals when a peer refuses BARRIER, before it sealed itself.
  const pending = pageRead(async () => { unsealWrites(); return "still /a"; });
  expect(await pending).toBe("still /a");
  expect(rootGeneration()).toBe(before);
  // A real seal and unseal still count twice.
  sealWrites();
  sealWrites();
  unsealWrites();
  expect(rootGeneration()).toBe(before + 2);
});
