import { expect, it } from "vitest";
import { inFolder, parentFolder } from "./folderPrompt";

it("puts the typed vault name inside the folder picked for a new vault", () => {
  expect(inFolder("/home/me/Notes", "")).toBe("/home/me/Notes/");
  expect(inFolder("/home/me/Notes", "  Work  ")).toBe("/home/me/Notes/Work");
  expect(inFolder("/home/me/Notes/", "Work")).toBe("/home/me/Notes/Work");
  // The name is the last part of a typed path: a second Browse keeps the name the first filled in.
  expect(inFolder("/srv/Other", "/home/me/Notes/Work")).toBe("/srv/Other/Work");
  expect(inFolder("/srv/Other", "/home/me/Notes/")).toBe("/srv/Other/");
  expect(inFolder("/srv/Other", "..")).toBe("/srv/Other/");
  expect(inFolder("C:\\Users\\me\\Notes", "Work")).toBe("C:\\Users\\me\\Notes\\Work");
  expect(inFolder("C:\\Users\\me\\Notes", "D:\\Old\\Work")).toBe("C:\\Users\\me\\Notes\\Work");
  expect(inFolder("C:\\", "Work")).toBe("C:\\Work");
  expect(inFolder("C:\\Notes", "C:")).toBe("C:\\Notes\\");
  expect(inFolder("\\\\server\\share", "Work")).toBe("\\\\server\\share\\Work");
  expect(inFolder("\\\\server\\share\\", "Work")).toBe("\\\\server\\share\\Work");
});

it("keeps a backslash as part of a POSIX name", () => {
  expect(inFolder("/tmp", "A\\B")).toBe("/tmp/A\\B");
  expect(inFolder("/tmp/Notes\\", "Work")).toBe("/tmp/Notes\\/Work");
  expect(parentFolder("/tmp/A\\B")).toBe("/tmp");
});

it("starts the chooser in the folder the current vault sits in", () => {
  expect(parentFolder("/home/me/Notes/Vault")).toBe("/home/me/Notes");
  expect(parentFolder("/home/me/Notes/Vault/")).toBe("/home/me/Notes");
  expect(parentFolder("/Vault")).toBe("/");
  expect(parentFolder("/")).toBeUndefined();
  expect(parentFolder("C:\\Users\\me\\Vault")).toBe("C:\\Users\\me");
  expect(parentFolder("C:\\Vault")).toBe("C:\\");
  expect(parentFolder("C:\\")).toBeUndefined();
  expect(parentFolder("Vault")).toBeUndefined();
  expect(parentFolder("")).toBeUndefined();
  expect(parentFolder(null)).toBeUndefined();
});

it("never starts outside a UNC share", () => {
  expect(parentFolder("\\\\server\\share\\Notes\\Vault")).toBe("\\\\server\\share\\Notes");
  expect(parentFolder("\\\\server\\share\\Vault")).toBe("\\\\server\\share\\");
  // A vault at the share's root has no folder above it on that share.
  expect(parentFolder("\\\\server\\share")).toBeUndefined();
  expect(parentFolder("\\\\server\\share\\")).toBeUndefined();
});
