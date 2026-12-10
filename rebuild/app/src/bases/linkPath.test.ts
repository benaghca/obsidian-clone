import { expect, test } from "vitest";
import { resolveLink } from "../links/internal";
import { newNotePath, validNewPath } from "./linkPath";

// The native backend's rule for a new file's path, written out from `normalize_rel` in
// src-tauri/src/fsutil.rs (hidden folders: SKIP_DIRS plus CONFIG_DIR; TEMP_MARK ".grove-tmp").
const nativeAccepts = (rel: string) =>
  !(rel === "" || rel.startsWith("/") || rel.includes("\\") || rel.includes("\0") || rel.includes(":") ||
    rel.split("/").some((c) => c === "" || c === "." || c === ".." || [".obsidian", ".git", ".trash", ".grove", ".cinder"].includes(c) || c.includes(".grove-tmp")));

const from = "Ctx/Epsilon.md";
const created = (name: string, folder = "") => newNotePath(name, from, folder);

test("a made path is one the native backend accepts and one the link resolves to afterwards", () => {
  for (const name of ["./Contact", "Sub%2F..%2FContact", "Sub/../Contact", "../Crew/Ada", "./A%2520B", "./Deep/./Note", "Plain", "Folder/Note", "A%20B", "./a%2Fb"]) {
    const path = created(name, "Inbox");
    expect(path, name).not.toBeNull();
    expect(nativeAccepts(path!), `${name} -> ${path}`).toBe(true);
    // The resolver finds the new note from the same row.
    expect(resolveLink(name, from, [{ name: path!.replace(/^.*\//, "").replace(/\.md$/, ""), path: path! }]), `${name} resolves to ${path}`).toBe(path);
  }
});

test("dot segments are joined onto the row's folder, as the resolver does when it looks", () => {
  expect(created("Sub%2F..%2FContact")).toBe("Ctx/Contact.md");
  expect(created("Sub/../Contact")).toBe("Ctx/Contact.md");
  expect(created("./Contact")).toBe("Ctx/Contact.md");
  expect(created("../Crew/Ada Park")).toBe("Crew/Ada Park.md");
  expect(created("./Deep/./Note")).toBe("Ctx/Deep/Note.md");
  expect(created("./A%2520B")).toBe("Ctx/A%20B.md");
});

test("plain targets: a bare name goes to the new-note folder, a path stays as written", () => {
  expect(created("Plain", "Inbox")).toBe("Inbox/Plain.md");
  expect(created("Plain")).toBe("Plain.md");
  expect(created("Folder/Note", "Inbox")).toBe("Folder/Note.md");
  expect(created("A%20B")).toBe("A B.md");
  expect(created("Note.md")).toBe("Note.md");
});

test("a target with no valid path makes no note", () => {
  expect(created("../../Out")).toBeNull();
  expect(created("../../../Out")).toBeNull();
  expect(created("Sub%2F..%2F..%2F..%2FOut")).toBeNull();
  expect(created(".md")).toBeNull();
  expect(created("a:b")).toBeNull();
  expect(created("a\\b")).toBeNull();
  expect(created(".obsidian/app")).toBeNull();
  expect(created("./.git/x")).toBeNull();
  expect(created("Folder/")).toBeNull();
  expect(created("a//b")).toBeNull();
  expect(created("")).toBeNull();
  // Empty parts are rejected before a dot-segment join can drop them (each made a note on the old code).
  expect(created("%2F./Contact")).toBeNull();
  expect(created("/./Contact")).toBeNull();
  expect(created("/Contact")).toBeNull();
  expect(created("./Folder/")).toBeNull();
  expect(created("./Folder/.")).toBeNull();
  expect(created("Sub/..")).toBeNull();
  expect(created("./a//b")).toBeNull();
  expect(created("../Folder/")).toBeNull();
  // A stem that is only dots once ".md" is off would join onto the folder (made "Ctx.md" for "..md").
  expect(created("..md")).toBeNull();
  expect(created("...md")).toBeNull();
  expect(created("./..md")).toBeNull();
  expect(created("Sub/..md")).toBeNull();
  expect(created("%2E%2Emd")).toBeNull();
  for (const name of ["../../Out", ".obsidian/app", "a:b", "Folder/", "a//b"]) expect(validNewPath(`${name}.md`) && nativeAccepts(`${name}.md`) === false).toBe(false);
});
