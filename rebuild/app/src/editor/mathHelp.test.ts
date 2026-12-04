import { CompletionContext, snippet } from "@codemirror/autocomplete";
import { EditorSelection, EditorState } from "@codemirror/state";
import katex from "katex";
import "katex/contrib/mhchem";
import { expect, test } from "vitest";
import { LATEX_COMMANDS, SHORTCUTS } from "./latexCommands";
import { inMath, openMath } from "./mathContext";
import { latexSource } from "./mathHelp";
import { frontmatterField } from "./frontmatter";
import { markdownSyntax } from "./syntax";

function note(text: string): EditorState {
  const at = text.indexOf("|");
  return EditorState.create({ doc: text.replace("|", ""), selection: EditorSelection.cursor(at), extensions: [markdownSyntax, frontmatterField] });
}
const here = (text: string) => inMath(note(text), note(text).selection.main.head);

test("openMath reads what is still open at the end of the text", () => {
  expect(openMath("a $x")).toBe("$");
  expect(openMath("a $x$ b")).toBeNull();
  expect(openMath("$$x")).toBe("$$");
  expect(openMath("$$\nx\n")).toBe("$$");
  expect(openMath("$$\nx\n$$\n")).toBeNull();
  expect(openMath("$x\n")).toBeNull();
  expect(openMath("it costs $5 and $10")).toBeNull();
  expect(openMath("it costs $5 and $x")).toBe("$");
  expect(openMath("\\$x")).toBeNull();
  expect(openMath("$2x")).toBe("$");
  expect(openMath("$2 +")).toBeNull();
});

test("openMath follows the parser: prose with a stray dollar is not math", () => {
  expect(openMath("Set `$PATH` then")).toBeNull();
  expect(openMath("raised $10M; the product")).toBeNull();
  expect(openMath("$5k and $3bn")).toBeNull();
  expect(openMath("5$ each")).toBeNull();
  expect(openMath("A$ 50 more")).toBeNull();
  expect(openMath("pay in $ or")).toBeNull();
  expect(openMath("a $")).toBe("$");
  expect(openMath("a $x")).toBe("$");
  expect(openMath("a `b` $x")).toBe("$");
  expect(openMath("a `$x` $y")).toBe("$");
});

test("inMath: formulas, unfinished formulas, and not code or prose", () => {
  expect(here("We raised $10M; the product |")).toBe(false);
  expect(here("Set `$PATH` then |")).toBe(false);
  expect(here("```\n$$\n```\nsum x|")).toBe(false);
  expect(here("%%\n$$\n%%\nsum x|")).toBe(false);
  expect(here("---\nk: $$\n---\nsum x|")).toBe(false);
  expect(here("text\n$$\nsum x|")).toBe(true);
  expect(here("Set `PATH\n$x` then sum x|")).toBe(false);
  expect(here("Note %% $x %% then sum x|")).toBe(false);
  expect(here("Note %% c %% then $x|")).toBe(true);
  expect(here("$x^2|$")).toBe(true);
  expect(here("$|$")).toBe(true);
  expect(here("$\\fr|")).toBe(true);
  expect(here("$$\n\\fr|\n$$")).toBe(true);
  expect(here("$$\n\\fr|")).toBe(true);
  expect(here("\\(x|\\)")).toBe(true);
  expect(here("plain |text")).toBe(false);
  expect(here("$x$ after |")).toBe(false);
  expect(here("`$x|`")).toBe(false);
  expect(here("```\n$x|\n```")).toBe(false);
  expect(here("it costs $5 and \\fr|")).toBe(false);
});

function listFor(text: string, explicit = false) {
  const state = note(text);
  return latexSource(new CompletionContext(state, state.selection.main.head, explicit));
}

test("the command list opens after a backslash and a letter in math only", () => {
  const r = listFor("$\\fr|$");
  expect(r?.from).toBe(1);
  expect(r?.options.some((o) => o.label === "\\frac")).toBe(true);
  expect(listFor("$\\|$")).toBeNull();
  expect(listFor("$\\|$", true)).not.toBeNull();
  expect(listFor("text \\fr|")).toBeNull();
  expect(listFor("`$\\fr|$`")).toBeNull();
});

test("a command typed out in full with nothing longer left does not hold Enter", () => {
  expect(listFor("$\\alpha|$")).toBeNull();
  expect(listFor("$\\in|$")).not.toBeNull();
  expect(listFor("$\\frac|$")).not.toBeNull();
});

/** The text a snippet writes, with each field showing its placeholder. */
function expand(template: string): { text: string; fields: number } {
  let state = EditorState.create({ doc: "" });
  snippet(template)({ state, dispatch: (tr) => (state = tr.state) }, null, 0, 0);
  return { text: state.doc.toString(), fields: (template.match(/\$\{/g) ?? []).length };
}

test("every command inserts the TeX it names", () => {
  for (const [name, insert] of LATEX_COMMANDS) {
    if (!insert) continue;
    const want = `\\${insert}`.replace(/\\\\([{}])/g, "\\$1").replace(/\$\{([^}]*)\}/g, "$1").replaceAll("\t", "  ");
    expect(expand(`\\${insert}`).text, name).toBe(want);
  }
  expect(expand("\\left\\\\{ ${} \\right\\\\}").text).toBe("\\left\\{  \\right\\}");
});

test("every command's example, and every shortcut's result, is TeX KaTeX reads", () => {
  const read = (tex: string) =>
    katex.renderToString(tex, { throwOnError: true, strict: "ignore", trust: false, output: "html" });
  for (const [name, , example] of LATEX_COMMANDS) {
    if (example === null) continue;
    expect(() => read(`\\${example ?? name}`), name).not.toThrow();
  }
  for (const { trigger, insert } of SHORTCUTS) {
    const tex = expand(insert).text.replace(/\\left\( {2}\\right\)/, "");
    expect(() => read(tex || "x"), trigger).not.toThrow();
  }
});

test("shortcut triggers are unique and the longest come first", () => {
  const triggers = SHORTCUTS.map((s) => s.trigger);
  expect(new Set(triggers).size).toBe(triggers.length);
  for (let i = 1; i < triggers.length; i++) expect(triggers[i - 1].length).toBeGreaterThanOrEqual(triggers[i].length);
});
