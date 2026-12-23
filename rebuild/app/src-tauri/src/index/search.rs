//! Search evaluation over indexed text/tags/properties. The TS searchVault reference is the spec.
//! Results retain BTreeMap path order; locale sorting/exclusions belong to the frontend.
use super::parse::Note;
use super::props::PropertyValue;
use super::query::{parse_query, Field, Query, TaskKind};
use super::regions::{blocks, sections, tasks};
use regex::{Regex, RegexBuilder};
use super::tags::is_js_space;
use super::{basename, is_note_path, nameless_md, Index, Node};
use crate::model::{EmbeddedHit, SearchLine, SearchNote, SearchSpan};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::mem;
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[cfg(test)]
thread_local! {
    static SEARCH_NOTE_HOOK: RefCell<Option<Box<dyn FnMut(usize)>>> = const { RefCell::new(None) };
}

/// Test hook called once per note a scan is about to read, after the cancel check.
#[cfg(test)]
pub(crate) fn set_search_note_hook(hook: Option<Box<dyn FnMut(usize)>>) {
    SEARCH_NOTE_HOOK.with(|cell| *cell.borrow_mut() = hook);
}

fn on_search_note(index: usize) {
    #[cfg(test)]
    SEARCH_NOTE_HOOK.with(|cell| {
        if let Some(hook) = cell.borrow_mut().as_mut() {
            hook(index);
        }
    });
    #[cfg(not(test))]
    let _ = index;
}

/// Steps one note may spend inside regular-expression matching before the scan stops.
const STEP_BUDGET: u64 = 2_000_000;

/// Time one note may spend in the all-matches loops (`scan_regex`, `per_line_spans`).
/// One `find_at` can read to the end of the text, and the bytes it reads are not
/// visible from outside the regex crate, so `/(.*x)?/s` over a long note is O(n²)
/// while costing only n steps. The clock bounds that work; ordinary patterns are
/// linear and stay far below it. Snippets need only a few lines, so they get less.
const SCAN_TIME: Duration = Duration::from_millis(250);
const SNIPPET_SCAN_TIME: Duration = Duration::from_millis(25);

/// Per-thread budget and cancel hook for the scan currently on this thread.
/// `data` points at the closure `arm_gate` borrowed. [`GateGuard`] keeps that borrow alive.
struct Gate {
    armed: bool,
    steps: u64,
    dead: bool,
    /// This note's budget is spent. Its scan stops, but the request is not cancelled:
    /// lines and counts found so far are kept, and the next note starts fresh.
    over: bool,
    /// When this note's first all-matches loop started.
    scan_start: Option<Instant>,
    /// Embedded snippets stop after the page's line and span caps.
    snippet: bool,
    data: *mut (),
    call: fn(*mut ()) -> bool,
}

fn live_noop(_: *mut ()) -> bool {
    true
}

fn live_call<F: FnMut() -> bool>(data: *mut ()) -> bool {
    unsafe { (*data.cast::<F>())() }
}

fn fresh_gate() -> Gate {
    Gate {
        armed: false,
        steps: 0,
        dead: false,
        over: false,
        scan_start: None,
        snippet: false,
        data: std::ptr::null_mut(),
        call: live_noop,
    }
}

thread_local! {
    static GATE: RefCell<Gate> = RefCell::new(fresh_gate());
}

struct GateGuard {
    prev: Gate,
}

impl Drop for GateGuard {
    fn drop(&mut self) {
        let prev = mem::replace(&mut self.prev, fresh_gate());
        GATE.with(|cell| *cell.borrow_mut() = prev);
    }
}

fn arm_gate<F: FnMut() -> bool>(live: &mut F, snippet: bool) -> GateGuard {
    let data = live as *mut F as *mut ();
    GATE.with(|cell| {
        let prev = mem::replace(
            &mut *cell.borrow_mut(),
            Gate {
                armed: true,
                steps: 0,
                dead: false,
                over: false,
                scan_start: None,
                snippet,
                data,
                call: live_call::<F>,
            },
        );
        GateGuard { prev }
    })
}

enum GateStep {
    Ok,
    Stop,
    Ask(*mut (), fn(*mut ()) -> bool),
}

fn charge(cost: u64) -> bool {
    let step = GATE.with(|cell| {
        let mut gate = cell.borrow_mut();
        if !gate.armed {
            return GateStep::Ok;
        }
        if gate.dead || gate.over {
            return GateStep::Stop;
        }
        gate.steps = gate.steps.saturating_add(cost.max(1));
        if gate.steps > STEP_BUDGET {
            gate.over = true;
            return GateStep::Stop;
        }
        GateStep::Ask(gate.data, gate.call)
    });
    match step {
        GateStep::Ok => true,
        GateStep::Stop => false,
        GateStep::Ask(data, call) => {
            let ok = call(data);
            if !ok {
                GATE.with(|cell| cell.borrow_mut().dead = true);
            }
            ok
        }
    }
}

/// One cancel check that does not spend the step budget. Word scans use only this.
fn gate_alive() -> bool {
    let step = GATE.with(|cell| {
        let gate = cell.borrow();
        if !gate.armed {
            return GateStep::Ok;
        }
        if gate.dead {
            return GateStep::Stop;
        }
        GateStep::Ask(gate.data, gate.call)
    });
    match step {
        GateStep::Ok => true,
        GateStep::Stop => false,
        GateStep::Ask(data, call) => {
            let ok = call(data);
            if !ok {
                GATE.with(|cell| cell.borrow_mut().dead = true);
            }
            ok
        }
    }
}

/// One step of an all-matches loop: the step budget, then this note's scan clock.
fn charge_scan() -> bool {
    let late = GATE.with(|cell| {
        let mut gate = cell.borrow_mut();
        if !gate.armed || gate.dead || gate.over {
            return false;
        }
        let limit = if gate.snippet { SNIPPET_SCAN_TIME } else { SCAN_TIME };
        if gate.scan_start.get_or_insert_with(Instant::now).elapsed() > limit {
            gate.over = true;
            return true;
        }
        false
    });
    !late && charge(1)
}

/// This note's work stopped: cancelled, or its budget is spent.
fn gate_dead() -> bool {
    GATE.with(|cell| {
        let gate = cell.borrow();
        gate.dead || gate.over
    })
}

/// The request itself was cancelled (or stopped while deciding which notes match).
fn gate_cancelled() -> bool {
    GATE.with(|cell| cell.borrow().dead)
}

/// Each note gets its own budget. A cancelled scan stays stopped.
fn gate_reset_steps() {
    GATE.with(|cell| {
        let mut gate = cell.borrow_mut();
        if gate.armed && !gate.dead {
            gate.steps = 0;
            gate.over = false;
            gate.scan_start = None;
        }
    });
}

fn snippet_scan() -> bool {
    GATE.with(|cell| {
        let gate = cell.borrow();
        gate.armed && gate.snippet
    })
}

/// Notes shared so a scan can run after the vault lock is dropped.
pub(crate) struct NoteSnap {
    notes: Arc<Vec<(Arc<str>, Arc<Node>)>>,
}

impl Index {
    pub(crate) fn search_snap(&self) -> NoteSnap {
        NoteSnap {
            notes: self.files.cached_search_notes(),
        }
    }

    /// Notes and attachments, still without directories. Query blocks use this.
    /// The search view keeps [`search_snap`], which is notes only.
    pub(crate) fn search_embedded_snap(&self) -> EmbedSnap {
        EmbedSnap {
            files: self.files.cached_search_files(),
        }
    }
}

/// Files a query block can name. Directories stay out. A search-view snapshot does not use this.
pub(crate) struct EmbedSnap {
    files: Arc<Vec<(Arc<str>, Arc<Node>)>>,
}

impl EmbedSnap {
    pub(crate) fn search_embedded(
        &self,
        query: &str,
        live: impl FnMut() -> bool,
    ) -> Result<Vec<EmbeddedHit>, ()> {
        embedded_rows(
            self.files
                .iter()
                .map(|(path, node)| (path.as_ref(), node.as_ref())),
            query,
            live,
        )
    }
}

impl NoteSnap {
    #[cfg(test)]
    pub(crate) fn same_list(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.notes, &other.notes)
    }

    pub(crate) fn search_notes(
        &self,
        query: &str,
        match_case: bool,
        live: impl FnMut() -> bool,
    ) -> Result<Vec<SearchNote>, ()> {
        search_note_rows(
            self.notes
                .iter()
                .map(|(path, node)| (path.as_ref(), node.as_ref())),
            query,
            match_case,
            live,
        )
    }

    /// Notes-only page. The command uses [`EmbedSnap`]; this stays so a test can show
    /// an attachment is absent from the search-view snapshot.
    #[cfg(test)]
    pub(crate) fn search_embedded(
        &self,
        query: &str,
        live: impl FnMut() -> bool,
    ) -> Result<Vec<EmbeddedHit>, ()> {
        embedded_rows(
            self.notes
                .iter()
                .map(|(path, node)| (path.as_ref(), node.as_ref())),
            query,
            live,
        )
    }
}

fn search_note_rows<'a>(
    notes: impl Iterator<Item = (&'a str, &'a Node)>,
    query: &str,
    match_case: bool,
    mut live: impl FnMut() -> bool,
) -> Result<Vec<SearchNote>, ()> {
    let Some(q) = parse_query(query, match_case) else {
        return Ok(Vec::new());
    };
    let _gate = arm_gate(&mut live, false);
    let plan = Plan::new(&q, match_case);
    let mut out = Vec::new();
    let mut seen = 0usize;
    for (path, node) in notes {
        if !gate_alive() {
            return Err(());
        }
        gate_reset_steps();
        on_search_note(seen);
        seen += 1;
        let mut eval = Evaluation::new(&plan, path, &node.note);
        let passes = eval.passes(&q);
        // A stop while deciding the match would make the answer wrong, so it cancels.
        if gate_dead() {
            return Err(());
        }
        if !passes {
            continue;
        }
        // A query with no highlight and no regex still matches; its count stays 0.
        // `meeting` has highlights and no extra spans, so it keeps the word-count path.
        let count = if plan.highlights.is_empty() && !plan.extra {
            0
        } else {
            let shown = eval.shown_lines();
            eval.match_count(&shown)
        };
        out.push(SearchNote {
            path: path.to_string(),
            count,
        });
        // A spent budget while counting keeps the count so far; only a cancel stops.
        if gate_cancelled() {
            return Err(());
        }
    }
    Ok(out)
}

impl Index {
    /// Full walk. Tests compare a snapshot with this. The command uses [`NoteSnap`].
    #[cfg(test)]
    pub fn search_notes(&self, query: &str, match_case: bool) -> Vec<SearchNote> {
        search_note_rows(
            self.files
                .iter()
                .filter(|(path, node)| !node.is_dir && is_note_path(path))
                .map(|(path, node)| (path.as_str(), node)),
            query,
            match_case,
            || true,
        )
        .expect("an uncancellable search stopped")
    }

    pub fn search_lines(
        &self,
        query: &str,
        match_case: bool,
        paths: &[String],
        limit: u32,
    ) -> BTreeMap<String, Vec<SearchLine>> {
        let Some(q) = parse_query(query, match_case) else {
            return BTreeMap::new();
        };
        let mut found = BTreeMap::new();
        if limit == 0 {
            return found;
        }
        let mut live = || true;
        let _gate = arm_gate(&mut live, false);
        let plan = Plan::new(&q, match_case);
        for path in paths {
            if gate_cancelled() || found.contains_key(path) || !is_note_path(path) {
                if gate_cancelled() {
                    break;
                }
                continue;
            }
            gate_reset_steps();
            let Some(node) = self.files.get(path).filter(|n| !n.is_dir) else {
                continue;
            };
            let mut eval = Evaluation::new(&plan, path, &node.note);
            if !eval.passes(&q) {
                if gate_dead() {
                    break;
                }
                continue;
            }
            let lines: Vec<_> = eval
                .shown_lines()
                .into_iter()
                .take(limit as usize)
                .map(|(line, text)| {
                    // Regex and per-term case keep at most SPAN_CAP native spans.
                    // A plain word query sends its spans only when they all fit. Past the cap
                    // the page's own highlighter marks every occurrence, which the cap would clip.
                    let spans = if plan.extra {
                        eval.display_spans(line, text, SPAN_CAP)
                    } else {
                        let spans = eval.display_spans(line, text, SPAN_CAP + 1);
                        if spans.len() > SPAN_CAP { Vec::new() } else { spans }
                    };
                    SearchLine {
                        line,
                        text: text.to_string(),
                        spans,
                    }
                })
                .collect();
            if !lines.is_empty() {
                found.insert(path.clone(), lines);
            }
            if gate_cancelled() {
                break;
            }
        }
        found
    }

    /// Query blocks. Case-insensitive, attachments included, folders omitted.
    #[cfg(test)]
    pub fn search_embedded(&self, query: &str) -> Result<Vec<EmbeddedHit>, ()> {
        self.search_embedded_live(query, || true)
    }

    #[cfg(test)]
    fn search_embedded_live(
        &self,
        query: &str,
        live: impl FnMut() -> bool,
    ) -> Result<Vec<EmbeddedHit>, ()> {
        embedded_rows(
            self.files.iter().map(|(path, node)| (path.as_str(), node)),
            query,
            live,
        )
    }

    pub fn search_match(&self, queries: &[String]) -> Vec<Vec<String>> {
        let mut live = || true;
        let _gate = arm_gate(&mut live, false);
        queries
            .iter()
            .map(|query| {
                let Some(q) = parse_query(query, false) else {
                    return Vec::new();
                };
                let plan = Plan::new(&q, false);
                self.files
                    .iter()
                    .filter(|(_, n)| !n.is_dir)
                    .filter_map(|(path, node)| {
                        if gate_dead() {
                            return None;
                        }
                        gate_reset_steps();
                        Evaluation::new(&plan, path, &node.note)
                            .passes(&q)
                            .then(|| path.clone())
                    })
                    .collect()
            })
            .collect()
    }

    /// Also used by the parity runner for attachments with Match case on.
    #[cfg(test)]
    pub(super) fn passes(&self, path: &str, q: &Query, match_case: bool) -> bool {
        let mut live = || true;
        let _gate = arm_gate(&mut live, false);
        let plan = Plan::new(q, match_case);
        self.files
            .get(path)
            .is_some_and(|node| !node.is_dir && Evaluation::new(&plan, path, &node.note).passes(q))
    }
}

fn text_of(q: &Query) -> Option<Cow<'_, str>> {
    match q {
        Query::Term {
            text,
            field: Field::Any | Field::Content,
            ..
        } => Some(Cow::Borrowed(text)),
        Query::Term {
            text,
            field: Field::Tag,
            ..
        } => Some(Cow::Owned(format!("#{text}"))),
        _ => None,
    }
}

fn leaves<'a>(q: &'a Query, negated: bool, out: &mut Vec<(&'a Query, bool)>) {
    match q {
        Query::And { parts } | Query::Or { parts } => {
            for p in parts {
                leaves(p, negated, out);
            }
        }
        Query::Not { part } => leaves(part, !negated, out),
        _ => out.push((q, negated)),
    }
}

/// termsOf includes negated terms and nested line groups, but not property-value terms.
fn terms_of(q: &Query, out: &mut Vec<String>, seen: &mut HashSet<String>) {
    match q {
        Query::And { parts } | Query::Or { parts } => {
            for p in parts {
                terms_of(p, out, seen);
            }
        }
        Query::Not { part } | Query::Line { part } | Query::Section { part } | Query::Block { part } => {
            terms_of(part, out, seen)
        }
        Query::Task { part, .. } => {
            if let Some(part) = part {
                terms_of(part, out, seen);
            }
        }
        _ => {
            if let Some(text) = text_of(q).filter(|s| !s.is_empty()) {
                if seen.insert(text.to_string()) {
                    out.push(text.into_owned());
                }
            }
        }
    }
}

fn highlights_of(q: &Query, out: &mut Vec<String>, seen: &mut HashSet<String>) {
    let mut all = Vec::new();
    leaves(q, false, &mut all);
    for (leaf, negated) in all {
        if negated {
            continue;
        }
        match leaf {
            Query::Line { part } | Query::Section { part } | Query::Block { part } => {
                highlights_of(part, out, seen)
            }
            Query::Task { part, .. } => {
                if let Some(part) = part {
                    highlights_of(part, out, seen);
                }
            }
            Query::Prop {
                value: Some(value), ..
            } => highlights_of(value, out, seen),
            _ => {
                if let Some(text) = text_of(leaf).filter(|s| !s.is_empty()) {
                    if seen.insert(text.to_string()) {
                        out.push(text.into_owned());
                    }
                }
            }
        }
    }
}

struct Needle {
    words: Vec<String>,
    whole: Option<String>,
}
impl Needle {
    fn new(text: &str, match_case: bool) -> Self {
        Self {
            words: text
                .split(is_js_space)
                .filter(|s| !s.is_empty())
                .map(str::to_lowercase)
                .collect(),
            whole: (match_case || text.contains(' ')).then(|| {
                if match_case {
                    text.to_string()
                } else {
                    text.to_lowercase()
                }
            }),
        }
    }
}
#[derive(Clone, Copy)]
struct Leaf<'q> {
    query: &'q Query,
    negated: bool,
    term: Option<usize>,
}
struct Plan<'q> {
    match_case: bool,
    needles: Vec<Needle>,
    ids: HashMap<String, usize>,
    leaves: Vec<Leaf<'q>>,
    line_groups: Vec<(&'q Query, Vec<usize>)>,
    highlights: Vec<String>,
    /// Compiled patterns, keyed `flags\0source`. Missing and `None` both match nothing.
    regexes: HashMap<String, Option<Regex>>,
    /// The query, so a shown line can count regex and per-term case spans.
    root: &'q Query,
    /// True when the count has to merge regex or per-term case spans into the word count.
    extra: bool,
}
impl<'q> Plan<'q> {
    fn new(q: &'q Query, match_case: bool) -> Self {
        let mut plan = Self {
            match_case,
            needles: Vec::new(),
            ids: HashMap::new(),
            leaves: Vec::new(),
            line_groups: Vec::new(),
            highlights: Vec::new(),
            regexes: HashMap::new(),
            root: q,
            extra: false,
        };
        plan.prepare(q);
        let mut all = Vec::new();
        leaves(q, false, &mut all);
        for (query, negated) in all {
            // file: and path: leaves have no text to look for, so they show no lines.
            let term = text_of(query).map(|text| plan.add(&text));
            plan.leaves.push(Leaf {
                query,
                negated,
                term,
            });
        }
        highlights_of(q, &mut plan.highlights, &mut HashSet::new());
        plan.highlights
            .sort_by_key(|s| std::cmp::Reverse(s.encode_utf16().count()));
        collect_regexes(q, &mut plan.regexes);
        plan.extra = has_extra_spans(q);
        plan
    }
    fn add(&mut self, text: &str) -> usize {
        if let Some(&id) = self.ids.get(text) {
            return id;
        }
        let id = self.needles.len();
        self.needles.push(Needle::new(text, self.match_case));
        self.ids.insert(text.to_string(), id);
        id
    }
    fn prepare(&mut self, q: &'q Query) {
        match q {
            Query::And { parts } | Query::Or { parts } => {
                for p in parts {
                    self.prepare(p);
                }
            }
            Query::Not { part } => self.prepare(part),
            Query::Line { part } => {
                let mut terms = Vec::new();
                terms_of(part, &mut terms, &mut HashSet::new());
                let ids = terms.iter().map(|t| self.add(t)).collect();
                self.line_groups.push((part, ids));
                self.prepare(part);
            }
            Query::Section { part } | Query::Block { part } => self.prepare(part),
            Query::Task { part, .. } => {
                if let Some(part) = part {
                    self.prepare(part);
                }
            }
            Query::Term { .. } => {
                if let Some(text) = text_of(q) {
                    self.add(&text);
                }
            }
            // Property values are not needles. A line: inside one never holds.
            Query::Prop { .. } | Query::Regex { .. } => {}
        }
    }
}

const MAX_REGEX: usize = 64;
const MAX_PATTERN: usize = 1024;
/// Search-view highlight payload. The match count is taken before this cap.
const SPAN_CAP: usize = 128;
const EMBED_NOTES: usize = 50;
const EMBED_LINES: usize = 5;
const EMBED_SCALARS: usize = 240;
const EMBED_SPANS: usize = 16;

/// `v`, a duplicate, or any other flag rejects the pattern. `g` `y` `d` do not change a match.
fn usable_flags(flags: &str) -> Option<String> {
    let mut seen = [false; 128];
    let mut out = String::new();
    for b in flags.bytes() {
        if b >= 128 || b == b'v' || seen[b as usize] || !b"dgimsuvy".contains(&b) {
            return None;
        }
        seen[b as usize] = true;
        if b == b'g' || b == b'y' || b == b'd' {
            continue;
        }
        out.push(b as char);
    }
    Some(out)
}

/// Lookaround, named groups, and backreferences. The linear engine cannot run them.
fn unsupported_syntax(source: &str) -> bool {
    let b = source.as_bytes();
    let mut i = 0;
    let mut class = false;
    while i < b.len() {
        let c = b[i];
        if c == b'\\' {
            if i + 1 >= b.len() {
                return false;
            }
            let n = b[i + 1];
            if !class && ((n.is_ascii_digit() && n != b'0') || n == b'k') {
                return true;
            }
            i += 2;
            continue;
        }
        if c == b'[' && !class {
            class = true;
            i += 1;
            continue;
        }
        if c == b']' && class {
            class = false;
            i += 1;
            continue;
        }
        if !class && c == b'(' {
            let rest = &source[i..];
            if rest.starts_with("(?=")
                || rest.starts_with("(?!")
                || rest.starts_with("(?<")
                || rest.starts_with("(?P=")
            {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// ASCII class bodies. Negated escapes become a nested class so they keep JS meaning inside `[...]`.
fn ascii_class(kind: char) -> Option<(&'static str, bool)> {
    match kind {
        'w' => Some(("A-Za-z0-9_", false)),
        'W' => Some(("A-Za-z0-9_", true)),
        'd' => Some(("0-9", false)),
        'D' => Some(("0-9", true)),
        's' => Some((" \t\n\r\u{000c}", false)),
        'S' => Some((" \t\n\r\u{000c}", true)),
        _ => None,
    }
}

/// One UTF-8-safe pattern. Without `u`, `\w\W\d\D\s\S` are ASCII both inside and outside classes.
/// A `[` already inside a class is escaped so the crate does not open a nested class of its own.
/// `]` right after `[` or `[^` stays a literal. The first later `]` closes the class.
fn translate_ascii_classes(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut chars = source.chars().peekable();
    let mut class = false;
    let mut at_start = false;
    while let Some(c) = chars.next() {
        if c == '\\' {
            let Some(n) = chars.next() else {
                out.push('\\');
                break;
            };
            if n == '\\' {
                out.push('\\');
                out.push('\\');
                at_start = false;
                continue;
            }
            if let Some((body, neg)) = ascii_class(n) {
                at_start = false;
                if class && !neg {
                    out.push_str(body);
                } else if neg {
                    out.push_str("[^");
                    out.push_str(body);
                    out.push(']');
                } else {
                    out.push('[');
                    out.push_str(body);
                    out.push(']');
                }
                continue;
            }
            out.push('\\');
            out.push(n);
            at_start = false;
            continue;
        }
        if c == '[' && !class {
            class = true;
            at_start = true;
            out.push('[');
            if chars.peek() == Some(&'^') {
                out.push('^');
                chars.next();
            }
            continue;
        }
        if c == '[' && class {
            out.push('\\');
            out.push('[');
            at_start = false;
            continue;
        }
        if c == ']' && class {
            if at_start {
                out.push(']');
                at_start = false;
                continue;
            }
            class = false;
            out.push(']');
            continue;
        }
        at_start = false;
        out.push(c);
    }
    out
}

fn compile_regex(source: &str, flags: &str) -> Option<Regex> {
    if source.is_empty() || source.len() > MAX_PATTERN || unsupported_syntax(source) {
        return None;
    }
    let flags = usable_flags(flags)?;
    // One Unicode compile. Without `u`, class escapes are rewritten first so `\w` stays ASCII
    // while `.` and `[^x]` still match a whole scalar.
    let translated;
    let pattern = if flags.contains('u') {
        source
    } else {
        translated = translate_ascii_classes(source);
        translated.as_str()
    };
    RegexBuilder::new(pattern)
        .case_insensitive(flags.contains('i'))
        .multi_line(flags.contains('m'))
        .dot_matches_new_line(flags.contains('s'))
        .unicode(true)
        .size_limit(1 << 20)
        .dfa_size_limit(1 << 20)
        .build()
        .ok()
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RegexStatus {
    Ready,
    Unsupported,
    Invalid,
}

#[cfg(test)]
fn regex_status(source: &str, flags: &str) -> RegexStatus {
    if unsupported_syntax(source) {
        return RegexStatus::Unsupported;
    }
    if compile_regex(source, flags).is_some() {
        RegexStatus::Ready
    } else {
        RegexStatus::Invalid
    }
}

fn collect_regexes(q: &Query, out: &mut HashMap<String, Option<Regex>>) {
    match q {
        Query::And { parts } | Query::Or { parts } => {
            for p in parts {
                collect_regexes(p, out);
            }
        }
        Query::Not { part } | Query::Line { part } | Query::Section { part } | Query::Block { part } => {
            collect_regexes(part, out);
        }
        Query::Task { part, .. } => {
            if let Some(part) = part {
                collect_regexes(part, out);
            }
        }
        Query::Prop { value, .. } => {
            if let Some(value) = value {
                collect_regexes(value, out);
            }
        }
        Query::Regex { source, flags, .. } => {
            let key = format!("{flags}\0{source}");
            if out.contains_key(&key) || out.len() >= MAX_REGEX {
                return;
            }
            out.insert(key, compile_regex(source, flags));
        }
        Query::Term { .. } => {}
    }
}

fn regex_of<'a>(plan: &'a Plan<'_>, source: &str, flags: &str) -> Option<&'a Regex> {
    plan.regexes
        .get(&format!("{flags}\0{source}"))
        .and_then(|re| re.as_ref())
}

/// Words a matching line must contain, when that set cannot drop a valid line.
/// `None` means every line has to be read.
fn text_cover<'a>(q: &'a Query) -> Option<Vec<&'a str>> {
    match q {
        Query::Term {
            text,
            field: Field::Any | Field::Content,
            sensitive: None,
            ..
        } if !text.is_empty() => Some(vec![text.as_str()]),
        Query::And { parts } => {
            for part in parts {
                if let Some(words) = text_cover(part) {
                    return Some(words);
                }
            }
            None
        }
        Query::Or { parts } => {
            let mut all = Vec::new();
            for part in parts {
                all.extend(text_cover(part)?);
            }
            Some(all)
        }
        _ => None,
    }
}

fn direct_part(q: &Query) -> Option<&Query> {
    match q {
        Query::Section { part } | Query::Block { part } | Query::Line { part } => Some(part),
        Query::Task { part, .. } => part.as_deref(),
        _ => None,
    }
}

fn same_scope(a: &Query, b: &Query) -> bool {
    match (a, b) {
        (Query::Section { .. }, Query::Section { .. }) | (Query::Block { .. }, Query::Block { .. }) => true,
        // A different task kind is a real predicate. Unwrapping it would drop todo versus done.
        (Query::Task { kind: left, .. }, Query::Task { kind: right, .. }) => left == right,
        _ => false,
    }
}

/// Nested operators of the same kind unwrap. The first different node is what remains.
fn unwrap_same(q: &Query) -> Option<&Query> {
    let mut inner = direct_part(q);
    while let Some(node) = inner {
        if !same_scope(q, node) {
            return Some(node);
        }
        inner = direct_part(node);
    }
    None
}

fn has_positive(q: &Query) -> bool {
    let mut all = Vec::new();
    leaves(q, false, &mut all);
    for (leaf, negated) in all {
        if negated {
            continue;
        }
        match leaf {
            Query::Term { .. } => {
                if text_of(leaf).is_some_and(|t| !t.is_empty()) {
                    return true;
                }
            }
            Query::Regex {
                field: Field::Any | Field::Content,
                ..
            } => return true,
            Query::Line { part } | Query::Section { part } | Query::Block { part } => {
                if has_positive(part) {
                    return true;
                }
            }
            Query::Task { part, .. } => {
                if part.as_deref().is_some_and(has_positive) {
                    return true;
                }
            }
            Query::Prop { value, .. } => {
                if value.as_deref().is_some_and(has_positive) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

/// True when a shown line's count has spans besides the ordinary highlight words.
fn has_extra_spans(q: &Query) -> bool {
    match q {
        Query::And { parts } | Query::Or { parts } => parts.iter().any(has_extra_spans),
        Query::Not { .. } => false,
        Query::Line { part } | Query::Section { part } | Query::Block { part } => has_extra_spans(part),
        Query::Task { part, .. } => part.as_deref().is_some_and(has_extra_spans),
        Query::Prop { value, .. } => value.as_deref().is_some_and(has_extra_spans),
        Query::Term { sensitive, field, text, .. } => {
            sensitive.is_some()
                && !text.is_empty()
                && matches!(field, Field::Any | Field::Content)
        }
        Query::Regex {
            field: Field::Any | Field::Content,
            ..
        } => true,
        Query::Regex { .. } => false,
    }
}

struct Evaluation<'a, 'q> {
    plan: &'a Plan<'q>,
    /// The path as stored. File and path regexes use this.
    raw_path: &'a str,
    /// Lowercased when Match case is off, so the old term path stays allocation-free.
    path: Cow<'a, str>,
    note: &'a Note,
    hits: Vec<Option<Vec<usize>>>,
    line_hits: Vec<Option<Vec<usize>>>,
    /// The section, block, or task being tested, as indexes into `note.lines`.
    scope: Option<(usize, usize)>,
    /// Nested section, block, and task queries. Past 32, a region does not match.
    depth: u32,
    /// Byte spans of content and line regular expressions on each note line.
    /// `shown_lines` fills this so the count and the highlight share one pass.
    regex_spans: Vec<Vec<(usize, usize)>>,
    /// `region_ranges` answers by (scope, query node, depth). Inside a scope, `sections()`
    /// returns the scope's own section and every deeper one, so nested `section:` queries
    /// reach the same (scope, node) along many paths. Without this, the work grows
    /// combinatorially with nesting depth.
    /// Entries are shared slices, so a memo hit is a reference count, not a copy.
    region_memo: HashMap<RegionKey, Rc<[(usize, usize)]>>,
    /// The sections, blocks or tasks of a scope, by (scope, region kind). A pure function of
    /// the scope's lines, so nested queries split each scope once.
    split_memo: HashMap<((usize, usize), u8), Vec<(usize, usize)>>,
    /// Word-term answers by (scope, query node). A term reads only its scope, the plan and the note.
    term_memo: HashMap<(Option<(usize, usize)>, usize), bool>,
    /// (region, query node, in_line) already covered by this `shown_lines` call. Every write
    /// there is `out[i] = line i's text`, so a repeat writes nothing new.
    cover_seen: HashSet<((usize, usize), usize, bool)>,
    /// (region, query node, in_line) already walked by this `collect_regex_spans` call.
    /// A repeat would only add duplicate spans, which the overlap merge drops.
    spans_seen: HashSet<(Option<(usize, usize)>, usize, bool)>,
}

type RegionKey = (Option<(usize, usize)>, usize, u32);

#[cfg(test)]
thread_local! {
    /// Tests turn the region memo and seen sets off to compare against the plain walk.
    static REGION_MEMO_OFF: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// The most `region_memo` entries one `Evaluation` held on this thread, for memory tests.
    static REGION_MEMO_PEAK: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn memo_on() -> bool {
    #[cfg(test)]
    return !REGION_MEMO_OFF.with(|off| off.get());
    #[cfg(not(test))]
    true
}

fn node_key(q: &Query) -> usize {
    q as *const Query as usize
}
impl<'a, 'q> Evaluation<'a, 'q> {
    fn new(plan: &'a Plan<'q>, path: &'a str, note: &'a Note) -> Self {
        Self {
            plan,
            raw_path: path,
            path: if plan.match_case {
                Cow::Borrowed(path)
            } else {
                Cow::Owned(path.to_lowercase())
            },
            note,
            hits: vec![None; plan.needles.len()],
            line_hits: vec![None; plan.line_groups.len()],
            scope: None,
            depth: 0,
            regex_spans: Vec::new(),
            region_memo: HashMap::new(),
            split_memo: HashMap::new(),
            term_memo: HashMap::new(),
            cover_seen: HashSet::new(),
            spans_seen: HashSet::new(),
        }
    }
    /// termLines: case-insensitive per-word prefilter ALWAYS runs, including Match case.
    fn term_lines(&mut self, id: usize) -> &[usize] {
        self.hits[id].get_or_insert_with(|| {
            let needle = &self.plan.needles[id];
            self.note
                .lines
                .iter()
                .enumerate()
                .filter(|(_, line)| {
                    needle.words.iter().all(|w| line.lower.contains(w))
                        && needle.whole.as_ref().is_none_or(|text| {
                            (if self.plan.match_case {
                                &line.text
                            } else {
                                &line.lower
                            })
                            .contains(text)
                        })
                })
                .map(|(i, _)| i)
                .collect()
        })
    }
    /// One line of a `line:` group. File, path, tag, and property tests use the note.
    fn line_holds(&self, q: &Query, raw: &str, lower: &str) -> bool {
        match q {
            Query::And { parts } => parts.iter().all(|p| self.line_holds(p, raw, lower)),
            Query::Or { parts } => parts.iter().any(|p| self.line_holds(p, raw, lower)),
            Query::Not { part } => !self.line_holds(part, raw, lower),
            Query::Term {
                text,
                field,
                sensitive,
                ..
            } => match field {
                Field::File => basename(&self.folded_path(*sensitive)).contains(text),
                Field::Path => self.folded_path(*sensitive).contains(text),
                Field::Tag => self.note.tags.iter().any(|tag| {
                    let lower = tag.to_lowercase();
                    lower == *text
                        || lower
                            .strip_prefix(text)
                            .is_some_and(|tail| tail.starts_with('/'))
                }),
                Field::Any | Field::Content => {
                    term_holds(text, *sensitive, self.plan.match_case, raw, lower)
                }
            },
            Query::Regex { source, flags, field } => {
                let Some(re) = regex_of(self.plan, source, flags) else {
                    return false;
                };
                match field {
                    Field::File => regex_is_match(re, basename(self.raw_path)),
                    Field::Path => regex_is_match(re, self.raw_path),
                    Field::Tag => self.note.tags.iter().any(|tag| regex_is_match(re, tag)),
                    Field::Any | Field::Content => regex_is_match(re, raw),
                }
            }
            Query::Prop { key, value } => self.note.props.as_ref().is_some_and(|fm| {
                fm.props.iter().any(|p| {
                    p.key.to_lowercase() == *key
                        && value.as_ref().is_none_or(|inner| {
                            let test = |text: &str| {
                                let folded = text.to_lowercase();
                                prop_holds(inner, text, &folded, self.plan)
                            };
                            match &p.value {
                                PropertyValue::Text(s) => test(s),
                                PropertyValue::Checkbox(b) => test(if *b { "true" } else { "false" }),
                                PropertyValue::List(items) => items.iter().any(|s| test(s)),
                            }
                        })
                })
            }),
            Query::Line { .. } | Query::Section { .. } | Query::Block { .. } | Query::Task { .. } => {
                false
            }
        }
    }
    fn cached_line_indexes(&mut self, q: &Query) -> Vec<usize> {
        let group = self
            .plan
            .line_groups
            .iter()
            .position(|(part, _)| std::ptr::eq(*part, q))
            .expect("prepared line group");
        if let Some(hit) = &self.line_hits[group] {
            return hit.clone();
        }
        let cover = text_cover(q);
        let mut seen = vec![false; self.note.lines.len()];
        let mut scan_all = cover.is_none();
        if let Some(words) = &cover {
            for word in words {
                let Some(&id) = self.plan.ids.get(*word) else {
                    scan_all = true;
                    break;
                };
                for &i in self.term_lines(id) {
                    seen[i] = true;
                }
            }
        }
        if scan_all {
            seen.fill(true);
        }
        let mut hits = Vec::new();
        for (i, yes) in seen.into_iter().enumerate() {
            if !yes {
                continue;
            }
            let raw = self.note.lines[i].text.clone();
            let lower = self.note.lines[i].lower.clone();
            if self.line_holds(q, &raw, &lower) {
                hits.push(i);
            }
        }
        self.line_hits[group] = Some(hits.clone());
        hits
    }
    /// `line:` inside a region scans that region. A word cover uses the candidate index.
    fn line_query_matches(&mut self, q: &Query) -> bool {
        !self.line_query_indexes(q).is_empty()
    }
    fn line_query_indexes(&mut self, q: &Query) -> Vec<usize> {
        if let Some((start, end)) = self.scope {
            let mut hits = Vec::new();
            for i in start..end {
                let raw = self.note.lines[i].text.clone();
                let lower = self.note.lines[i].lower.clone();
                if self.line_holds(q, &raw, &lower) {
                    hits.push(i);
                }
            }
            return hits;
        }
        self.cached_line_indexes(q)
    }
    fn passes(&mut self, q: &Query) -> bool {
        match q {
            Query::And { parts } => parts.iter().all(|p| self.passes(p)),
            Query::Or { parts } => parts.iter().any(|p| self.passes(p)),
            Query::Not { part } => !self.passes(part),
            Query::Line { part } => self.line_query_matches(part),
            Query::Section { .. } | Query::Block { .. } | Query::Task { .. } => {
                !self.region_ranges(q).is_empty()
            }
            Query::Regex { source, flags, field } => self.regex_passes(source, flags, field),
            Query::Prop { key, value } => self.note.props.as_ref().is_some_and(|fm| {
                fm.props.iter().any(|p| {
                    p.key.to_lowercase() == *key
                        && value.as_ref().is_none_or(|inner| {
                            let test = |text: &str| {
                                let lower = text.to_lowercase();
                                prop_holds(inner, text, &lower, self.plan)
                            };
                            match &p.value {
                                PropertyValue::Text(s) => test(s),
                                PropertyValue::Checkbox(b) => {
                                    test(if *b { "true" } else { "false" })
                                }
                                PropertyValue::List(items) => items.iter().any(|s| test(s)),
                            }
                        })
                })
            }),
            Query::Term {
                text,
                field,
                sensitive,
                ..
            } => {
                let key = (self.scope, node_key(q));
                if let Some(&hit) = self.term_memo.get(&key) {
                    return hit;
                }
                let hit = self.term_passes(text, field, *sensitive);
                if memo_on() {
                    self.term_memo.insert(key, hit);
                }
                hit
            }
        }
    }
    /// A file or path term. Sensitive text uses the raw path; otherwise the folded one.
    fn folded_path(&self, sensitive: Option<bool>) -> Cow<'_, str> {
        let sens = sensitive.unwrap_or(self.plan.match_case);
        if sens {
            Cow::Borrowed(self.raw_path)
        } else if self.plan.match_case {
            Cow::Owned(self.raw_path.to_lowercase())
        } else {
            Cow::Borrowed(self.path.as_ref())
        }
    }
    fn term_passes(&mut self, text: &str, field: &Field, sensitive: Option<bool>) -> bool {
        match field {
            Field::File => basename(&self.folded_path(sensitive)).contains(text),
            Field::Path => self.folded_path(sensitive).contains(text),
            Field::Tag => self.note.tags.iter().any(|tag| {
                let lower = tag.to_lowercase();
                lower == *text
                    || lower
                        .strip_prefix(text)
                        .is_some_and(|tail| tail.starts_with('/'))
            }),
            Field::Any | Field::Content => {
                if let Some((start, end)) = self.scope {
                    return (start..end).any(|i| {
                        let line = &self.note.lines[i];
                        term_holds(text, sensitive, self.plan.match_case, &line.text, &line.lower)
                    });
                }
                // ".md" keeps its whole name, which contains "md". It is not a note.
                if *field == Field::Any {
                    let folded = self.folded_path(sensitive);
                    if !nameless_md(&folded) {
                        let name = basename(&folded);
                        let stem = if is_note_path(name) {
                            &name[..name.len() - 3]
                        } else {
                            name
                        };
                        if stem.contains(text) {
                            return true;
                        }
                    }
                }
                if sensitive.is_none() {
                    return !self.term_lines(self.plan.ids[text]).is_empty();
                }
                if sensitive == Some(true) {
                    let hits = self.term_lines(self.plan.ids[text]).to_vec();
                    return hits.iter().any(|&i| {
                        let line = &self.note.lines[i];
                        term_holds(text, sensitive, self.plan.match_case, &line.text, &line.lower)
                    });
                }
                self.note.lines.iter().any(|line| {
                    term_holds(text, sensitive, self.plan.match_case, &line.text, &line.lower)
                })
            }
        }
    }
    fn regex_passes(&self, source: &str, flags: &str, field: &Field) -> bool {
        let Some(re) = regex_of(self.plan, source, flags) else {
            return false;
        };
        match field {
            Field::File => regex_is_match(re, basename(self.raw_path)),
            Field::Path => regex_is_match(re, self.raw_path),
            Field::Tag => self.note.tags.iter().any(|tag| regex_is_match(re, tag)),
            Field::Any | Field::Content => {
                if *field == Field::Any && self.scope.is_none() && !nameless_md(self.raw_path) {
                    let name = basename(self.raw_path);
                    let stem = if is_note_path(name) {
                        &name[..name.len() - 3]
                    } else {
                        name
                    };
                    if regex_is_match(re, stem) {
                        return true;
                    }
                }
                let (start, end) = self.scope.unwrap_or((0, self.note.lines.len()));
                // The window is one string, so a match can cross a line break.
                // `line:` does not come through here; it tests one line at a time.
                if start >= end {
                    return false;
                }
                let (hay, _) = join_lines(&self.note.lines[start..end]);
                regex_is_match(re, &hay)
            }
        }
    }
    /// Ranges of `q` inside the current window. One unshrunk range unwraps same-kind operators.
    /// `self.depth` is the number of section, block and task queries around `q`. The match
    /// phase gets it from the recursion; line building and regex spans set it the same way, so
    /// all three share memo entries and the same 32-level cap.
    fn region_ranges(&mut self, q: &Query) -> Rc<[(usize, usize)]> {
        if self.depth >= 32 {
            return Rc::from([]);
        }
        let key = (self.scope, node_key(q), self.depth);
        if let Some(ranges) = self.region_memo.get(&key) {
            return ranges.clone();
        }
        self.depth += 1;
        let ranges: Rc<[(usize, usize)]> = self.matching_ranges(q).into();
        self.depth -= 1;
        if memo_on() {
            self.region_memo.insert(key, ranges.clone());
            #[cfg(test)]
            REGION_MEMO_PEAK.with(|peak| peak.set(peak.get().max(self.region_memo.len())));
        }
        ranges
    }
    fn matching_ranges(&mut self, q: &Query) -> Vec<(usize, usize)> {
        let (start, end) = self.scope.unwrap_or((0, self.note.lines.len()));
        // A cancel point inside one note. The caller discards the answer once cancelled.
        if start >= end || !gate_alive() {
            return Vec::new();
        }
        let kind = match q {
            Query::Section { .. } => 0u8,
            Query::Block { .. } => 1,
            Query::Task { kind: TaskKind::Any, .. } => 2,
            Query::Task { kind: TaskKind::Todo, .. } => 3,
            Query::Task { kind: TaskKind::Done, .. } => 4,
            _ => return Vec::new(),
        };
        let memo = memo_on();
        let ranges = match self.split_memo.get(&((start, end), kind)) {
            Some(ranges) if memo => ranges.clone(),
            _ => {
                let texts: Vec<&str> = self.note.lines[start..end]
                    .iter()
                    .map(|line| line.text.as_str())
                    .collect();
                let local = match q {
                    Query::Section { .. } => sections(&texts),
                    Query::Block { .. } => blocks(&texts),
                    Query::Task { kind, .. } => tasks(&texts, *kind),
                    _ => return Vec::new(),
                };
                let ranges: Vec<(usize, usize)> = local
                    .into_iter()
                    .map(|(a, b)| (a + start, b + start))
                    .collect();
                if memo {
                    self.split_memo.insert(((start, end), kind), ranges.clone());
                }
                ranges
            }
        };
        if ranges.len() == 1 && ranges[0] == (start, end) {
            let Some(inner) = unwrap_same(q) else {
                return if matches!(q, Query::Task { .. }) {
                    ranges
                } else {
                    Vec::new()
                };
            };
            let saved = self.scope;
            self.scope = Some((start, end));
            let ok = self.passes(inner);
            self.scope = saved;
            return if ok { ranges } else { Vec::new() };
        }
        if matches!(q, Query::Task { part: None, .. }) {
            return ranges;
        }
        let Some(part) = direct_part(q) else {
            return Vec::new();
        };
        let saved = self.scope;
        let mut kept = Vec::new();
        for range in ranges {
            self.scope = Some(range);
            if self.passes(part) {
                kept.push(range);
            }
        }
        self.scope = saved;
        kept
    }
    fn shown_lines(&mut self) -> Vec<(u32, &'a str)> {
        self.cover_seen.clear();
        let note = self.note;
        // A slot per indexed line unions hits without per-hit tree allocation.
        // Later leaves overwrite earlier ones, including normalized property text.
        let mut out = vec![None; note.lines.len()];
        for i in 0..self.plan.leaves.len() {
            let leaf = self.plan.leaves[i];
            if leaf.negated {
                continue;
            }
            match leaf.query {
                Query::Line { part } => {
                    for i in self.line_query_indexes(part) {
                        out[i] = Some(note.lines[i].text.as_str());
                    }
                }
                Query::Prop { key, .. } => {
                    if self.passes(leaf.query) {
                        if let Some(fm) = &note.props {
                            if let Some(p) = fm.props.iter().find(|p| p.key.to_lowercase() == *key)
                            {
                                out[p.line + 1] = Some(fm.lines[p.line].as_str());
                            }
                        }
                    }
                }
                Query::Term { sensitive: None, .. } => {
                    if let Some(id) = leaf.term {
                        for &i in self.term_lines(id) {
                            out[i] = Some(note.lines[i].text.as_str());
                        }
                    }
                }
                Query::Term {
                    sensitive: Some(true),
                    ..
                } => {
                    if let Some(id) = leaf.term {
                        let hits = self.term_lines(id).to_vec();
                        for i in hits {
                            let line = &note.lines[i];
                            if holds(leaf.query, &line.text, &line.lower, self.plan) {
                                out[i] = Some(line.text.as_str());
                            }
                        }
                    }
                }
                Query::Term {
                    sensitive: Some(false),
                    ..
                } => {
                    for (i, line) in note.lines.iter().enumerate() {
                        if holds(leaf.query, &line.text, &line.lower, self.plan) {
                            out[i] = Some(line.text.as_str());
                        }
                    }
                }
                Query::Regex {
                    field: Field::File | Field::Path | Field::Tag,
                    ..
                } => {}
                Query::Regex { source, flags, .. } => {
                    if let Some(re) = regex_of(self.plan, source, flags) {
                        for i in scan_regex(&note.lines, 0, note.lines.len(), re).0 {
                            out[i] = Some(note.lines[i].text.as_str());
                        }
                    }
                }
                Query::Section { .. } | Query::Block { .. } | Query::Task { .. } => {
                    // A top-level leaf is at depth 0, as in the match phase.
                    let ranges = self.region_ranges(leaf.query);
                    let part = direct_part(leaf.query);
                    let positive = part.is_some_and(has_positive);
                    for &range in ranges.iter() {
                        if range.0 >= note.lines.len() {
                            continue;
                        }
                        if !positive {
                            out[range.0] = Some(note.lines[range.0].text.as_str());
                            continue;
                        }
                        let Some(part) = part else { continue };
                        // Lines, counts, and highlights come from this region's own window.
                        self.region_cover(range, part, false, 1, &mut out);
                    }
                }
                Query::And { .. } | Query::Or { .. } | Query::Not { .. } => {}
            }
        }
        let shown = out
            .into_iter()
            .enumerate()
            .filter_map(|(i, text)| text.map(|text| (i as u32 + 1, text)))
            .collect();
        self.regex_spans = self.collect_regex_spans();
        shown
    }
    fn match_count(&self, shown: &[(u32, &str)]) -> u32 {
        if !self.plan.extra {
            return self.word_count(shown);
        }
        let words = &self.plan.highlights;
        let mut count = 0u32;
        let mut spans = Vec::new();
        for &(line, text) in shown {
            let folded = self.folded_line(line, text);
            spans.clear();
            for word in words {
                if word.is_empty() {
                    continue;
                }
                spans.extend(
                    folded
                        .match_indices(word.as_str())
                        .map(|(start, _)| (start, start + word.len())),
                );
            }
            extra_spans(self.plan, text, &folded, &mut spans);
            // Clipped haystack matches. A single-line hit is already in `extra_spans`;
            // the overlap merge counts it once. A match that crosses a newline is not.
            if line > 0 {
                if let Some(extra) = self.regex_spans.get(line as usize - 1) {
                    if self
                        .note
                        .lines
                        .get(line as usize - 1)
                        .is_some_and(|l| l.text == text)
                    {
                        spans.extend_from_slice(extra);
                    }
                }
            }
            spans.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
            let mut end = 0;
            for &(start, to) in &spans {
                if start >= end {
                    count = count.saturating_add(1);
                }
                end = end.max(to);
            }
        }
        count
    }
    /// UTF-16 highlight columns for one shown line. At most `cap` spans.
    /// Word offsets are into the folded line. Regex offsets are into `text`.
    /// Each coordinate space is capped and converted in one walk.
    fn display_spans(&self, line: u32, text: &str, cap: usize) -> Vec<SearchSpan> {
        let folded = self.folded_line(line, text);
        let mut folded_bytes = Vec::new();
        let mut raw_bytes = Vec::new();
        for word in &self.plan.highlights {
            push_finds(folded.as_ref(), word, &mut folded_bytes);
        }
        push_sensitive_spans(self.plan, text, folded.as_ref(), &mut raw_bytes, &mut folded_bytes);
        if line > 0 {
            if let Some(extra) = self.regex_spans.get(line as usize - 1) {
                if self
                    .note
                    .lines
                    .get(line as usize - 1)
                    .is_some_and(|l| l.text == text)
                {
                    raw_bytes.extend_from_slice(extra);
                }
            }
        }
        if folded.as_ref() == text {
            folded_bytes.append(&mut raw_bytes);
            return finish_spans(text, folded_bytes, cap);
        }
        let mut spans = finish_spans(folded.as_ref(), folded_bytes, cap);
        spans.extend(finish_spans(text, raw_bytes, cap));
        spans.sort_by(|a, b| a.from.cmp(&b.from).then(a.to.cmp(&b.to)));
        spans.dedup();
        if spans.len() > cap {
            spans.truncate(cap);
        }
        spans
    }
    /// Byte spans for every content regex, clipped onto the lines they overlap.
    fn collect_regex_spans(&mut self) -> Vec<Vec<(usize, usize)>> {
        let n = self.note.lines.len();
        let mut spans = vec![Vec::new(); n];
        let root = self.plan.root;
        self.spans_seen.clear();
        self.walk_regex_spans(root, false, None, 0, &mut spans);
        spans
    }
    fn walk_regex_spans(
        &mut self,
        q: &Query,
        in_line: bool,
        region: Option<(usize, usize)>,
        depth: u32,
        spans: &mut Vec<Vec<(usize, usize)>>,
    ) {
        if !self.spans_seen.insert((region, node_key(q), in_line)) && memo_on() {
            return;
        }
        match q {
            Query::And { parts } | Query::Or { parts } => {
                for p in parts {
                    self.walk_regex_spans(p, in_line, region, depth, spans);
                }
            }
            Query::Not { .. } => {}
            Query::Line { part } => self.walk_regex_spans(part, true, region, depth, spans),
            Query::Section { .. } | Query::Block { .. } | Query::Task { .. } => {
                if in_line {
                    return;
                }
                let Some(part) = direct_part(q) else {
                    return;
                };
                // A nested section, block, or task uses its own ranges inside the parent window.
                let saved = (self.scope, self.depth);
                if let Some(parent) = region {
                    self.scope = Some(parent);
                }
                self.depth = depth;
                let ranges = self.region_ranges(q);
                (self.scope, self.depth) = saved;
                for &range in ranges.iter() {
                    self.walk_regex_spans(part, false, Some(range), depth + 1, spans);
                }
            }
            Query::Prop { value, .. } => {
                if let Some(value) = value {
                    self.walk_regex_spans(value, true, region, depth, spans);
                }
            }
            Query::Regex {
                source,
                flags,
                field: Field::Any | Field::Content,
            } => {
                let Some(re) = regex_of(self.plan, source, flags) else {
                    return;
                };
                let (start, end) = region.unwrap_or((0, self.note.lines.len()));
                let found = if in_line {
                    per_line_spans(&self.note.lines, start, end, re)
                } else {
                    scan_regex(&self.note.lines, start, end, re).1
                };
                for (i, a, b) in found {
                    if let Some(slot) = spans.get_mut(i) {
                        slot.push((a, b));
                    }
                }
            }
            _ => {}
        }
    }
    /// The word-only count. A query with no regex and no per-term case uses only this.
    fn word_count(&self, shown: &[(u32, &str)]) -> u32 {
        let words = &self.plan.highlights;
        if words.is_empty() {
            return 0;
        }
        let mut count = 0u32;
        let mut spans = Vec::new();
        for &(line, text) in shown {
            let folded = self.folded_line(line, text);
            if words.len() == 1 {
                count = count.saturating_add(
                    folded
                        .match_indices(words[0].as_str())
                        .count()
                        .min(u32::MAX as usize) as u32,
                );
                continue;
            }
            spans.clear();
            for word in words {
                spans.extend(
                    folded
                        .match_indices(word.as_str())
                        .map(|(start, _)| (start, start + word.len())),
                );
            }
            spans.sort_by_key(|s| s.0);
            let mut end = 0;
            for &(start, to) in &spans {
                if start >= end {
                    count = count.saturating_add(1);
                }
                end = end.max(to);
            }
        }
        count
    }
    fn folded_line<'b>(&'b self, line: u32, text: &'b str) -> Cow<'b, str>
    where
        'a: 'b,
    {
        if self.plan.match_case {
            Cow::Borrowed(text)
        } else if let Some(indexed) = self
            .note
            .lines
            .get(line as usize - 1)
            .filter(|l| l.text == text)
        {
            Cow::Borrowed(indexed.lower.as_str())
        } else {
            Cow::Owned(text.to_lowercase())
        }
    }
    /// Lines inside `region` that a positive part matches.
    /// A content regular expression uses the joined text. Per-line matching is only under `line:`.
    /// A nested region uses its own ranges, intersected with this window.
    /// `depth` counts the section, block and task queries around `q`, as in the match phase.
    fn region_cover(
        &mut self,
        region: (usize, usize),
        q: &Query,
        in_line: bool,
        depth: u32,
        out: &mut [Option<&'a str>],
    ) {
        if gate_dead() || region.0 >= region.1 {
            return;
        }
        let end = region.1.min(self.note.lines.len());
        let start = region.0.min(end);
        if !self.cover_seen.insert(((start, end), node_key(q), in_line)) && memo_on() {
            return;
        }
        match q {
            Query::And { parts } | Query::Or { parts } => {
                for part in parts {
                    self.region_cover((start, end), part, in_line, depth, out);
                }
            }
            Query::Not { .. } => {}
            Query::Line { part } => {
                for i in start..end {
                    let line = &self.note.lines[i];
                    if self.line_holds(part, &line.text, &line.lower) {
                        out[i] = Some(line.text.as_str());
                    }
                }
            }
            Query::Section { .. } | Query::Block { .. } | Query::Task { .. } => {
                if in_line {
                    return;
                }
                let saved = (self.scope, self.depth);
                self.scope = Some((start, end));
                self.depth = depth;
                let ranges = self.region_ranges(q);
                (self.scope, self.depth) = saved;
                let part = direct_part(q);
                let positive = part.is_some_and(has_positive);
                for &(a, b) in ranges.iter() {
                    if a >= self.note.lines.len() {
                        continue;
                    }
                    if !positive {
                        out[a] = Some(self.note.lines[a].text.as_str());
                        continue;
                    }
                    if let Some(part) = part {
                        self.region_cover((a, b), part, false, depth + 1, out);
                    }
                }
            }
            Query::Prop { value, .. } => {
                if let Some(value) = value {
                    self.region_cover((start, end), value, true, depth, out);
                }
            }
            Query::Term { .. } => {
                if text_of(q).is_none_or(|t| t.is_empty()) {
                    return;
                }
                for i in start..end {
                    let line = &self.note.lines[i];
                    if holds(q, &line.text, &line.lower, self.plan) {
                        out[i] = Some(line.text.as_str());
                    }
                }
            }
            Query::Regex {
                source,
                flags,
                field: Field::Any | Field::Content,
            } => {
                let Some(re) = regex_of(self.plan, source, flags) else {
                    return;
                };
                if in_line {
                    for i in start..end {
                        let line = &self.note.lines[i];
                        if regex_is_match(re, &line.text) {
                            out[i] = Some(line.text.as_str());
                        }
                        if gate_dead() {
                            return;
                        }
                    }
                } else {
                    for i in scan_regex(&self.note.lines, start, end, re).0 {
                        out[i] = Some(self.note.lines[i].text.as_str());
                    }
                }
            }
            Query::Regex { .. } => {}
        }
    }
}

fn join_lines(lines: &[super::parse::Line]) -> (String, Vec<usize>) {
    let mut hay = String::new();
    let mut offs = Vec::with_capacity(lines.len());
    for (n, line) in lines.iter().enumerate() {
        if n > 0 {
            hay.push('\n');
        }
        offs.push(hay.len());
        hay.push_str(&line.text);
    }
    (hay, offs)
}

/// Lines a match overlaps, and the byte span of that match inside each line's text.
/// The line's range includes the newline before the next line, so a match that is
/// only that newline still selects the line. The span itself stops at the text.
fn regex_is_match(re: &Regex, hay: &str) -> bool {
    // One step per call so a vault of ordinary notes does not share one budget.
    // The scan loop charges again between matches, which is where a long note can be cancelled.
    if !charge(1) {
        return false;
    }
    re.is_match(hay)
}

fn advance_char(hay: &str, pos: usize) -> usize {
    hay[pos..]
        .chars()
        .next()
        .map(|ch| pos + ch.len_utf8())
        .unwrap_or(hay.len())
}

fn scan_regex(
    lines: &[super::parse::Line],
    start: usize,
    end: usize,
    re: &Regex,
) -> (Vec<usize>, Vec<(usize, usize, usize)>) {
    let end = end.min(lines.len());
    if start >= end {
        return (Vec::new(), Vec::new());
    }
    let (hay, offs) = join_lines(&lines[start..end]);
    let mut show = Vec::new();
    let mut spans = Vec::new();
    let cap = snippet_scan();
    let mut cursor = 0usize;
    let mut pos = 0usize;
    while pos <= hay.len() {
        let Some(m) = re.find_at(&hay, pos) else {
            let _ = charge_scan();
            break;
        };
        if !charge_scan() {
            break;
        }
        if m.range().is_empty() {
            let next = advance_char(&hay, pos);
            if next <= pos {
                break;
            }
            pos = next;
            continue;
        }
        let (from, to) = (m.start(), m.end());
        while cursor + 1 < offs.len() && offs[cursor + 1] <= from {
            cursor += 1;
        }
        let mut n = cursor;
        while n < offs.len() {
            let off = offs[n];
            let next = if n + 1 < offs.len() {
                offs[n + 1]
            } else {
                hay.len()
            };
            let line = start + n;
            let len = lines[line].text.len();
            if from < next && to > off {
                // Lines are visited in order, so the newest line is the last one recorded.
                let new_line = show.last() != Some(&line);
                if cap && new_line && show.len() >= EMBED_LINES {
                    show.sort_unstable();
                    show.dedup();
                    return (show, spans);
                }
                if new_line {
                    show.push(line);
                }
            }
            let content_end = off + len;
            if from < content_end && to > off {
                let a = from.max(off) - off;
                let b = to.min(content_end) - off;
                if a < b && (!cap || spans.iter().rev().take_while(|span| span.0 == line).count() < EMBED_SPANS)
                {
                    spans.push((line, a, b));
                }
            }
            if to <= next {
                break;
            }
            n += 1;
        }
        while cursor + 1 < offs.len() && offs[cursor + 1] < to {
            cursor += 1;
        }
        if m.end() <= pos {
            pos = advance_char(&hay, pos);
            if pos > hay.len() {
                break;
            }
        } else {
            pos = m.end();
        }
    }
    show.sort_unstable();
    show.dedup();
    (show, spans)
}

fn per_line_spans(
    lines: &[super::parse::Line],
    start: usize,
    end: usize,
    re: &Regex,
) -> Vec<(usize, usize, usize)> {
    let end = end.min(lines.len());
    let mut spans = Vec::new();
    let cap = snippet_scan();
    let mut lines_hit = 0usize;
    for i in start..end {
        if gate_dead() || (cap && lines_hit >= EMBED_LINES) {
            break;
        }
        let text = lines[i].text.as_str();
        let mut pos = 0usize;
        let mut on_line = 0usize;
        let mut hit_this = false;
        while pos <= text.len() {
            let Some(m) = re.find_at(text, pos) else {
                let _ = charge_scan();
                break;
            };
            if !charge_scan() {
                break;
            }
            if m.range().is_empty() {
                let next = advance_char(text, pos);
                if next <= pos {
                    break;
                }
                pos = next;
                continue;
            }
            if !hit_this {
                hit_this = true;
                lines_hit += 1;
            }
            if !cap || on_line < EMBED_SPANS {
                spans.push((i, m.start(), m.end()));
                on_line += 1;
            } else if cap {
                break;
            }
            if m.end() <= pos {
                pos = advance_char(text, pos);
            } else {
                pos = m.end();
            }
        }
    }
    spans
}

fn finish_spans(text: &str, mut spans: Vec<(usize, usize)>, cap: usize) -> Vec<SearchSpan> {
    if spans.is_empty() || cap == 0 {
        return Vec::new();
    }
    spans.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    spans.dedup();
    if spans.len() > cap {
        spans.truncate(cap);
    }
    spans_to_utf16(text, &spans)
}

/// UTF-16 columns for byte spans that already sit on char boundaries. One walk of `text`.
fn spans_to_utf16(text: &str, spans: &[(usize, usize)]) -> Vec<SearchSpan> {
    if spans.is_empty() {
        return Vec::new();
    }
    let mut points = Vec::with_capacity(spans.len() * 2);
    for &(start, end) in spans {
        points.push(start);
        points.push(end);
    }
    points.sort_unstable();
    points.dedup();
    let mut utf_at = vec![None; points.len()];
    let mut pi = 0usize;
    let mut utf16 = 0u32;
    while pi < points.len() && points[pi] == 0 {
        utf_at[pi] = Some(0);
        pi += 1;
    }
    for (i, ch) in text.char_indices() {
        if pi >= points.len() {
            break;
        }
        while pi < points.len() && points[pi] < i {
            pi += 1;
        }
        while pi < points.len() && points[pi] == i {
            utf_at[pi] = Some(utf16);
            pi += 1;
        }
        utf16 += ch.len_utf16() as u32;
    }
    while pi < points.len() && points[pi] == text.len() {
        utf_at[pi] = Some(utf16);
        pi += 1;
    }
    let mut out = Vec::with_capacity(spans.len());
    for &(start, end) in spans {
        let Ok(from_i) = points.binary_search(&start) else {
            continue;
        };
        let Ok(to_i) = points.binary_search(&end) else {
            continue;
        };
        let (Some(from), Some(to)) = (utf_at[from_i], utf_at[to_i]) else {
            continue;
        };
        if from < to {
            out.push(SearchSpan { from, to });
        }
    }
    out
}

fn push_sensitive_spans(
    plan: &Plan,
    text: &str,
    lower: &str,
    raw: &mut Vec<(usize, usize)>,
    folded: &mut Vec<(usize, usize)>,
) {
    fn visit(
        node: &Query,
        text: &str,
        lower: &str,
        raw: &mut Vec<(usize, usize)>,
        folded: &mut Vec<(usize, usize)>,
    ) {
        match node {
            Query::And { parts } | Query::Or { parts } => {
                for p in parts {
                    visit(p, text, lower, raw, folded);
                }
            }
            Query::Not { .. } => {}
            Query::Line { part } | Query::Section { part } | Query::Block { part } => {
                visit(part, text, lower, raw, folded)
            }
            Query::Task { part, .. } => {
                if let Some(part) = part {
                    visit(part, text, lower, raw, folded);
                }
            }
            Query::Prop { value, .. } => {
                if let Some(value) = value {
                    visit(value, text, lower, raw, folded);
                }
            }
            Query::Term {
                text: needle,
                sensitive: Some(flag),
                field: Field::Any | Field::Content,
                ..
            } => push_finds(if *flag { text } else { lower }, needle, if *flag { raw } else { folded }),
            _ => {}
        }
    }
    visit(plan.root, text, lower, raw, folded);
}

fn prefix_scalars(text: &str, max: usize) -> &str {
    text.char_indices()
        .nth(max)
        .map(|(i, _)| &text[..i])
        .unwrap_or(text)
}

fn clip_embedded(text: &str, spans: Vec<SearchSpan>) -> (String, Vec<SearchSpan>) {
    let cut = prefix_scalars(text, EMBED_SCALARS);
    let limit = cut.encode_utf16().count() as u32;
    let mut kept = Vec::new();
    for span in spans {
        if span.from >= limit {
            continue;
        }
        let to = span.to.min(limit);
        if span.from < to {
            kept.push(SearchSpan { from: span.from, to });
        }
        if kept.len() == EMBED_SPANS {
            break;
        }
    }
    (cut.to_string(), kept)
}

fn embedded_sort_key(path: &str) -> String {
    let name = basename(path);
    let stem = if is_note_path(name) {
        &name[..name.len() - 3]
    } else {
        name
    };
    stem.to_lowercase()
}

/// Matching notes and attachments, display order, then at most 50 snippets.
fn embedded_rows<'a>(
    files: impl Iterator<Item = (&'a str, &'a Node)>,
    query: &str,
    mut live: impl FnMut() -> bool,
) -> Result<Vec<EmbeddedHit>, ()> {
    let Some(q) = parse_query(query, false) else {
        return Ok(Vec::new());
    };
    let _gate = arm_gate(&mut live, true);
    let plan = Plan::new(&q, false);
    let mut matched: Vec<(&str, &Note)> = Vec::new();
    for (path, node) in files {
        if !gate_alive() {
            return Err(());
        }
        gate_reset_steps();
        if node.is_dir {
            continue;
        }
        let mut eval = Evaluation::new(&plan, path, &node.note);
        if eval.passes(&q) {
            matched.push((path, &node.note));
        }
        if gate_dead() {
            return Err(());
        }
    }
    matched.sort_by(|a, b| embedded_sort_key(a.0).cmp(&embedded_sort_key(b.0)).then(a.0.cmp(b.0)));
    matched.truncate(EMBED_NOTES);
    let mut hits = Vec::with_capacity(matched.len());
    for (path, note) in matched {
        if !gate_alive() {
            return Err(());
        }
        gate_reset_steps();
        let mut eval = Evaluation::new(&plan, path, note);
        let mut lines = Vec::new();
        for (line, text) in eval.shown_lines().into_iter().take(EMBED_LINES) {
            let spans = eval.display_spans(line, text, EMBED_SPANS);
            let (text, spans) = clip_embedded(text, spans);
            lines.push(SearchLine { line, text, spans });
        }
        hits.push(EmbeddedHit {
            path: path.to_string(),
            lines,
        });
        // A spent budget keeps the lines so far; only a cancel stops.
        if gate_cancelled() {
            return Err(());
        }
    }
    Ok(hits)
}

fn term_holds(needle: &str, sensitive: Option<bool>, match_case: bool, raw: &str, lower: &str) -> bool {
    let sensitive = sensitive.unwrap_or(match_case);
    if sensitive {
        raw.contains(needle)
    } else {
        lower.contains(needle)
    }
}

fn push_finds(hay: &str, needle: &str, spans: &mut Vec<(usize, usize)>) {
    if needle.is_empty() {
        return;
    }
    let mut from = 0;
    while let Some(i) = hay[from..].find(needle) {
        let start = from + i;
        let end = start + needle.len();
        spans.push((start, end));
        if end <= from {
            break;
        }
        from = end;
    }
}

/// Regex and per-term case spans. A `not` contributes nothing, same as the word highlights.
fn extra_spans(plan: &Plan, text: &str, lower: &str, spans: &mut Vec<(usize, usize)>) {
    fn visit(node: &Query, text: &str, lower: &str, spans: &mut Vec<(usize, usize)>) {
        match node {
            Query::And { parts } | Query::Or { parts } => {
                for p in parts {
                    visit(p, text, lower, spans);
                }
            }
            Query::Not { .. } => {}
            Query::Line { part } | Query::Section { part } | Query::Block { part } => {
                visit(part, text, lower, spans);
            }
            Query::Task { part, .. } => {
                if let Some(part) = part {
                    visit(part, text, lower, spans);
                }
            }
            Query::Prop { value, .. } => {
                if let Some(value) = value {
                    visit(value, text, lower, spans);
                }
            }
            Query::Term {
                text: needle,
                sensitive: Some(flag),
                field: Field::Any | Field::Content,
                ..
            } => push_finds(if *flag { text } else { lower }, needle, spans),
            // Regex counts come from `regex_spans`, which uses the same window as the match.
            Query::Regex { .. } => {}
            _ => {}
        }
    }
    visit(plan.root, text, lower, spans);
}

/// holds ignores field semantics. Scope operators do not apply to one string.
/// `lower` is the already-lowercased line, so a plain term does not fold it again.
fn holds(q: &Query, raw: &str, lower: &str, plan: &Plan) -> bool {
    match q {
        Query::And { parts } => parts.iter().all(|p| holds(p, raw, lower, plan)),
        Query::Or { parts } => parts.iter().any(|p| holds(p, raw, lower, plan)),
        Query::Not { part } => !holds(part, raw, lower, plan),
        Query::Term {
            text: needle,
            sensitive,
            ..
        } => term_holds(needle, *sensitive, plan.match_case, raw, lower),
        Query::Regex { source, flags, .. } => {
            regex_of(plan, source, flags).is_some_and(|re| regex_is_match(re, raw))
        }
        _ => false,
    }
}

/// `holds` for one value of a property, where `>2` and `<2027-01-01` compare.
fn prop_holds(q: &Query, raw: &str, lower: &str, plan: &Plan) -> bool {
    match q {
        Query::And { parts } => parts.iter().all(|p| prop_holds(p, raw, lower, plan)),
        Query::Or { parts } => parts.iter().any(|p| prop_holds(p, raw, lower, plan)),
        Query::Not { part } => !prop_holds(part, raw, lower, plan),
        Query::Term { text, quoted: false, .. } => {
            compared(text, lower).unwrap_or_else(|| holds(q, raw, lower, plan))
        }
        _ => holds(q, raw, lower, plan),
    }
}

/// A property's number or date against `>2`, `<=2` or `>2027-01-01`, as Obsidian compares them (it has no `>=`).
/// None when the term isn't such a comparison: it is then looked for as text. A value of another kind is no match.
/// The TS twin is `compared` in searchQuery.ts.
fn compared(term: &str, lower: &str) -> Option<bool> {
    use std::cmp::Ordering;
    let (more, rest) = match term.as_bytes().first()? {
        b'>' => (true, &term[1..]),
        b'<' => (false, &term[1..]),
        _ => return None,
    };
    let (equal, limit) = rest.strip_prefix('=').map_or((false, rest), |limit| (true, limit));
    let limit = limit.to_ascii_lowercase();
    let value = lower.trim_matches(is_js_space);
    let order = if is_number(&limit) {
        if !is_number(value) {
            return Some(false);
        }
        value.parse::<f64>().ok()?.partial_cmp(&limit.parse::<f64>().ok()?)?
    } else if is_date(&limit) {
        if !is_date(value) {
            return Some(false);
        }
        value.cmp(limit.as_str())
    } else {
        return None;
    };
    Some(match order {
        Ordering::Equal => equal,
        Ordering::Greater => more,
        Ordering::Less => !more,
    })
}

/// `-12` or `3.5`.
fn is_number(s: &str) -> bool {
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    let s = s.strip_prefix('-').unwrap_or(s);
    match s.split_once('.') {
        Some((whole, part)) => digits(whole) && digits(part),
        None => digits(s),
    }
}

/// `2027-01-01`, `2027-01-01t10:00` or `2027-01-01t10:00:00`, lowercase as the value is.
fn is_date(s: &str) -> bool {
    let shape = b"0000-00-00t00:00:00";
    matches!(s.len(), 10 | 16 | 19)
        && s.bytes().zip(shape).all(|(b, &like)| if like == b'0' { b.is_ascii_digit() } else { b == like })
}

/// C1-A timings, kept separate from the B1-owned general benchmark harness.
/// Generate /tmp/grove-bench-5000 with scripts/gen-vault.mjs, then run
/// cargo test --offline [--release] bench_search_commands -- --ignored --nocapture
#[cfg(test)]
mod timings {
    use super::*;
    use std::path::Path;
    use std::time::Instant;

    fn measure<T: serde::Serialize>(mut run: impl FnMut() -> T) -> (T, Vec<f64>, usize) {
        let _ = serde_json::to_vec(&run()).unwrap(); // warm up the full command
        let mut samples = Vec::new();
        let mut last = None;
        let mut bytes = 0;
        for _ in 0..3 {
            let started = Instant::now();
            let value = run();
            bytes = serde_json::to_vec(&value).unwrap().len();
            samples.push(started.elapsed().as_secs_f64() * 1000.0);
            last = Some(value);
        }
        (last.unwrap(), samples, bytes)
    }
    fn report(kind: &str, query: &str, samples: &[f64], bytes: usize, sizes: &str) {
        let mut sorted = samples.to_vec();
        sorted.sort_by(f64::total_cmp);
        println!(
            "C1A {kind} query={query:?} ms={samples:.3?} median={:.3} bytes={bytes} {sizes}",
            sorted[1]
        );
    }
    #[test]
    #[ignore]
    fn bench_search_commands() {
        let root =
            std::env::var("GROVE_BENCH_VAULT").unwrap_or_else(|_| "/tmp/grove-bench-5000".into());
        let index = Index::scan(Path::new(&root)).unwrap();
        let bytes: u64 = index
            .files
            .values()
            .filter(|n| !n.is_dir)
            .map(|n| n.stamp.size)
            .sum();
        println!(
            "C1A profile={} vault={root} bytes={bytes}",
            if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            }
        );
        for (query, case) in [
            ("meeting", false),
            ("alpha", false),
            ("zzz", false),
            ("garden river", false),
            ("\"garden path\"", false),
            ("meeting -garden (river OR stone)", false),
            ("tag:project", false),
            ("[tags:meeting]", false),
            ("line:(garden river)", false),
            ("Meeting", true),
        ] {
            let (notes, samples, bytes) = measure(|| index.search_notes(query, case));
            let total: u64 = notes.iter().map(|n| n.count as u64).sum();
            if query == "meeting" {
                assert_eq!(total, 131_948);
            }
            report(
                "search_notes",
                query,
                &samples,
                bytes,
                &format!("notes={} total={total}", notes.len()),
            );
        }
        let paths: Vec<_> = index
            .search_notes("meeting", false)
            .into_iter()
            .take(50)
            .map(|n| n.path)
            .collect();
        let (lines, samples, bytes) = measure(|| index.search_lines("meeting", false, &paths, 5));
        report(
            "search_lines",
            "meeting; first 50; limit 5",
            &samples,
            bytes,
            &format!(
                "notes={} lines={}",
                lines.len(),
                lines.values().map(Vec::len).sum::<usize>()
            ),
        );
        let queries = ["meeting", "tag:project/alpha", "path:\"Folder 01\""].map(String::from);
        let (matched, samples, bytes) = measure(|| index.search_match(&queries));
        report(
            "search_match",
            &format!("{queries:?}"),
            &samples,
            bytes,
            &format!(
                "paths={:?}",
                matched.iter().map(Vec::len).collect::<Vec<_>>()
            ),
        );
    }
}

#[cfg(test)]
mod syntax {
    use super::*;
    use crate::index::regions::{blocks, sections, tasks};
    use crate::index::query::TaskKind;

    const NOTE: &str = "\
---
status: open
---
Intro alpha

# Title

Body beta

## Nested

- [ ] buy milk
  extra alpha
- [x] shipped

```
code alpha
```

| col | alpha |
| --- | --- |
";

    fn lines_of(index: &Index, query: &str, match_case: bool) -> Vec<u32> {
        let notes = index.search_notes(query, match_case);
        let paths: Vec<_> = notes.into_iter().map(|n| n.path).collect();
        index
            .search_lines(query, match_case, &paths, 50)
            .get("Notes/Page.md")
            .map(|v| v.iter().map(|l| l.line).collect())
            .unwrap_or_default()
    }

    #[test]
    fn sections_blocks_tasks_and_regex() {
        let index = Index::from_notes(&[
            ("Notes/Page.md", NOTE),
            ("alpha.png", "pixels"),
            ("literal.md", "a.*b"),
            ("hello.md", "hello"),
        ]);
        assert_eq!(lines_of(&index, "section:(Intro alpha)", false), vec![4]);
        assert_eq!(lines_of(&index, "section:(Body beta)", false), vec![8]);
        assert_eq!(lines_of(&index, "section:(buy milk)", false), vec![12]);
        assert_eq!(lines_of(&index, "task-todo:milk", false), vec![12]);
        assert_eq!(lines_of(&index, "task-done:shipped", false), vec![14]);
        assert_eq!(lines_of(&index, "task-todo:", false), vec![12]);
        assert_eq!(lines_of(&index, "task:", false), vec![12, 14]);
        assert_eq!(lines_of(&index, "block:(extra alpha)", false), vec![13]);
        assert_eq!(lines_of(&index, "block:(\"extra alpha\")", false), vec![13]);
        assert_eq!(lines_of(&index, "/milk/", false), vec![12]);
        assert_eq!(lines_of(&index, "line:(extra alpha)", false), vec![13]);
        assert!(lines_of(&index, "match-case:Alpha", false).is_empty());
        assert!(index.search_notes("match-case:Alpha", false).is_empty());
        assert!(lines_of(&index, "match-case:alpha", false).contains(&4));
        assert_eq!(lines_of(&index, "file:/^Page/", false), Vec::<u32>::new());
        assert!(index.search_notes("file:/^Page/", false).iter().any(|n| n.path == "Notes/Page.md"));
        assert_eq!(lines_of(&index, "path:/Notes/", false), Vec::<u32>::new());
        assert_eq!(index.search_notes("path:/Notes/", false)[0].count, 0);
        assert!(lines_of(&index, "section:(task-todo:shipped)", false).is_empty());
        assert!(index.passes("alpha.png", &parse_query("/alpha/", false).unwrap(), false));
        let negated = lines_of(&index, "line:(-milk)", false);
        assert!(negated.contains(&4), "a line without milk stays: {negated:?}");
        assert!(!negated.contains(&12), "the milk line is excluded: {negated:?}");
        assert!(!index.search_notes("line:(-absent)", false).is_empty());
        assert_eq!(lines_of(&index, "section:(section:(Body beta))", false), vec![8]);
        assert!(lines_of(&index, "block:(extra -milk)", false).is_empty());
        assert_eq!(lines_of(&index, "open", false), vec![2]);
        assert!(lines_of(&index, "section:(open)", false).is_empty());
        assert_eq!(index.search_notes("alpha", false).iter().find(|n| n.path == "Notes/Page.md").unwrap().count, 4);
        assert_eq!(index.search_notes("/alpha/", false).iter().find(|n| n.path == "Notes/Page.md").unwrap().count, 4);
        assert_eq!(index.search_notes("task-todo:", false).iter().find(|n| n.path == "Notes/Page.md").unwrap().count, 0);
        assert!(index.search_notes("/[/", false).is_empty());
        assert!(index.search_notes("/(/", false).is_empty());
        assert!(index.search_notes("//", false).is_empty());
        assert!(index.search_notes("/foo/v", false).is_empty());
        assert!(index.search_notes("/foo/ii", false).is_empty());
        assert!(index.search_notes("/ALPHA/", true).is_empty());
        assert!(!index.search_notes("/ALPHA/", false).is_empty());
        assert!(index.search_notes(".*", false).iter().any(|n| n.path == "literal.md"));
        assert!(!index.search_notes(".*", false).iter().any(|n| n.path == "hello.md"));
        assert_eq!(lines_of(&index, "ignore-case:Alpha", true), lines_of(&index, "alpha", false));
        assert!(index.search_notes("line:(line:(alpha))", false).is_empty());
    }

    #[test]
    fn region_split_matches_the_markdown_rules() {
        let lines = ["# A", "", "## B", "text", "", "- [ ] one", "  cont", "- [x] two", "", "para"];
        let secs = sections(&lines);
        assert!(lines[secs[0].0..secs[0].1].join("\n").contains("## B"));
        assert!(lines[secs[1].0..secs[1].1].join("\n").starts_with("## B"));
        assert!(lines[secs[1].0..secs[1].1].join("\n").contains("- [ ] one"));
        let todo = tasks(&lines, TaskKind::Todo);
        assert_eq!(&lines[todo[0].0..todo[0].1], &["- [ ] one", "  cont"][..]);
        let done = tasks(&lines, TaskKind::Done);
        assert_eq!(lines[done[0].0], "- [x] two");
        assert!(blocks(&lines).iter().any(|&(a, b)| lines[a..b] == ["para"]));
    }

    #[test]
    fn nested_scope_stops_at_the_depth_cap() {
        let index = Index::from_notes(&[("N.md", "beta")]);
        let term = Query::Term {
            text: "beta".into(),
            field: Field::Any,
            sensitive: None,
            quoted: false,
        };
        let mut q = term;
        for i in 0..4 {
            q = if i % 2 == 0 {
                Query::Block { part: Box::new(q) }
            } else {
                Query::Section { part: Box::new(q) }
            };
        }
        assert!(index.passes("N.md", &q, false));
        for i in 0..40 {
            q = if i % 2 == 0 {
                Query::Section { part: Box::new(q) }
            } else {
                Query::Block { part: Box::new(q) }
            };
        }
        assert!(!index.passes("N.md", &q, false));
    }

    #[test]
    fn nested_task_kinds_do_not_unwrap_into_each_other() {
        let todo = Index::from_notes(&[("T.md", "- [ ] milk\n")]);
        let done = Index::from_notes(&[("T.md", "- [x] milk\n")]);
        assert!(todo.search_notes("task-todo:(task-done:milk)", false).is_empty());
        assert!(todo.search_notes("task-done:(task-todo:milk)", false).is_empty());
        assert_eq!(todo.search_notes("task-todo:(task-todo:milk)", false).len(), 1);
        assert!(todo.search_notes("task-todo:(task-done:)", false).is_empty());
        assert!(done.search_notes("task-todo:(task-done:milk)", false).is_empty());
        assert!(done.search_notes("task-done:(task-todo:milk)", false).is_empty());
        assert_eq!(done.search_notes("task-done:(task-done:milk)", false).len(), 1);
    }

    #[test]
    fn line_groups_keep_fields_and_negation() {
        let index = Index::from_notes(&[
            ("Project.md", "alpha\n"),
            ("Other.md", "Project alpha\n"),
            ("N.md", "present\nnope\n"),
        ]);
        assert_eq!(
            index
                .search_lines("line:(file:Project alpha)", false, &["Project.md".into(), "Other.md".into()], 10)
                .keys()
                .cloned()
                .collect::<Vec<_>>(),
            vec!["Project.md".to_string()]
        );
        let lines = index.search_lines("line:(-absent)", false, &["N.md".into()], 10);
        assert_eq!(
            lines["N.md"].iter().map(|l| l.line).collect::<Vec<_>>(),
            vec![1, 2]
        );
    }

    #[test]
    fn common_regexes_compile_and_can_cross_lines() {
        let dot = Index::from_notes(&[("N.md", "fooXYZ bar\n"), ("No.md", "foo\nbar\n")]);
        assert_eq!(dot.search_notes("/foo.*bar/", false).iter().map(|n| n.path.as_str()).collect::<Vec<_>>(), ["N.md"]);
        assert!(dot.search_notes("content:/foo.*bar/", false).iter().any(|n| n.path == "N.md"));
        let class = Index::from_notes(&[("Y.md", "y\n"), ("X.md", "x\n")]);
        assert_eq!(class.search_notes("/[^x]/", false).len(), 1);
        assert_eq!(class.search_notes("/[^x]/", false)[0].path, "Y.md");
        let word = Index::from_notes(&[("Dash.md", "a-b\n"), ("Word.md", "abc\n"), ("é.md", "é\n")]);
        assert_eq!(
            word.search_notes(r"/\W/", false).iter().map(|n| n.path.as_str()).collect::<Vec<_>>(),
            ["Dash.md", "é.md"]
        );
        assert!(word.search_notes(r"/\w/", false).iter().all(|n| n.path != "é.md"));
        assert!(word.search_notes(r"content:/\w/", false).iter().all(|n| n.path != "é.md"));
        assert!(word.search_notes(r"/\w/u", false).iter().any(|n| n.path == "é.md"));
        assert!(word.search_notes(r"content:/\w/u", false).iter().any(|n| n.path == "é.md"));
        let cross = Index::from_notes(&[("N.md", "start\nend\n")]);
        let paths = |q: &str| cross.search_notes(q, false).len();
        assert_eq!(paths(r"content:/start\s+end/"), 1);
        assert_eq!(paths("content:/start.*end/s"), 1);
        assert_eq!(paths("content:/start.*end/"), 0);
        assert_eq!(paths("/^end/"), 0);
        assert_eq!(paths("/^end/m"), 1);
        assert_eq!(paths(r"line:/start\s+end/"), 0);
        assert_eq!(paths("/^END/ims"), 1);
        assert_eq!(paths("/^END/i"), 0);
        assert!(cross.search_notes("/(?=a)/", false).is_empty());
        assert_eq!(regex_status("(?=a)", "i"), RegexStatus::Unsupported);
        assert_eq!(regex_status("(?:a)", "i"), RegexStatus::Ready);
        assert_eq!(regex_status("[", "i"), RegexStatus::Invalid);
        let shown = cross.search_lines(r"content:/start\s+end/", false, &["N.md".into()], 10);
        assert_eq!(shown["N.md"].iter().map(|l| l.line).collect::<Vec<_>>(), vec![1, 2]);
    }

    /// The search view reads a pattern itself to say it is not valid (searchQuery.ts `brokenRegex`). Same lists as
    /// searchSyntax.test.ts, S1208 TC review r2.
    #[test]
    fn the_patterns_searchsyntax_test_calls_broken_are() {
        for source in [
            "(?i)alpha", "(?i:alpha)", "(?P<name>a)", "a**", "a{2}{3}", "^*a", r"\b+a", "()*", "a|", "[](]", "[^](]", "[[(]", "[(*]",
            r"\[\(\)", "(?x) a # (",
        ] {
            assert_eq!(regex_status(source, "i"), RegexStatus::Ready, "{source}");
        }
        for source in ["[", "[a", "[^]", "[]", "(", "(a", "a)", "((a)", "*a", "a|*", "(+a)", "(?:?a)", "(a[)]"] {
            assert_eq!(regex_status(source, "i"), RegexStatus::Invalid, "{source}");
        }
        assert_eq!(regex_status("[a[(]b)]", "u"), RegexStatus::Ready);
        assert_eq!(regex_status("[a[b]", "u"), RegexStatus::Invalid);
        assert_eq!(Index::from_notes(&[("N.md", "ALPHA\n")]).search_notes("/(?i)alpha/", true).len(), 1);
    }

    #[test]
    fn highlights_use_utf16_columns_and_a_linear_matcher() {
        let accent = Index::from_notes(&[("N.md", "é c\n")]);
        let line = &accent.search_lines("/c/", false, &["N.md".into()], 5)["N.md"][0];
        assert_eq!(line.spans, vec![SearchSpan { from: 2, to: 3 }]);
        let text = format!("{}c", "a".repeat(40));
        let boom = Index::from_notes(&[("N.md", text.as_str())]);
        let started = std::time::Instant::now();
        let hit = boom.search_lines("/(a+)+b|c/", false, &["N.md".into()], 5);
        assert!(started.elapsed().as_secs() < 2, "catastrophic pattern took too long");
        assert!(hit["N.md"][0].spans.iter().any(|s| s.from == 40 && s.to == 41));
    }

    #[test]
    fn embedded_search_caps_sorts_and_cancels() {
        let mut owned = Vec::new();
        for i in 0..60 {
            owned.push((format!("N{i:02}.md"), "alpha\n".to_string()));
        }
        let notes: Vec<(&str, &str)> = owned.iter().map(|(p, t)| (p.as_str(), t.as_str())).collect();
        let index = Index::from_notes(&notes);
        let page = index.search_embedded("alpha").unwrap();
        assert_eq!(page.len(), 50);
        assert_eq!(page[0].path, "N00.md");
        assert_eq!(page[49].path, "N49.md");
        assert!(page[0].lines[0].text.chars().count() <= 240);
        assert!(page[0].lines.len() <= 5);
        let order = Index::from_notes(&[("B note.md", "alpha\n"), ("A note.md", "alpha\n")]);
        let ranked = order.search_embedded("alpha").unwrap();
        assert_eq!(
            ranked.iter().map(|h| h.path.as_str()).collect::<Vec<_>>(),
            ["A note.md", "B note.md"]
        );
        let long = "alpha ".to_string() + &"x".repeat(300);
        let clipped = Index::from_notes(&[("L.md", long.as_str())]);
        let row = &clipped.search_embedded("alpha").unwrap()[0].lines[0];
        assert!(row.text.chars().count() <= 240);
        assert!(row.spans.len() <= 16);
        assert!(row.spans.iter().all(|s| (s.to as usize) <= row.text.encode_utf16().count()));
        let wide = Index::from_notes(&[("A.md", "alpha\n"), ("B.md", "alpha\n"), ("C.md", "alpha\n")]);
        let mut checks = 0;
        let err = wide.search_embedded_live("alpha", || {
            checks += 1;
            checks <= 1
        });
        assert!(err.is_err(), "a stopped scan must not return a partial page");
    }

    #[test]
    fn a_long_regex_note_stays_inside_its_budget() {
        let body = "a\n".repeat(40_000);
        let index = Index::from_notes(&[("N.md", body.as_str())]);
        let started = std::time::Instant::now();
        let notes = index.search_notes("content:/a/", false);
        assert!(started.elapsed().as_secs() < 5, "line mapping took {:?}", started.elapsed());
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].count, 40_000);
        let mut checks = 0u32;
        let err = index.search_embedded_live("content:/a/", || {
            checks += 1;
            checks <= 1
        });
        assert!(err.is_err(), "cancelling during one note's regex returns no page");
        assert!(checks > 1, "the scan asked again while that note was still matching");
    }

    #[test]
    fn class_escapes_stay_ascii_inside_and_outside_a_class() {
        let index = Index::from_notes(&[("N.md", "é\n"), ("A.md", "a\n"), ("D.md", "-\n"), ("B.md", "b\n")]);
        let paths = |q: &str| {
            index
                .search_notes(q, false)
                .into_iter()
                .map(|n| n.path)
                .collect::<Vec<_>>()
        };
        assert!(paths(r"content:/[\w]/").iter().all(|p| p != "N.md"));
        assert!(paths(r"content:/.*[\w]/").iter().all(|p| p != "N.md"));
        assert!(paths(r"content:/[\W]/").iter().any(|p| p == "N.md"));
        assert!(paths(r"content:/[\W]/").iter().any(|p| p == "D.md"));
        assert!(paths(r"content:/[\w]/").iter().any(|p| p == "A.md"));
        assert!(paths(r"content:/.*[\w]/").iter().any(|p| p == "A.md"));
        assert!(paths(r"content:/[\w]/u").iter().any(|p| p == "N.md"));
        assert!(paths(r"content:/[a\W]/").iter().any(|p| p == "N.md"));
        assert!(paths(r"content:/[a\W]/").iter().any(|p| p == "A.md"));
        assert!(paths(r"content:/[a\W]/").iter().any(|p| p == "D.md"));
        assert!(paths(r"content:/[a\W]/").iter().all(|p| p != "B.md"));
    }

    #[test]
    fn regex_snippets_use_the_window_that_matched() {
        let plain = Index::from_notes(&[("N.md", "start\nend\n")]);
        let shown = plain.search_lines("section:(/^end/ OR start)", false, &["N.md".into()], 10);
        assert_eq!(shown["N.md"].iter().map(|l| l.line).collect::<Vec<_>>(), vec![1]);
        assert_eq!(plain.search_notes("section:(/^end/ OR start)", false)[0].count, 1);
        let nested = Index::from_notes(&[("N.md", "# H\nend\nstart\n")]);
        let lines = nested.search_lines("section:(block:(/^end/))", false, &["N.md".into()], 10);
        assert_eq!(lines["N.md"].iter().map(|l| l.line).collect::<Vec<_>>(), vec![2]);
        assert_eq!(nested.search_notes("section:(block:(/^end/))", false)[0].count, 1);
        let wider = Index::from_notes(&[("N.md", "# H\nstart\nxx\nend\n\nstart\nend\n")]);
        let only = wider.search_lines(r"section:(block:(/^start\nend/))", false, &["N.md".into()], 10);
        assert_eq!(only["N.md"].iter().map(|l| l.line).collect::<Vec<_>>(), vec![6, 7]);
    }

    #[test]
    fn plain_query_highlights_are_not_capped_by_native_spans() {
        let text = (0..129).map(|_| "a").collect::<Vec<_>>().join(" ");
        let index = Index::from_notes(&[("N.md", text.as_str())]);
        let plain = &index.search_lines("a", false, &["N.md".into()], 5)["N.md"][0];
        assert!(plain.spans.is_empty(), "a word query leaves highlighting to the page");
        assert_eq!(index.search_notes("a", false)[0].count, 129);
        let regex = &index.search_lines("/a/", false, &["N.md".into()], 5)["N.md"][0];
        assert_eq!(regex.spans.len(), 128);
        assert_eq!(index.search_notes("/a/", false)[0].count, 129);
    }

    #[test]
    fn embedded_snapshot_keeps_attachments() {
        let index = Index::from_notes(&[("Notes/Page.md", "hello\n"), ("alpha.png", "pixels")]);
        let notes_only = index.search_snap().search_embedded("file:alpha.png", || true).unwrap();
        assert!(notes_only.iter().all(|hit| hit.path != "alpha.png"));
        let page = index
            .search_embedded_snap()
            .search_embedded("file:alpha.png", || true)
            .unwrap();
        assert!(page.iter().any(|hit| hit.path == "alpha.png"));
        assert!(index.search_snap().search_notes("file:alpha.png", false, || true).unwrap().is_empty());
    }

    #[test]
    fn all_matches_scans_are_bounded_by_time_not_calls() {
        use std::time::{Duration, Instant};
        // 200 KB, no `x`. `/(.*x)?/s` is an empty match at every position and each
        // find_at reads to the end looking for `x`. `/(w.*x|w)/s` matches one `w` at a
        // time, but each match also reads to the end. Both are O(n²) in n calls.
        let long = "word ".repeat(40_000);
        let index = Index::from_notes(&[("Long.md", long.as_str()), ("Short.md", "wx marks\n")]);
        let paths = ["Long.md".to_string(), "Short.md".to_string()];
        let quick = Duration::from_secs(3);
        for query in [r"/(.*x)?/s", r"/(w.*x|w)/s"] {
            let started = Instant::now();
            let page = index.search_embedded(query).expect("a spent budget is not a cancel");
            assert!(started.elapsed() < quick, "{query}: query block took {:?}", started.elapsed());
            assert!(page.iter().any(|hit| hit.path == "Long.md"), "{query}: the note still matches");
            let started = Instant::now();
            let notes = index.search_notes(query, false);
            assert!(started.elapsed() < quick, "{query}: counts took {:?}", started.elapsed());
            assert!(notes.iter().any(|n| n.path == "Long.md"));
            let started = Instant::now();
            let lines = index.search_lines(query, false, &paths, 5);
            assert!(started.elapsed() < quick, "{query}: shown lines took {:?}", started.elapsed());
            // A spent budget on one note does not cancel the next one.
            assert!(lines.contains_key("Short.md"), "{query}: the next note still gets its lines");
        }
        let lines = index.search_lines(r"/(.*x)?/s", false, &paths, 5);
        assert!(lines["Short.md"][0].spans.iter().any(|s| s.from == 0 && s.to == 2));
        let notes = index.search_notes(r"/(.*x)?/s", false);
        assert!(notes.iter().any(|n| n.path == "Short.md" && n.count >= 1));
    }

    #[test]
    fn ordinary_regex_counts_stay_exact_under_the_scan_clock() {
        // 90 KB with 25,000 matches: linear work, far below the clock.
        let text = "one e two e three\n".repeat(5_000);
        let index = Index::from_notes(&[("N.md", text.as_str())]);
        assert_eq!(index.search_notes("/e/", false)[0].count, 25_000);
        let page = index.search_embedded("/e/").unwrap();
        assert_eq!(page[0].lines.len(), 5);
    }

    fn nested(kind: &str, depth: usize, leaf: &str) -> String {
        format!("{}{}{}", format!("{kind}:(").repeat(depth), leaf, ")".repeat(depth))
    }

    #[test]
    fn nested_region_queries_are_memoized_and_unchanged() {
        // Small note: two heading chains, tasks and blocks, so regions overlap and repeat.
        let note = "\
# A
intro foo
## B
- [ ] foo task
### C
para foo bar

para baz
#### D
- [x] done foo
##### E
foo deep
###### F
last foo line
## B2
other foo
### C2
- [ ] bar
";
        let index = Index::from_notes(&[("N.md", note), ("M.md", "# T\nfoo\n## U\nbar\n")]);
        // Two heading levels keep the plain walk cheap at the depth cap (32).
        let shallow = Index::from_notes(&[("S.md", "# T\nfoo\n## U\nfoo bar\n- [ ] foo\n")]);
        let paths = ["N.md".to_string(), "M.md".to_string(), "S.md".to_string()];
        let mut queries = Vec::new();
        for depth in [1, 2, 3, 5, 8] {
            queries.push(nested("section", depth, "foo"));
            queries.push(nested("section", depth, "(foo bar)"));
            queries.push(nested("section", depth, "-baz"));
            queries.push(nested("section", depth, "/fo+/"));
            queries.push(nested("section", depth, "block:(foo)"));
            queries.push(nested("section", depth, "task:(foo)"));
            queries.push(nested("section", depth, "line:(foo)"));
            queries.push(nested("section", depth, "nothere"));
        }
        queries.push("section:(block:(section:(foo)))".into());
        queries.push("section:(foo) OR section:(section:(bar))".into());
        let mut capped = Vec::new();
        for depth in [30, 31, 32, 33] {
            capped.push(nested("section", depth, "foo"));
            capped.push(nested("section", depth, "(foo bar)"));
            capped.push(nested("section", depth, "task:(foo)"));
            capped.push(format!("section:(block:({}))", nested("section", depth, "foo")));
            capped.push(nested("section", depth, "nothere"));
        }
        let run = |index: &Index, queries: &[String], off: bool| {
            REGION_MEMO_OFF.with(|flag| flag.set(off));
            let out: Vec<_> = queries
                .iter()
                .map(|q| {
                    (
                        index.search_notes(q, false),
                        index.search_lines(q, false, &paths, 50),
                        index.search_embedded(q).unwrap(),
                    )
                })
                .collect();
            REGION_MEMO_OFF.with(|flag| flag.set(false));
            out
        };
        for (index, queries) in [(&index, &queries), (&shallow, &capped)] {
            let plain = run(index, queries, true);
            let memo = run(index, queries, false);
            for (i, q) in queries.iter().enumerate() {
                assert_eq!(memo[i], plain[i], "{q}: the memo changed the answer");
            }
            assert!(plain.iter().any(|(notes, _, _)| !notes.is_empty()), "the corpus has matches");
            assert!(plain.iter().any(|(notes, _, _)| notes.is_empty()), "and some misses");
        }
    }

    #[test]
    fn deeply_nested_sections_over_a_long_note_return_quickly() {
        // Six heading levels in one chain, then a few thousand body lines under the last.
        let mut note = String::from("# a\n## b\n### c\n#### d\n##### e\n###### f\n");
        for i in 0..4_000 {
            note.push_str(&format!("body line {i}\n"));
        }
        note.push_str("foo at the end\n");
        let index = Index::from_notes(&[("N.md", note.as_str())]);
        let paths = ["N.md".to_string()];
        let found = nested("section", 32, "foo");
        let missing = nested("section", 32, "nothere");
        let started = std::time::Instant::now();
        let notes = index.search_notes(&found, false);
        let lines = index.search_lines(&found, false, &paths, 5);
        let page = index.search_embedded(&found).unwrap();
        let none = index.search_notes(&missing, false);
        assert!(started.elapsed().as_secs() < 3, "nested sections took {:?}", started.elapsed());
        assert_eq!(notes.len(), 1);
        assert!(notes[0].count >= 1);
        assert!(lines["N.md"].iter().any(|l| l.text == "foo at the end"));
        assert_eq!(page.len(), 1);
        assert!(none.is_empty());

        // One `#` over 20,000 sibling `##` sections, each with foo. Line building (counts,
        // lines, snippets) must reuse the match phase's memo entries, not start new
        // depth chains at every level: that held about 500 entries per heading.
        const SIBLINGS: usize = 20_000;
        let mut note = String::from("# top\n");
        for i in 0..SIBLINGS {
            note.push_str(&format!("## s{i} foo\n"));
        }
        let index = Index::from_notes(&[("W.md", note.as_str())]);
        let paths = ["W.md".to_string()];
        let run = |q: &String| {
            (
                index.search_notes(q, false),
                index.search_lines(q, false, &paths, 50),
                index.search_match(std::slice::from_ref(q)),
                index.search_embedded(q).unwrap(),
            )
        };
        let shallow = run(&"section:(foo)".to_string());
        assert_eq!(shallow.0.len(), 1);
        assert_eq!(shallow.0[0].count, SIBLINGS as u32);
        assert_eq!(shallow.2, vec![vec!["W.md".to_string()]]);
        REGION_MEMO_PEAK.with(|peak| peak.set(0));
        let started = std::time::Instant::now();
        let deep = run(&found);
        let took = started.elapsed();
        let peak = REGION_MEMO_PEAK.with(|peak| peak.get());
        // Generous for a debug build under load: about 12 s here for all four calls, against
        // 66 s and 2.1 GB before line building shared the match phase's memo entries.
        assert!(took.as_secs() < 45, "20,000 sibling sections took {took:?}");
        // The exact guard. The match phase stores about one entry per (scope, level): 31 levels
        // of `# top` over its 20,001 sections (620,032 here). Line building now adds none;
        // before, it added about 500 per heading.
        assert!(peak <= 32 * (SIBLINGS + 1), "region memo held {peak} entries");
        assert_eq!(deep, shallow, "32 nested sections answer like one");
    }
}
