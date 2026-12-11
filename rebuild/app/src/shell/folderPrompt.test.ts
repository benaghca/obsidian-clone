import { expect, it } from "vitest";
import { inFolder, parentFolder } from "./folderPrompt";

it("puts a typed vault name inside the folder picked for a new vault", () => {
  expect(inFolder("/home/me/Notes", "")).toBe("/home/me/Notes/");
  expect(inFolder("/home/me/Notes", "  Work  ")).toBe("/home/me/Notes/Work");
  expect(inFolder("/home/me/Notes/", "Work")).toBe("/home/me/Notes/Work");
  // A typed path is replaced, not nested.
  expect(inFolder("/home/me/Notes", "/tmp/Other")).toBe("/home/me/Notes/");
  expect(inFolder("C:\\Users\\me\\Notes", "Work")).toBe("C:\\Users\\me\\Notes\\Work");
  expect(inFolder("C:\\", "Work")).toBe("C:\\Work");
});

it("starts the chooser in the folder the current vault sits in", () => {
  expect(parentFolder("/home/me/Notes/Vault")).toBe("/home/me/Notes");
  expect(parentFolder("/home/me/Notes/Vault/")).toBe("/home/me/Notes");
  expect(parentFolder("/Vault")).toBe("/");
  expect(parentFolder("C:\\Users\\me\\Vault")).toBe("C:\\Users\\me");
  expect(parentFolder("C:\\Vault")).toBe("C:\\");
  expect(parentFolder("Vault")).toBeUndefined();
  expect(parentFolder("")).toBeUndefined();
  expect(parentFolder(null)).toBeUndefined();
});
