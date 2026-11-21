//! Search evaluation over indexed text/tags/properties. The TS searchVault reference is the spec.
//! Results retain BTreeMap path order; locale sorting/exclusions belong to the frontend.
use super::parse::Note;
use super::props::PropertyValue;
use super::query::{parse_query, Field, Query};
use super::regions::{blocks, sections, tasks};
use regex::{Regex, RegexBuilder};
use super::tags::is_js_space;
use super::{basename, is_note_path, nameless_md, Index, Node};
use crate::model::{EmbeddedHit, SearchLine, SearchNote, SearchSpan};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

#[cfg(test)]
use std::cell::RefCell;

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

    /// Query-block page. The caller drops the vault lock before this walks notes.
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
    let plan = Plan::new(&q, match_case);
    let mut out = Vec::new();
    let mut seen = 0usize;
    for (path, node) in notes {
        if !live() {
            return Err(());
        }
        on_search_note(seen);
        seen += 1;
        let mut eval = Evaluation::new(&plan, path, &node.note);
        if !eval.passes(&q) {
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
        let plan = Plan::new(&q, match_case);
        for path in paths {
            if found.contains_key(path) || !is_note_path(path) {
                continue;
            }
            let Some(node) = self.files.get(path).filter(|n| !n.is_dir) else {
                continue;
            };
            let mut eval = Evaluation::new(&plan, path, &node.note);
            if !eval.passes(&q) {
                continue;
            }
            let lines: Vec<_> = eval
                .shown_lines()
                .into_iter()
                .take(limit as usize)
                .map(|(line, text)| {
                    let spans = eval.display_spans(line, text, SPAN_CAP);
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

/// When a non-Unicode pattern is rejected for matching invalid UTF-8, compile it
/// as Unicode scalars and keep ASCII class escapes ASCII. `.` and `[^x]` then match.
fn relax_ascii(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut chars = source.chars().peekable();
    let mut class = 0i32;
    while let Some(c) = chars.next() {
        if c == '\\' {
            let Some(n) = chars.next() else {
                out.push('\\');
                break;
            };
            if class == 0 {
                let repl = match n {
                    'w' => "[A-Za-z0-9_]",
                    'W' => "[^A-Za-z0-9_]",
                    'd' => "[0-9]",
                    'D' => "[^0-9]",
                    's' => "[ \t\n\r\u{000c}]",
                    'S' => "[^ \t\n\r\u{000c}]",
                    _ => {
                        out.push('\\');
                        out.push(n);
                        continue;
                    }
                };
                out.push_str(repl);
            } else {
                out.push('\\');
                out.push(n);
            }
            continue;
        }
        if c == '[' {
            class += 1;
        } else if c == ']' && class > 0 {
            class -= 1;
        }
        out.push(c);
    }
    out
}

fn compile_regex(source: &str, flags: &str) -> Option<Regex> {
    if source.is_empty() || source.len() > MAX_PATTERN || unsupported_syntax(source) {
        return None;
    }
    let flags = usable_flags(flags)?;
    let build = |pattern: &str, unicode: bool| {
        RegexBuilder::new(pattern)
            .case_insensitive(flags.contains('i'))
            .multi_line(flags.contains('m'))
            .dot_matches_new_line(flags.contains('s'))
            .unicode(unicode)
            .size_limit(1 << 20)
            .dfa_size_limit(1 << 20)
            .build()
            .ok()
    };
    let unicode = flags.contains('u');
    if let Some(re) = build(source, unicode) {
        return Some(re);
    }
    if unicode {
        return None;
    }
    // `.`, `[^x]`, and `\W` are rejected when Unicode mode is off. Retry on scalars.
    build(&relax_ascii(source), true)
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
        Query::Term { sensitive, field, text } => {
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
                    Field::File => re.is_match(basename(self.raw_path)),
                    Field::Path => re.is_match(self.raw_path),
                    Field::Tag => self.note.tags.iter().any(|tag| re.is_match(tag)),
                    Field::Any | Field::Content => re.is_match(raw),
                }
            }
            Query::Prop { key, value } => self.note.props.as_ref().is_some_and(|fm| {
                fm.props.iter().any(|p| {
                    p.key.to_lowercase() == *key
                        && value.as_ref().is_none_or(|inner| {
                            let test = |text: &str| {
                                let folded = text.to_lowercase();
                                holds(inner, text, &folded, self.plan)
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
                                holds(inner, text, &lower, self.plan)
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
            } => self.term_passes(text, field, *sensitive),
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
            Field::File => re.is_match(basename(self.raw_path)),
            Field::Path => re.is_match(self.raw_path),
            Field::Tag => self.note.tags.iter().any(|tag| re.is_match(tag)),
            Field::Any | Field::Content => {
                if *field == Field::Any && self.scope.is_none() && !nameless_md(self.raw_path) {
                    let name = basename(self.raw_path);
                    let stem = if is_note_path(name) {
                        &name[..name.len() - 3]
                    } else {
                        name
                    };
                    if re.is_match(stem) {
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
                re.is_match(&hay)
            }
        }
    }
    /// Ranges of `q` inside the current window. One unshrunk range unwraps same-kind operators.
    fn region_ranges(&mut self, q: &Query) -> Vec<(usize, usize)> {
        if self.depth >= 32 {
            return Vec::new();
        }
        self.depth += 1;
        let ranges = self.matching_ranges(q);
        self.depth -= 1;
        ranges
    }
    fn matching_ranges(&mut self, q: &Query) -> Vec<(usize, usize)> {
        let (start, end) = self.scope.unwrap_or((0, self.note.lines.len()));
        if start >= end {
            return Vec::new();
        }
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
                    let ranges = self.region_ranges(leaf.query);
                    let part = direct_part(leaf.query);
                    let positive = part.is_some_and(has_positive);
                    for (a, b) in ranges {
                        if a >= note.lines.len() {
                            continue;
                        }
                        if !positive {
                            out[a] = Some(note.lines[a].text.as_str());
                            continue;
                        }
                        let Some(part) = part else { continue };
                        let end = b.min(note.lines.len());
                        for i in a..end {
                            let line = &note.lines[i];
                            if line_relevant(&line.text, &line.lower, part, self.plan) {
                                out[i] = Some(line.text.as_str());
                            }
                        }
                        // A pattern under `line:` stays on one line. The rest may cross.
                        let mut crossed = Vec::new();
                        content_overlap(&note.lines, part, self.plan, a, end, false, &mut crossed);
                        for i in crossed {
                            out[i] = Some(note.lines[i].text.as_str());
                        }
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
    fn display_spans(&self, line: u32, text: &str, cap: usize) -> Vec<SearchSpan> {
        let mut spans = Vec::new();
        let folded = self.folded_line(line, text);
        for word in &self.plan.highlights {
            push_utf16_finds(&folded, word, &mut spans);
        }
        push_sensitive_spans(self.plan, text, &folded, &mut spans);
        if line > 0 {
            if let Some(extra) = self.regex_spans.get(line as usize - 1) {
                if self
                    .note
                    .lines
                    .get(line as usize - 1)
                    .is_some_and(|l| l.text == text)
                {
                    for &(start, end) in extra {
                        if let Some((from, to)) = byte_span_to_utf16(text, start, end) {
                            spans.push(SearchSpan { from, to });
                        }
                    }
                }
            }
        }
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
        self.walk_regex_spans(root, false, None, &mut spans);
        spans
    }
    fn walk_regex_spans(
        &mut self,
        q: &Query,
        in_line: bool,
        region: Option<(usize, usize)>,
        spans: &mut Vec<Vec<(usize, usize)>>,
    ) {
        match q {
            Query::And { parts } | Query::Or { parts } => {
                for p in parts {
                    self.walk_regex_spans(p, in_line, region, spans);
                }
            }
            Query::Not { .. } => {}
            Query::Line { part } => self.walk_regex_spans(part, true, region, spans),
            Query::Section { .. } | Query::Block { .. } | Query::Task { .. } => {
                if in_line {
                    return;
                }
                let Some(part) = direct_part(q) else {
                    return;
                };
                if region.is_none() {
                    let ranges = self.region_ranges(q);
                    for range in ranges {
                        self.walk_regex_spans(part, false, Some(range), spans);
                    }
                } else {
                    // Already inside a matching region. Nested operators keep that window,
                    // which is also the window shown lines search.
                    self.walk_regex_spans(part, false, region, spans);
                }
            }
            Query::Prop { value, .. } => {
                if let Some(value) = value {
                    self.walk_regex_spans(value, true, region, spans);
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
    for m in re.find_iter(&hay) {
        if m.range().is_empty() {
            continue;
        }
        let (from, to) = (m.start(), m.end());
        for (n, &off) in offs.iter().enumerate() {
            let len = lines[start + n].text.len();
            let next = if n + 1 < offs.len() {
                offs[n + 1]
            } else {
                hay.len()
            };
            if from < next && to > off {
                show.push(start + n);
            }
            let content_end = off + len;
            if from < content_end && to > off {
                let a = from.max(off) - off;
                let b = to.min(content_end) - off;
                if a < b {
                    spans.push((start + n, a, b));
                }
            }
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
    for i in start..end {
        for m in re.find_iter(&lines[i].text) {
            if !m.range().is_empty() {
                spans.push((i, m.start(), m.end()));
            }
        }
    }
    spans
}

/// Content patterns inside a region, except ones under `line:`, which stay on one line.
fn content_overlap(
    lines: &[super::parse::Line],
    q: &Query,
    plan: &Plan,
    start: usize,
    end: usize,
    in_line: bool,
    out: &mut Vec<usize>,
) {
    match q {
        Query::And { parts } | Query::Or { parts } => {
            for p in parts {
                content_overlap(lines, p, plan, start, end, in_line, out);
            }
        }
        Query::Not { .. } => {}
        Query::Line { part } => content_overlap(lines, part, plan, start, end, true, out),
        Query::Section { part } | Query::Block { part } => {
            if !in_line {
                content_overlap(lines, part, plan, start, end, false, out);
            }
        }
        Query::Task { part, .. } => {
            if !in_line {
                if let Some(part) = part {
                    content_overlap(lines, part, plan, start, end, false, out);
                }
            }
        }
        Query::Prop { value, .. } => {
            if let Some(value) = value {
                content_overlap(lines, value, plan, start, end, true, out);
            }
        }
        Query::Regex {
            source,
            flags,
            field: Field::Any | Field::Content,
        } if !in_line => {
            if let Some(re) = regex_of(plan, source, flags) {
                out.extend(scan_regex(lines, start, end, re).0);
            }
        }
        _ => {}
    }
}

fn byte_span_to_utf16(text: &str, start: usize, end: usize) -> Option<(u32, u32)> {
    if start > end || end > text.len() || !text.is_char_boundary(start) || !text.is_char_boundary(end) {
        return None;
    }
    let from = text[..start].encode_utf16().count() as u32;
    let to = from + text[start..end].encode_utf16().count() as u32;
    (from < to).then_some((from, to))
}

fn push_utf16_finds(hay: &str, needle: &str, spans: &mut Vec<SearchSpan>) {
    if needle.is_empty() {
        return;
    }
    let mut from = 0;
    while let Some(i) = hay[from..].find(needle) {
        let start = from + i;
        let end = start + needle.len();
        if let Some((a, b)) = byte_span_to_utf16(hay, start, end) {
            spans.push(SearchSpan { from: a, to: b });
        }
        if end <= from {
            break;
        }
        from = end;
    }
}

fn push_sensitive_spans(plan: &Plan, text: &str, lower: &str, spans: &mut Vec<SearchSpan>) {
    fn visit(node: &Query, text: &str, lower: &str, spans: &mut Vec<SearchSpan>) {
        match node {
            Query::And { parts } | Query::Or { parts } => {
                for p in parts {
                    visit(p, text, lower, spans);
                }
            }
            Query::Not { .. } => {}
            Query::Line { part } | Query::Section { part } | Query::Block { part } => {
                visit(part, text, lower, spans)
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
            } => push_utf16_finds(if *flag { text } else { lower }, needle, spans),
            _ => {}
        }
    }
    visit(plan.root, text, lower, spans);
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
    let plan = Plan::new(&q, false);
    let mut matched: Vec<(&str, &Note)> = Vec::new();
    for (path, node) in files {
        if !live() {
            return Err(());
        }
        if node.is_dir {
            continue;
        }
        let mut eval = Evaluation::new(&plan, path, &node.note);
        if eval.passes(&q) {
            matched.push((path, &node.note));
        }
    }
    matched.sort_by(|a, b| embedded_sort_key(a.0).cmp(&embedded_sort_key(b.0)).then(a.0.cmp(b.0)));
    matched.truncate(EMBED_NOTES);
    let mut hits = Vec::with_capacity(matched.len());
    for (path, note) in matched {
        if !live() {
            return Err(());
        }
        let mut eval = Evaluation::new(&plan, path, note);
        let mut lines = Vec::new();
        for (line, text) in eval.shown_lines().into_iter().take(EMBED_LINES) {
            let spans = eval.display_spans(line, text, usize::MAX);
            let (text, spans) = clip_embedded(text, spans);
            lines.push(SearchLine { line, text, spans });
        }
        hits.push(EmbeddedHit {
            path: path.to_string(),
            lines,
        });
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

/// Whether one line of a region holds a word or content pattern the query asks for.
fn line_relevant(raw: &str, lower: &str, q: &Query, plan: &Plan) -> bool {
    let mut all = Vec::new();
    leaves(q, false, &mut all);
    for (leaf, negated) in all {
        if negated {
            continue;
        }
        match leaf {
            Query::Term { .. } => {
                if text_of(leaf).is_some_and(|t| !t.is_empty()) && holds(leaf, raw, lower, plan) {
                    return true;
                }
            }
            Query::Regex {
                field: Field::Any | Field::Content,
                ..
            } => {
                if holds(leaf, raw, lower, plan) {
                    return true;
                }
            }
            Query::Line { part } | Query::Section { part } | Query::Block { part } => {
                if line_relevant(raw, lower, part, plan) {
                    return true;
                }
            }
            Query::Task { part: Some(part), .. } => {
                if line_relevant(raw, lower, part, plan) {
                    return true;
                }
            }
            Query::Prop { value: Some(value), .. } => {
                if line_relevant(raw, lower, value, plan) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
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
    fn visit(plan: &Plan, node: &Query, text: &str, lower: &str, spans: &mut Vec<(usize, usize)>) {
        match node {
            Query::And { parts } | Query::Or { parts } => {
                for p in parts {
                    visit(plan, p, text, lower, spans);
                }
            }
            Query::Not { .. } => {}
            Query::Line { part } | Query::Section { part } | Query::Block { part } => {
                visit(plan, part, text, lower, spans);
            }
            Query::Task { part, .. } => {
                if let Some(part) = part {
                    visit(plan, part, text, lower, spans);
                }
            }
            Query::Prop { value, .. } => {
                if let Some(value) = value {
                    visit(plan, value, text, lower, spans);
                }
            }
            Query::Term {
                text: needle,
                sensitive: Some(flag),
                field: Field::Any | Field::Content,
            } => push_finds(if *flag { text } else { lower }, needle, spans),
            Query::Regex {
                source,
                flags,
                field: Field::Any | Field::Content,
            } => {
                if let Some(re) = regex_of(plan, source, flags) {
                    for m in re.find_iter(text) {
                        if !m.range().is_empty() {
                            spans.push((m.start(), m.end()));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    visit(plan, plan.root, text, lower, spans);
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
        Query::Regex { source, flags, .. } => regex_of(plan, source, flags).is_some_and(|re| re.is_match(raw)),
        _ => false,
    }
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
}
