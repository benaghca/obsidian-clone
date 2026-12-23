//! Search query parser: a line-by-line port of `parseQuery` (`src/shell/searchQuery.ts`),
//! which stays the spec. `fixtures/parity/query.json` checks both against the same cases.
//!
//! `\s` and `trim()` use JavaScript's whitespace (`tags::is_js_space`, `tags::js_trim`).
//! Operator names are ASCII letters with internal hyphens (`/^([a-z]+(?:-[a-z]+)*):/i`).
//! Nesting deeper than 64 levels of `(`, negating `-`, or `[property]` returns `None`.
//! `sensitive` is serialized only when it differs from the global match-case switch.

#![allow(dead_code)]

use super::tags::{is_js_space, js_trim};
use serde::Serialize;

/// Deeper than this many `(`, negating `-`, or `[property]` is nothing to search for.
const QUERY_DEPTH: usize = 64;
const FLAG_CHARS: &[u8] = b"dgimsuvy";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Field {
    Any,
    Content,
    File,
    Path,
    Tag,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum TaskKind {
    Any,
    Todo,
    Done,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub(super) enum Query {
    And {
        parts: Vec<Query>,
    },
    Or {
        parts: Vec<Query>,
    },
    Not {
        part: Box<Query>,
    },
    /// A word or phrase, folded unless `sensitive`, looked for in `field`. `quoted` is set only where it
    /// tells text from a comparison: `[status:">2"]` looks for the text, `[status:>2]` compares.
    Term {
        text: String,
        field: Field,
        #[serde(skip_serializing_if = "Option::is_none")]
        sensitive: Option<bool>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        quoted: bool,
    },
    /// Every term of `part` on one line.
    Line {
        part: Box<Query>,
    },
    /// A heading's section, including its subsections.
    Section {
        part: Box<Query>,
    },
    /// One block: a paragraph, heading, list item, table, or fence.
    Block {
        part: Box<Query>,
    },
    /// A task of `kind`. `part` is `None` when every task of that kind matches.
    Task {
        kind: TaskKind,
        part: Option<Box<Query>>,
    },
    /// A regular expression. An insensitive pattern has `i` in `flags`.
    Regex {
        source: String,
        flags: String,
        field: Field,
    },
    /// A property by name; `value`, if given, must match one of its values.
    Prop {
        key: String,
        value: Option<Box<Query>>,
    },
}

enum Unary {
    Or,
    Query(Query),
    None,
}

enum Op {
    Line,
    Section,
    Block,
    Task(TaskKind),
    Case(bool),
    Field(Field),
}

/// The query, or `None` when there is nothing to search for.
pub(super) fn parse_query(input: &str, match_case: bool) -> Option<Query> {
    let mut parser = Parser {
        input,
        match_case,
        at: 0,
        depth: 0,
        too_deep: false,
        in_property: false,
    };
    let parsed = parser.group('\0', Field::Any, match_case);
    if parser.too_deep { None } else { parsed }
}

struct Parser<'a> {
    input: &'a str,
    match_case: bool,
    at: usize,
    depth: usize,
    too_deep: bool,
    /// Inside `[property:...]`, where `]` ends a word.
    in_property: bool,
}

impl<'a> Parser<'a> {
    fn fold(&self, text: &str, sensitive: bool) -> String {
        if sensitive { text.to_owned() } else { text.to_lowercase() }
    }

    fn enter(&mut self) -> bool {
        if self.depth >= QUERY_DEPTH {
            self.too_deep = true;
            return false;
        }
        self.depth += 1;
        true
    }

    fn leave(&mut self) {
        self.depth -= 1;
    }

    fn peek(&self) -> Option<char> {
        self.input[self.at..].chars().next()
    }

    fn bump(&mut self) -> Option<char> {
        let c = self.peek()?;
        self.at += c.len_utf8();
        Some(c)
    }

    fn space(&mut self) {
        while self.peek().is_some_and(is_js_space) {
            self.bump();
        }
    }

    /// A quoted phrase or a bare word (which ends at a space or a closing bracket).
    fn word(&mut self) -> &'a str {
        if self.peek() == Some('"') {
            let start = self.at + 1;
            if let Some(rel) = self.input[start..].find('"') {
                let end = start + rel;
                self.at = end + 1;
                &self.input[start..end]
            } else {
                self.at = self.input.len();
                &self.input[start..]
            }
        } else {
            let start = self.at;
            while let Some(c) = self.peek() {
                if is_js_space(c) || c == '(' || c == ')' || (self.in_property && c == ']') {
                    break;
                }
                self.bump();
            }
            &self.input[start..self.at]
        }
    }

    /// A finished `/pattern/flags` token, or `None` when this word is not one. Does not consume.
    fn look_regex(&self) -> Option<(String, String, usize)> {
        let rest = &self.input[self.at..];
        let mut chars = rest.char_indices();
        if chars.next().map(|(_, c)| c) != Some('/') {
            return None;
        }
        let mut source = String::new();
        let mut closed = None;
        while let Some((idx, c)) = chars.next() {
            if c == '\n' || c == '\r' {
                return None;
            }
            if c == '\\' {
                match chars.next() {
                    Some((_, '/')) => source.push('/'),
                    Some((_, n)) => {
                        source.push('\\');
                        source.push(n);
                    }
                    None => source.push('\\'),
                }
                continue;
            }
            if c == '/' {
                closed = Some(idx);
                break;
            }
            source.push(c);
        }
        let slash = closed?;
        let bytes = rest.as_bytes();
        let mut i = slash + '/'.len_utf8();
        let mut flags = String::new();
        while i < bytes.len() && FLAG_CHARS.contains(&bytes[i]) {
            flags.push(bytes[i] as char);
            i += 1;
        }
        let boundary = if i >= bytes.len() {
            true
        } else {
            let c = rest[i..].chars().next().unwrap();
            is_js_space(c) || c == ')' || (self.in_property && c == ']')
        };
        if !boundary {
            return None;
        }
        Some((source, flags, self.at + i))
    }

    fn group(&mut self, stop: char, field: Field, sensitive: bool) -> Option<Query> {
        let mut parts: Vec<Vec<Query>> = vec![Vec::new()];
        self.space();
        while self.at < self.input.len() && self.peek() != Some(stop) {
            match self.unary(field, sensitive) {
                Unary::Or => parts.push(Vec::new()),
                Unary::Query(q) => parts.last_mut().unwrap().push(q),
                Unary::None => {}
            }
            self.space();
        }
        if self.peek() == Some(stop) {
            self.bump();
        }
        let mut ors: Vec<Query> = parts.into_iter().filter_map(all).collect();
        if ors.len() > 1 {
            Some(Query::Or { parts: ors })
        } else {
            ors.pop()
        }
    }

    fn unary(&mut self, field: Field, sensitive: bool) -> Unary {
        if self.peek() == Some(')') || (self.in_property && self.peek() == Some(']')) {
            self.bump();
            return Unary::None;
        }
        if self.input[self.at..].starts_with("OR")
            && self.input[self.at + 2..].chars().next().is_none_or(|c| c == ')' || is_js_space(c))
        {
            self.at += 2;
            return Unary::Or;
        }
        if self.peek() == Some('-')
            && self.input[self.at + 1..].chars().next().is_some_and(|c| !is_js_space(c))
        {
            self.at += 1;
            if !self.enter() {
                return Unary::None;
            }
            let q = self.unary(field, sensitive);
            self.leave();
            return match q {
                Unary::Query(part) => Unary::Query(Query::Not { part: Box::new(part) }),
                Unary::Or | Unary::None => Unary::None,
            };
        }
        if self.peek() == Some('(') {
            self.at += 1;
            if !self.enter() {
                return Unary::None;
            }
            let q = self.group(')', field, sensitive);
            self.leave();
            return q.map_or(Unary::None, Unary::Query);
        }
        if self.peek() == Some('[') && self.input.as_bytes().get(self.at + 1) != Some(&b'[') {
            if !self.enter() {
                self.at += 1;
                return Unary::None;
            }
            let q = self.property(sensitive);
            self.leave();
            return q.map_or(Unary::None, Unary::Query);
        }
        if let Some((op, len)) = operator(&self.input[self.at..]) {
            // A run of case prefixes is one override: the innermost flag wins.
            // Recursing once per prefix overflows the stack on a long chain.
            if matches!(op, Op::Case(_)) {
                let mut next = sensitive;
                while let Some((Op::Case(flag), len)) = operator(&self.input[self.at..]) {
                    self.at += len;
                    self.space();
                    next = flag;
                }
                let _ = len;
                return self.unary(field, next);
            }
            self.at += len;
            let inner = if self.peek() == Some('(') {
                self.at += 1;
                if !self.enter() {
                    None
                } else {
                    let q = self.group(')', Field::Any, sensitive);
                    self.leave();
                    q
                }
            } else if let Some((source, flags, end)) = self.look_regex() {
                // `path:/Projects/` has no metacharacter and no flags, so it stays a path word.
                let legacy = matches!(op, Op::Field(Field::Path)) && flags.is_empty() && !has_meta(&source);
                if legacy {
                    self.word_term(Field::Any, sensitive)
                } else {
                    self.at = end;
                    Some(self.regex_term(source, flags, Field::Any, sensitive))
                }
            } else {
                self.word_term(Field::Any, sensitive)
            };
            return match op {
                Op::Task(kind) => Unary::Query(Query::Task { kind, part: inner.map(Box::new) }),
                Op::Line | Op::Section | Op::Block => match inner {
                    Some(part) => Unary::Query(match op {
                        Op::Section => Query::Section { part: Box::new(part) },
                        Op::Block => Query::Block { part: Box::new(part) },
                        _ => Query::Line { part: Box::new(part) },
                    }),
                    None => Unary::None,
                },
                Op::Field(f) => match inner {
                    Some(part) => self.scoped(part, f, sensitive).map_or(Unary::None, Unary::Query),
                    None => Unary::None,
                },
                Op::Case(_) => Unary::None,
            };
        }
        if let Some((source, flags, end)) = self.look_regex() {
            self.at = end;
            return Unary::Query(self.regex_term(source, flags, field, sensitive));
        }
        self.word_term(field, sensitive).map_or(Unary::None, Unary::Query)
    }

    fn word_term(&mut self, field: Field, sensitive: bool) -> Option<Query> {
        let quoted = self.peek() == Some('"');
        let word = self.word();
        self.term(&self.fold(word, sensitive), field, sensitive, quoted)
    }

    fn property(&mut self, sensitive: bool) -> Option<Query> {
        self.at += 1;
        let raw_key = if self.peek() == Some('"') {
            self.word()
        } else {
            let start = self.at;
            while let Some(c) = self.peek() {
                if c == ':' || c == ']' {
                    break;
                }
                self.bump();
            }
            &self.input[start..self.at]
        };
        let mut value = None;
        if self.peek() == Some(':') {
            self.at += 1;
            self.in_property = true;
            value = self.group(']', Field::Any, sensitive).map(Box::new);
            self.in_property = false;
        } else if self.peek() == Some(']') {
            self.at += 1;
        }
        let key = js_trim(raw_key);
        if key.is_empty() {
            None
        } else {
            Some(Query::Prop { key: key.to_lowercase(), value })
        }
    }

    fn term(&self, text: &str, field: Field, sensitive: bool, quoted: bool) -> Option<Query> {
        let t = js_trim(text);
        if t.is_empty() {
            return None;
        }
        let text = match field {
            Field::Tag => {
                let lower = t.to_lowercase();
                lower.strip_prefix('#').unwrap_or(&lower).to_owned()
            }
            Field::Path => t.trim_matches('/').to_owned(),
            Field::Any | Field::Content | Field::File => t.to_owned(),
        };
        let stored = (field != Field::Tag && sensitive != self.match_case).then_some(sensitive);
        let quoted = quoted && text.starts_with(['<', '>']);
        Some(Query::Term { text, field, sensitive: stored, quoted })
    }

    fn regex_term(&self, source: String, mut flags: String, field: Field, sensitive: bool) -> Query {
        if !sensitive && !flags.contains('i') {
            flags.push('i');
        }
        Query::Regex { source, flags, field }
    }

    /// `file:(a OR b)`: the operator's field given to every term inside.
    fn scoped(&self, q: Query, field: Field, sensitive: bool) -> Option<Query> {
        match q {
            Query::Term { text, sensitive: term_sensitive, quoted, .. } => {
                self.term(&text, field, term_sensitive.unwrap_or(sensitive), quoted)
            }
            Query::Regex { source, flags, .. } => Some(Query::Regex { source, flags, field }),
            Query::Not { part } => Some(Query::Not { part: Box::new(self.scoped(*part, field, sensitive)?) }),
            Query::And { parts } => Some(Query::And {
                parts: parts.into_iter().filter_map(|p| self.scoped(p, field, sensitive)).collect(),
            }),
            Query::Or { parts } => Some(Query::Or {
                parts: parts.into_iter().filter_map(|p| self.scoped(p, field, sensitive)).collect(),
            }),
            Query::Line { .. } | Query::Section { .. } | Query::Block { .. } | Query::Task { .. } | Query::Prop { .. } => {
                Some(q)
            }
        }
    }
}

/// `/^([a-z]+(?:-[a-z]+)*):/i` where the name is an operator.
fn operator(s: &str) -> Option<(Op, usize)> {
    let bytes = s.as_bytes();
    if bytes.first().is_none_or(|b| !b.is_ascii_alphabetic()) {
        return None;
    }
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        i += 1;
    }
    while i < bytes.len() && bytes[i] == b'-' {
        let dash = i;
        i += 1;
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
            i += 1;
        }
        if start == i {
            i = dash;
            break;
        }
    }
    if bytes.get(i) != Some(&b':') {
        return None;
    }
    let op = match s[..i].to_ascii_lowercase().as_str() {
        "file" => Op::Field(Field::File),
        "path" => Op::Field(Field::Path),
        "tag" => Op::Field(Field::Tag),
        "content" => Op::Field(Field::Content),
        "line" => Op::Line,
        "section" => Op::Section,
        "block" => Op::Block,
        "task" => Op::Task(TaskKind::Any),
        "task-todo" => Op::Task(TaskKind::Todo),
        "task-done" => Op::Task(TaskKind::Done),
        "match-case" => Op::Case(true),
        "ignore-case" => Op::Case(false),
        _ => return None,
    };
    Some((op, i + 1))
}

fn has_meta(source: &str) -> bool {
    source.chars().any(|c| {
        matches!(c, '\\' | '^' | '$' | '.' | '|' | '?' | '*' | '+' | '(' | ')' | '[' | ']' | '{' | '}')
    })
}

fn all(mut parts: Vec<Query>) -> Option<Query> {
    if parts.len() > 1 {
        Some(Query::And { parts })
    } else {
        parts.pop()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(input: &str, match_case: bool) -> serde_json::Value {
        parse_query(input, match_case)
            .map(|q| serde_json::to_value(&q).unwrap())
            .unwrap_or(serde_json::Value::Null)
    }

    #[test]
    fn path_slash_stays_a_word_and_a_clean_pattern_is_a_regex() {
        assert_eq!(
            tree("path:/Projects/", false),
            serde_json::json!({"op": "term", "text": "projects", "field": "path"})
        );
        assert_eq!(
            tree("path:/", false),
            serde_json::json!({"op": "term", "text": "", "field": "path"})
        );
        assert_eq!(
            tree("https://example.com", false),
            serde_json::json!({"op": "term", "text": "https://example.com", "field": "any"})
        );
        assert_eq!(
            tree("/Projects/", false),
            serde_json::json!({"op": "regex", "source": "Projects", "flags": "i", "field": "any"})
        );
        assert_eq!(
            tree("path:/^a/", false),
            serde_json::json!({"op": "regex", "source": "^a", "flags": "i", "field": "path"})
        );
        assert_eq!(
            tree("file:/Projects/", false),
            serde_json::json!({"op": "regex", "source": "Projects", "flags": "i", "field": "file"})
        );
        assert_eq!(
            tree("/foo", false),
            serde_json::json!({"op": "term", "text": "/foo", "field": "any"})
        );
        assert_eq!(
            tree(".*", false),
            serde_json::json!({"op": "term", "text": ".*", "field": "any"})
        );
        assert_eq!(
            tree("(usd)", false),
            serde_json::json!({"op": "term", "text": "usd", "field": "any"})
        );
        assert_eq!(tree("file:(-tag:#)", false), serde_json::Value::Null);
        assert_eq!(tree("path:(-path:/)", false), serde_json::Value::Null);
    }

    #[test]
    fn operators_case_and_flags() {
        let section = tree("section:(a b)", false);
        assert_eq!(section["op"], "section");
        assert_eq!(section["part"]["op"], "and");
        assert_eq!(section["part"]["parts"][0]["text"], "a");

        let quoted = tree("block:(\"star wars\" -done)", false);
        assert_eq!(quoted["op"], "block");
        assert_eq!(quoted["part"]["parts"][0]["text"], "star wars");
        assert_eq!(quoted["part"]["parts"][1]["op"], "not");

        assert_eq!(tree("task:", false), serde_json::json!({"op": "task", "kind": "any", "part": null}));
        assert_eq!(tree("task-todo:", false)["kind"], "todo");
        assert_eq!(tree("task-done:(shipped)", false)["part"]["text"], "shipped");
        assert_eq!(tree("section:", false), serde_json::Value::Null);
        assert_eq!(tree("line:", false), serde_json::Value::Null);
        assert_eq!(tree("task:(task:(a))", false)["part"]["op"], "task");

        assert_eq!(
            tree("match-case:Foo", false),
            serde_json::json!({"op": "term", "text": "Foo", "field": "any", "sensitive": true})
        );
        assert_eq!(
            tree("Foo", true),
            serde_json::json!({"op": "term", "text": "Foo", "field": "any"})
        );
        assert_eq!(
            tree("ignore-case:Foo", true),
            serde_json::json!({"op": "term", "text": "foo", "field": "any", "sensitive": false})
        );
        assert_eq!(tree("match-case:/Foo/", false)["flags"], "");
        assert_eq!(tree("/Foo/i", false)["flags"], "i");
        assert_eq!(tree("/a\\/b/", false)["source"], "a/b");
        assert_eq!(
            tree("tag:#Idea", false),
            serde_json::json!({"op": "term", "text": "idea", "field": "tag"})
        );
        let group = tree("match-case:(Foo Bar)", false);
        assert_eq!(group["parts"][0]["sensitive"], true);
        assert_eq!(group["parts"][1]["text"], "Bar");
    }

    #[test]
    fn a_long_case_chain_keeps_the_innermost_flag() {
        let chain = "match-case:".repeat(10_000);
        assert_eq!(
            tree(&format!("{chain}Foo"), false),
            serde_json::json!({"op": "term", "text": "Foo", "field": "any", "sensitive": true})
        );
        // The innermost prefix wins. A long match-case: run equals one match-case:.
        assert_eq!(
            tree(&format!("ignore-case:{chain}Bar"), true),
            serde_json::json!({"op": "term", "text": "Bar", "field": "any"})
        );
        assert_eq!(
            tree(&format!("{chain}ignore-case:Bar"), true),
            serde_json::json!({"op": "term", "text": "bar", "field": "any", "sensitive": false})
        );
        assert_eq!(
            tree("match-case:ignore-case:Foo", false),
            serde_json::json!({"op": "term", "text": "foo", "field": "any"})
        );
        assert_eq!(
            tree("ignore-case:match-case:Foo", false),
            serde_json::json!({"op": "term", "text": "Foo", "field": "any", "sensitive": true})
        );
    }
}
