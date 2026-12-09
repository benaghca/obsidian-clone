import { expect, test } from "vitest";
import { type ForeignFiles, importMessage, planImport } from "./foreign";

const none: ForeignFiles = { cinder: null };
const json = (v: unknown) => JSON.stringify(v);

test("Cinder: its keys map onto Grove's daily notes, templates, attachment and new-note settings", () => {
  const plan = planImport({
    ...none,
    cinder: json({ dailyFolder: "/Journal/Daily/", dailyFormat: "YYYY-MM-DD dddd", dailyTemplate: "Templates/Daily", templatesFolder: "Meta/Templates", attachFolder: "Files/", newNoteFolder: "Inbox" }),
  });
  expect(plan.source).toBe("Cinder");
  expect(plan.problems).toEqual([]);
  expect(plan.values).toEqual({
    "daily-notes.json": { folder: "Journal/Daily", format: "YYYY-MM-DD dddd", template: "Templates/Daily" },
    "templates.json": { folder: "Meta/Templates" },
    "app.json": { attachmentFolderPath: "Files", newFileLocation: "folder", newFileFolderPath: "Inbox" },
  });
  expect(plan.imported).toEqual([
    { label: "Daily notes folder", value: "Journal/Daily" },
    { label: "Daily note date format", value: "YYYY-MM-DD dddd" },
    { label: "Daily note template", value: "Templates/Daily" },
    { label: "Template folder", value: "Meta/Templates" },
    { label: "Attachment folder", value: "Files" },
    { label: "New note folder", value: "Inbox" },
  ]);
  expect(plan.notImported).toEqual([]);
});

test("Cinder: a missing key is Cinder's default, so {} still brings its Templates and attachments folders", () => {
  const plan = planImport({ ...none, cinder: "{}" });
  expect(plan.values).toEqual({ "daily-notes.json": {}, "templates.json": { folder: "Templates" }, "app.json": { attachmentFolderPath: "attachments" } });
  // Values of the wrong kind fall back to Cinder's default, as Cinder reads them; an empty
  // attachment folder is the vault folder, Grove's "/".
  const odd = planImport({ ...none, cinder: json({ dailyFolder: 5, dailyFormat: "", templatesFolder: null, attachFolder: "", newNoteFolder: "/" }) });
  expect(odd.values).toEqual({ "daily-notes.json": {}, "templates.json": { folder: "Templates" }, "app.json": {} });
  expect(odd.imported).toEqual([{ label: "Template folder", value: "Templates" }]);
});

test("Cinder: weekly and monthly notes, folder templates, Templater and other settings are listed, not imported", () => {
  const plan = planImport({
    ...none,
    cinder: json({
      dailyFolder: "Daily",
      weeklyFormat: "YYYY-[W]ww",
      monthlyFolder: "Monthly",
      folderTemplates: "Meetings: Templates/Meeting",
      weekStart: "sunday",
      webEmbeds: "auto", // Cinder's default: not a change, not listed
      plugins: { templater: true, "daily-notes": true },
      theme: "dark",
      vim: true,
    }),
  });
  expect(plan.values["daily-notes.json"]).toEqual({ folder: "Daily" });
  expect(plan.notImported).toEqual([
    "weekly notes",
    "monthly notes",
    "folder templates",
    "calendar week start",
    "Templater syntax",
    "3 other Cinder settings (plugins, theme, vim)",
  ]);
  const lines = importMessage(plan)!;
  expect(lines[0]).toBe("Imported settings from Cinder:");
  expect(lines).toContain("• Daily notes folder: Daily");
  expect(lines.at(-1)).toBe("Not imported: weekly notes; monthly notes; folder templates; calendar week start; Templater syntax; 3 other Cinder settings (plugins, theme, vim).");
  // The periodic-notes plugin alone means weekly and monthly notes were in use.
  expect(planImport({ ...none, cinder: json({ plugins: { "periodic-notes": true } }) }).notImported).toEqual(["weekly and monthly notes"]);
  // A weekly folder only covers weekly notes; the plugin still means monthly notes too.
  expect(planImport({ ...none, cinder: json({ weeklyFolder: "W", plugins: { "periodic-notes": true } }) }).notImported).toEqual(["weekly notes", "monthly notes"]);
  expect(planImport({ ...none, cinder: json({ weeklyFolder: "W", monthlyFolder: "M", plugins: { "periodic-notes": true } }) }).notImported).toEqual(["weekly notes", "monthly notes"]);
  // A plugins value that isn't an on/off map is still named, not dropped.
  expect(planImport({ ...none, cinder: json({ plugins: ["templater"] }) }).notImported).toEqual(["1 other Cinder setting (plugins)"]);
});

test("neither: nothing to import and nothing to say", () => {
  const plan = planImport(none);
  expect(plan).toEqual({ source: null, values: { "daily-notes.json": {}, "templates.json": {}, "app.json": {} }, imported: [], notImported: [], problems: [] });
  expect(importMessage(plan)).toBeNull();
});

test("bad JSON, a non-object or a failed read stops the import, with the file named", () => {
  const bad = planImport({ ...none, cinder: "{ dailyFolder: 'x' " });
  expect(bad.source).toBeNull();
  expect(bad.problems).toEqual([".cinder/settings.json isn't valid JSON"]);
  expect(bad.values).toEqual({ "daily-notes.json": {}, "templates.json": {}, "app.json": {} });
  expect(planImport({ ...none, cinder: "[1]" }).problems).toEqual([".cinder/settings.json isn't a settings object"]);
  expect(planImport({ cinder: { error: "denied" } }).problems).toEqual([".cinder/settings.json couldn't be read (denied)"]);
});

test("template paths lose extra slashes, and a folder location needs a folder Grove can use", () => {
  const ok = planImport({ ...none, cinder: json({ dailyTemplate: "/Templates/Daily/" }) });
  expect(ok.values["daily-notes.json"].template).toBe("Templates/Daily");
  const refused = planImport({ ...none, cinder: json({ newNoteFolder: "a\nb" }) });
  expect(refused.values["app.json"].newFileFolderPath).toBeUndefined();
  expect(refused.values["app.json"].newFileLocation).toBeUndefined();
  expect(refused.notImported).toEqual(['New note folder ("a\\nb" isn\'t a value Grove takes)']);
  // An empty folder is the vault folder, the same as Grove's default location.
  const empty = planImport({ ...none, cinder: json({ newNoteFolder: "/" }) });
  expect(empty.values["app.json"].newFileLocation).toBeUndefined();
  expect(empty.notImported).toEqual([]);
});

test("Cinder: embedded web pages map click and off, and always is already Grove's default", () => {
  const off = planImport({ ...none, cinder: json({ webEmbeds: "off" }) });
  expect(off.values["app.json"].webEmbeds).toBe("off");
  expect(off.imported).toContainEqual({ label: "Embedded web pages", value: "off (links only)" });
  expect(off.notImported).toEqual([]);
  const click = planImport({ ...none, cinder: json({ webEmbeds: "click" }) });
  expect(click.values["app.json"].webEmbeds).toBe("click");
  expect(click.imported).toContainEqual({ label: "Embedded web pages", value: "click to load" });
  const always = planImport({ ...none, cinder: json({ webEmbeds: "always" }) });
  expect(always.values["app.json"].webEmbeds).toBeUndefined();
  expect(always.imported.some((item) => item.label === "Embedded web pages")).toBe(false);
  const auto = planImport({ ...none, cinder: json({ webEmbeds: "auto" }) });
  expect(auto.values["app.json"].webEmbeds).toBeUndefined();
  expect(auto.notImported).toEqual([]);
  const bad = planImport({ ...none, cinder: json({ webEmbeds: "sometimes" }) });
  expect(bad.values["app.json"].webEmbeds).toBeUndefined();
  expect(bad.notImported).toEqual(['Embedded web pages ("sometimes" isn\'t a value Grove takes)']);
});

test("values Grove's schema refuses are listed, not imported", () => {
  const plan = planImport({ ...none, cinder: json({ dailyFolder: "a\nb", dailyFormat: "x".repeat(101) }) });
  expect(plan.values["daily-notes.json"]).toEqual({});
  expect(plan.notImported).toEqual([
    'Daily notes folder ("a\\nb" isn\'t a value Grove takes)',
    `Daily note date format ("${"x".repeat(101)}" isn't a value Grove takes)`,
  ]);
});
