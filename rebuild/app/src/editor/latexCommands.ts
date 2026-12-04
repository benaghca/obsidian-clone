// The TeX commands offered after a backslash inside a formula, and the
// shortcuts that expand while typing one. Plain data, read by mathHelp.ts.

/**
 * A command: its name after the backslash, the text to insert when that is more than
 * the name (`${field}` is a place the caret goes, Tab moves to the next one), and a
 * formula that shows what it does in the list. `null` for the example hides the preview.
 */
export type LatexCommand = [name: string, insert?: string, example?: string | null];

const GREEK =
  "alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega";

const plain = (names: string) => names.split(" ").map((name): LatexCommand => [name]);

const MATRICES = ["matrix", "pmatrix", "bmatrix", "vmatrix", "Bmatrix"].map(
  (env): LatexCommand => [
    `begin{${env}}`,
    `begin{${env}}\n\t\${a} & \${b} \\\\\n\t\${c} & \${d}\n\\end{${env}}`,
    `begin{${env}} a & b \\\\ c & d \\end{${env}}`,
  ],
);

export const LATEX_COMMANDS: LatexCommand[] = [
  ...plain(GREEK),
  ["frac", "frac{${num}}{${den}}", "frac{a}{b}"],
  ["dfrac", "dfrac{${num}}{${den}}", "dfrac{a}{b}"],
  ["tfrac", "tfrac{${num}}{${den}}", "tfrac{a}{b}"],
  ["sqrt", "sqrt{${x}}", "sqrt{x}"],
  ["sqrt[n]", "sqrt[${n}]{${x}}", "sqrt[3]{x}"],
  ["binom", "binom{${n}}{${k}}", "binom{n}{k}"],
  ["sum", "sum_{${i=1}}^{${n}} ", "sum_{i=1}^{n}"],
  ["prod", "prod_{${i=1}}^{${n}} ", "prod_{i=1}^{n}"],
  ["int", "int_{${a}}^{${b}} ${f(x)}\\,dx", "int_a^b f(x)\\,dx"],
  ["iint"], ["oint"],
  ["lim", "lim_{${x \\to \\infty}} ", "lim_{x \\to \\infty}"],
  ...plain("infty partial nabla pm mp times div cdot circ bullet star"),
  ...plain("leq geq neq approx equiv sim simeq cong propto ll gg"),
  ...plain("in notin subset subseteq supset supseteq cup cap setminus emptyset"),
  ...plain("forall exists neg land lor implies iff"),
  ...plain("to gets mapsto rightarrow leftarrow Rightarrow Leftarrow Leftrightarrow uparrow downarrow"),
  ["xrightarrow", "xrightarrow{${text}}", "xrightarrow{f}"],
  ...plain("sin cos tan sec csc cot arcsin arccos arctan sinh cosh tanh log ln exp max min sup inf det arg gcd"),
  ["operatorname", "operatorname{${name}}", "operatorname{rank}"],
  ["hat", "hat{${x}}", "hat{x}"],
  ["bar", "bar{${x}}", "bar{x}"],
  ["vec", "vec{${v}}", "vec{v}"],
  ["dot", "dot{${x}}", "dot{x}"],
  ["ddot", "ddot{${x}}", "ddot{x}"],
  ["tilde", "tilde{${x}}", "tilde{x}"],
  ["widehat", "widehat{${x}}", "widehat{xy}"],
  ["overline", "overline{${x}}", "overline{AB}"],
  ["underline", "underline{${x}}", "underline{x}"],
  ["overbrace", "overbrace{${x}}^{${label}}", "overbrace{a+b}^{n}"],
  ["underbrace", "underbrace{${x}}_{${label}}", "underbrace{a+b}_{n}"],
  ["mathbb", "mathbb{${R}}", "mathbb{R}"],
  ["mathcal", "mathcal{${L}}", "mathcal{L}"],
  ["mathbf", "mathbf{${x}}", "mathbf{x}"],
  ["mathrm", "mathrm{${d}}", "mathrm{d}"],
  ["mathfrak", "mathfrak{${g}}", "mathfrak{g}"],
  ["text", "text{${words}}", "text{if }x"],
  ["left(", "left( ${} \\right)", "left( x \\right)"],
  ["left[", "left[ ${} \\right]", "left[ x \\right]"],
  // A snippet reads `\{` as an escaped brace, so a backslash before one is written twice.
  ["left\\{", "left\\\\{ ${} \\right\\\\}", "left\\{ x \\right\\}"],
  ["left|", "left| ${} \\right|", "left| x \\right|"],
  ["langle", "langle ${} \\rangle", "langle x \\rangle"],
  ["lfloor", "lfloor ${} \\rfloor", "lfloor x \\rfloor"],
  ["lceil", "lceil ${} \\rceil", "lceil x \\rceil"],
  ...plain("ldots cdots vdots ddots quad qquad hbar ell Re Im angle perp parallel therefore because aleph"),
  ["boxed", "boxed{${x}}", "boxed{x=1}"],
  ["cancel", "cancel{${x}}", "cancel{x}"],
  ["color", "color{${red}}{${x}}", "color{red}{x}"],
  ["tag", "tag{${}}", null],
  ["ce", "ce{${H2O}}", "ce{2H2 + O2 -> 2H2O}"],
  ["pu", "pu{${9.81 m/s^2}}", "pu{9.81 m/s^2}"],
  ...MATRICES,
  ["begin{cases}", "begin{cases}\n\t${x} & \\text{if } ${cond} \\\\\n\t${y} & \\text{otherwise}\n\\end{cases}", "begin{cases} x & \\text{if } c \\\\ y & \\text{else} \\end{cases}"],
  ["begin{aligned}", "begin{aligned}\n\t${a} &= ${b} \\\\\n\t&= ${c}\n\\end{aligned}", "begin{aligned} a &= b \\\\ &= c \\end{aligned}"],
];

/**
 * Typed inside a formula, these expand at once. `word` ones only fire at the start of a
 * word, so `\sum` stays as typed; the others (`xsr` → `x^{2}`) work straight after a name.
 * `${}` is a place the caret goes, Tab moves on.
 */
export interface Shortcut {
  trigger: string;
  insert: string;
  word?: boolean;
}

const s = (trigger: string, insert: string, word = false): Shortcut => ({ trigger, insert, word });

const GREEK_KEYS: [string, string][] = [
  ["a", "alpha"], ["b", "beta"], ["g", "gamma"], ["G", "Gamma"], ["d", "delta"], ["D", "Delta"], ["e", "epsilon"], ["z", "zeta"], ["h", "eta"],
  ["t", "theta"], ["T", "Theta"], ["i", "iota"], ["k", "kappa"], ["l", "lambda"], ["L", "Lambda"], ["m", "mu"], ["n", "nu"], ["x", "xi"],
  ["p", "pi"], ["P", "Pi"], ["r", "rho"], ["s", "sigma"], ["S", "Sigma"], ["u", "upsilon"], ["f", "phi"], ["F", "Phi"], ["c", "chi"],
  ["y", "psi"], ["Y", "Psi"], ["o", "omega"], ["O", "Omega"],
];

export const SHORTCUTS: Shortcut[] = [
  s("//", "\\frac{${}}{${}}${}"),
  s("sq", "\\sqrt{${}}${}", true),
  s("td", "^{${}}${}"),
  s("__", "_{${}}${}"),
  s("sr", "^{2}"),
  s("cb", "^{3}"),
  s("invs", "^{-1}"),
  s("ooo", "\\infty", true),
  s("...", "\\dots"),
  s("<=", "\\le "),
  s(">=", "\\ge "),
  s("!=", "\\neq "),
  s("->", "\\to "),
  s("<->", "\\leftrightarrow "),
  s("=>", "\\implies "),
  s("=<", "\\impliedby "),
  s("~~", "\\approx "),
  s("xx", "\\times ", true),
  s("**", "\\cdot "),
  s("+-", "\\pm "),
  s("-+", "\\mp "),
  s("inn", "\\in ", true),
  s("notin", "\\notin ", true),
  s("sub=", "\\subseteq "),
  s("AA", "\\forall ", true),
  s("EE", "\\exists ", true),
  s("RR", "\\mathbb{R}", true),
  s("NN", "\\mathbb{N}", true),
  s("ZZ", "\\mathbb{Z}", true),
  s("QQ", "\\mathbb{Q}", true),
  s("CC", "\\mathbb{C}", true),
  s("hat", "\\hat{${}}${}", true),
  s("bar", "\\overline{${}}${}", true),
  s("vec", "\\vec{${}}${}", true),
  s("dot", "\\dot{${}}${}", true),
  s("tilde", "\\tilde{${}}${}", true),
  s("bf", "\\mathbf{${}}${}", true),
  s("cal", "\\mathcal{${}}${}", true),
  s("text", "\\text{${}}${}", true),
  s("sum", "\\sum_{${i=1}}^{${n}} ${}", true),
  s("prod", "\\prod_{${i=1}}^{${n}} ${}", true),
  s("lim", "\\lim_{${n} \\to ${\\infty}} ${}", true),
  s("dint", "\\int_{${a}}^{${b}} ${} \\, d${x}", true),
  s("par", "\\frac{\\partial ${y}}{\\partial ${x}} ${}", true),
  s("lr(", "\\left( ${} \\right)${}", true),
  s("lr[", "\\left[ ${} \\right]${}", true),
  s("lr|", "\\left| ${} \\right|${}", true),
  s("pmat", "\\begin{pmatrix} ${} \\end{pmatrix}${}", true),
  s("case", "\\begin{cases} ${} \\end{cases}${}", true),
  ...GREEK_KEYS.map(([key, name]) => s(`@${key}`, `\\${name}`)),
  s(":e", "\\varepsilon"),
  s(":f", "\\varphi"),
  s(":t", "\\vartheta"),
].sort((a, b) => b.trigger.length - a.trigger.length);

/** Outside a formula, a word followed by Tab: `mk` makes `$…$`, `dm` a `$$` block. */
export const TAB_WORDS: [word: string, insert: string][] = [
  ["mk", "$${}$${}"],
  ["dm", "$$\n${}\n$$${}"],
];
