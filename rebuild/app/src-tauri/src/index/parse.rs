//! Reading a note for the index: its lines (for search), its links (`[[wikilinks]]`,
//! `![[embeds]]` and `[text](path)` markdown links, outside fenced and inline code) and its
//! frontmatter aliases.

#[derive(Clone)]
pub(super) struct Line {
    pub(super) text: String,
    pub(super) lower: String,
}

#[derive(Clone)]
pub(super) struct RawLink {
    pub(super) line: u32,
    pub(super) text: String,
    pub(super) target: String,
    /// A `[text](path)` link rather than a `[[wikilink]]`.
    pub(super) markdown: bool,
}

/// What the index keeps of a note (nothing, for other files and notes too large to index).
#[derive(Clone, Default)]
pub(super) struct Note {
    pub(super) links: Vec<RawLink>,
    /// Frontmatter aliases, lower case.
    pub(super) aliases: Vec<String>,
    /// Its tags, as `tags::note_tags` reads them.
    pub(super) tags: Vec<String>,
    pub(super) props: Option<super::props::NoteProperties>,
    pub(super) lines: Vec<Line>,
}

/// Frontmatter longer than this many lines is left alone, as the front end does.
const MAX_FRONTMATTER_LINES: usize = 2000;

impl Note {
    /// The note's frontmatter block, its `---` lines included, if the note starts with one.
    pub(super) fn frontmatter(&self) -> Option<String> {
        let texts = self.lines.iter().map(|l| l.text.as_str());
        let close = frontmatter_close(texts.clone(), MAX_FRONTMATTER_LINES)?;
        Some(texts.take(close + 1).collect::<Vec<_>>().join("\n"))
    }
}

/// The index of the `---` that closes a frontmatter starting on the first line, looking at most
/// `limit` lines past it.
fn frontmatter_close<'a>(mut lines: impl Iterator<Item = &'a str>, limit: usize) -> Option<usize> {
    if lines.next()?.trim() != "---" {
        return None;
    }
    Some(1 + lines.take(limit).position(|l| super::props::is_closing_fence(l))?)
}

pub(super) fn parse_note(content: &str) -> Note {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut links = Vec::new();
    let mut lines = Vec::new();
    let no_links = !content.contains("[[") && !content.contains("](");
    let has_fence = !no_links && (content.contains("```") || content.contains("~~~"));
    let fm_close = if has_fence {
        frontmatter_close(content.lines(), MAX_FRONTMATTER_LINES)
    } else {
        None
    };
    let mut fences = FenceReader::default();
    for (idx, line) in content.lines().enumerate() {
        lines.push(Line {
            lower: line.to_lowercase(),
            text: line.to_string(),
        });
        if no_links {
            continue;
        }
        if has_fence && fm_close.is_none_or(|c| idx > c) && fences.step(line) {
            continue;
        }
        let blanked = blank_inline_code(line);
        let wiki = wiki_targets(&blanked).into_iter().map(|t| (t, false));
        let markdown = markdown_targets(&blanked).into_iter().map(|t| (t, true));
        for (target, markdown) in wiki.chain(markdown) {
            links.push(RawLink {
                line: (idx as u32) + 1,
                text: line.to_string(),
                target,
                markdown,
            });
        }
    }
    Note {
        links,
        aliases: parse_aliases(content),
        tags: super::tags::note_tags(content),
        props: super::props::note_properties(content),
        lines,
    }
}

#[derive(Clone, Copy)]
enum Container {
    Quote,
    Item {
        extra: usize,
        marker: u8,
        blank_first: bool,
    },
}

/// Container-aware CommonMark fenced-code reader matching `markdownBlockReader` in
/// `src/links/internal.ts`: skips fences nested inside lists and blockquotes, enforces the
/// CommonMark three-column container boundary on both opening and continuing blockquotes,
/// tracks lazy paragraph continuations, and closes unclosed fences when their container ends.
#[derive(Default)]
struct FenceReader {
    boxes: Vec<Container>,
    fence: Option<(u8, usize, usize)>,
    paragraph: bool,
}

impl FenceReader {
    fn step(&mut self, line: &str) -> bool {
        let matched = self.match_prefix(line);
        if let Some((marker, len, depth)) = self.fence {
            if matched.n == depth {
                if matched.indent - matched.col <= 3 {
                    if let Some((m, n, rest)) = fence_marker(matched.text) {
                        if m == marker && n >= len && rest.bytes().all(|b| b == b' ' || b == b'\t')
                        {
                            self.fence = None;
                            self.paragraph = false;
                        }
                    }
                }
                return true;
            }
            self.fence = None;
            self.paragraph = false;
        }
        if self.paragraph && matched.n < self.boxes.len() && !self.interrupts(&matched) {
            return false;
        }
        let carried = self.paragraph && matched.n == self.boxes.len();
        self.boxes.truncate(matched.n);
        if !matched.text.is_empty() {
            for b in &mut self.boxes {
                if let Container::Item { blank_first, .. } = b {
                    *blank_first = false;
                }
            }
        }
        self.open(line, matched.pos, matched.col, carried)
    }

    fn match_prefix<'a>(&self, line: &'a str) -> PrefixMatch<'a> {
        let bytes = line.as_bytes();
        let (mut pos, mut col, mut n) = (0usize, 0usize, 0usize);
        let (mut ws_end, mut ws_col) = scan_space(line, 0, 0);
        for b in &self.boxes {
            match *b {
                Container::Item {
                    extra, blank_first, ..
                } => {
                    let need = col + extra;
                    if ws_end == bytes.len() {
                        if blank_first {
                            break;
                        }
                        n += 1;
                        let (np, nc) = advance_to(line, pos, col, need);
                        pos = np;
                        col = nc.max(need);
                        continue;
                    }
                    if ws_col >= need {
                        n += 1;
                        let (np, nc) = advance_to(line, pos, col, need);
                        pos = np;
                        col = nc.max(need);
                        continue;
                    }
                    break;
                }
                Container::Quote => {
                    if bytes.get(ws_end) != Some(&b'>') || ws_col - col > 3 {
                        break;
                    }
                    let (np, nc) = advance_to(line, ws_end + 1, ws_col + 1, ws_col + 2);
                    pos = np;
                    col = nc;
                    (ws_end, ws_col) = scan_space(line, pos, col);
                    n += 1;
                }
            }
        }
        let blank = ws_end == bytes.len();
        PrefixMatch {
            n,
            pos,
            col,
            indent: if blank { ws_col.max(col) } else { ws_col },
            text: if blank { "" } else { &line[ws_end..] },
        }
    }

    fn open(&mut self, line: &str, mut pos: usize, mut col: usize, mut carried: bool) -> bool {
        let mut fail_ch = 0u8;
        let mut fail_at = 0usize;
        loop {
            let edge = col;
            let (ws_end, ws_col) = scan_space(line, pos, col);
            if ws_end == line.len() {
                self.paragraph = false;
                return false;
            }
            if ws_col - edge > 3 {
                self.paragraph = carried;
                return false;
            }
            let rest = &line[ws_end..];
            if let Some((marker, len, info)) = fence_marker(rest) {
                if !(marker == b'`' && info.contains('`')) {
                    self.fence = Some((marker, len, self.boxes.len()));
                    self.paragraph = false;
                    return true;
                }
            }
            if is_atx(rest) {
                self.paragraph = false;
                return false;
            }
            if rest.starts_with('>') {
                self.boxes.push(Container::Quote);
                let (np, nc) = advance_to(line, ws_end + 1, ws_col + 1, ws_col + 2);
                pos = np;
                col = nc;
                carried = false;
                continue;
            }
            if carried && is_setext(rest) {
                self.paragraph = false;
                return false;
            }
            if let Some(&ch) = rest.as_bytes().first() {
                if matches!(ch, b'-' | b'*' | b'_') {
                    if !(ch == fail_ch && ws_end < fail_at) {
                        match thematic_end(line, ws_end) {
                            Ok(()) => {
                                self.paragraph = false;
                                return false;
                            }
                            Err(at) => {
                                fail_ch = ch;
                                fail_at = at;
                            }
                        }
                    }
                }
            }
            let Some(m) = list_marker(rest) else {
                self.paragraph = carried || !is_link_ref(rest);
                return false;
            };
            if carried && !can_interrupt_list(&m, None) {
                self.paragraph = true;
                return false;
            }
            let after_col = ws_col + m.len;
            let (after_end, after_indent) = scan_space(line, ws_end + m.len, after_col);
            let basic = after_col + 1;
            let blank = after_end == line.len();
            let content = if blank || after_indent >= after_col + 5 {
                basic
            } else {
                after_indent
            };
            self.boxes.push(Container::Item {
                extra: content - edge,
                marker: m.marker,
                blank_first: blank,
            });
            if blank {
                self.paragraph = false;
                return false;
            }
            let (np, nc) = advance_to(line, ws_end + m.len, after_col, content);
            pos = np;
            col = nc.max(content);
            carried = false;
        }
    }

    fn interrupts(&self, matched: &PrefixMatch<'_>) -> bool {
        if matched.text.is_empty() {
            return true;
        }
        if matched.indent - matched.col >= 4 {
            return false;
        }
        let text = matched.text;
        if is_atx(text) || is_fence(text) || text.starts_with('>') {
            return true;
        }
        let sibling_marker = match self.boxes.get(matched.n) {
            Some(Container::Item { marker, .. }) => Some(*marker),
            _ => None,
        };
        list_marker(text).is_some_and(|m| can_interrupt_list(&m, sibling_marker))
            || is_thematic(text)
    }
}

struct PrefixMatch<'a> {
    n: usize,
    pos: usize,
    col: usize,
    indent: usize,
    text: &'a str,
}

fn scan_space(line: &str, mut pos: usize, mut col: usize) -> (usize, usize) {
    let bytes = line.as_bytes();
    while pos < bytes.len() {
        match bytes[pos] {
            b' ' => col += 1,
            b'\t' => col += 4 - (col % 4),
            _ => break,
        }
        pos += 1;
    }
    (pos, col)
}

fn advance_to(line: &str, mut pos: usize, mut col: usize, goal: usize) -> (usize, usize) {
    let bytes = line.as_bytes();
    while pos < bytes.len() && col < goal {
        let w = match bytes[pos] {
            b' ' => 1,
            b'\t' => 4 - (col % 4),
            _ => break,
        };
        if col + w > goal {
            return (pos, goal);
        }
        col += w;
        pos += 1;
    }
    (pos, col)
}

fn fence_marker(text: &str) -> Option<(u8, usize, &str)> {
    let bytes = text.as_bytes();
    let marker = *bytes.first()?;
    if marker != b'`' && marker != b'~' {
        return None;
    }
    let n = bytes.iter().take_while(|&&b| b == marker).count();
    (n >= 3).then(|| (marker, n, &text[n..]))
}

fn is_fence(text: &str) -> bool {
    fence_marker(text).is_some_and(|(m, _, info)| !(m == b'`' && info.contains('`')))
}

fn is_atx(text: &str) -> bool {
    let bytes = text.as_bytes();
    let n = bytes.iter().take_while(|&&b| b == b'#').count();
    (1..=6).contains(&n) && matches!(bytes.get(n), None | Some(b' ' | b'\t'))
}

fn is_setext(text: &str) -> bool {
    let bytes = text.as_bytes();
    let Some(&ch) = bytes.first() else {
        return false;
    };
    if ch != b'-' && ch != b'=' {
        return false;
    }
    let n = bytes.iter().take_while(|&&b| b == ch).count();
    bytes[n..].iter().all(|&b| b == b' ' || b == b'\t')
}

fn thematic_end(line: &str, start: usize) -> Result<(), usize> {
    let bytes = line.as_bytes();
    let Some(&ch) = bytes.get(start) else {
        return Err(start);
    };
    if !matches!(ch, b'-' | b'*' | b'_') {
        return Err(start);
    }
    let mut count = 0;
    for (i, &b) in bytes.iter().enumerate().skip(start) {
        if b == ch {
            count += 1;
        } else if b != b' ' && b != b'\t' {
            return Err(i);
        }
    }
    if count >= 3 {
        Ok(())
    } else {
        Err(bytes.len())
    }
}

fn is_thematic(text: &str) -> bool {
    thematic_end(text, 0).is_ok()
}

/// Single-line CommonMark link reference definition (ends before indented code or lazy
/// continuations instead of starting a paragraph), matching `LINK_REF` in `src/links/internal.ts`.
fn is_link_ref(text: &str) -> bool {
    let Some(rest) = text.strip_prefix('[') else {
        return false;
    };
    let mut chars = rest.char_indices();
    let mut label_len = 0usize;
    let mut after_label = None;
    while let Some((i, c)) = chars.next() {
        match c {
            '\\' => {
                if chars.next().is_none() {
                    return false;
                }
                label_len += 1;
            }
            '[' => return false,
            ']' => {
                after_label = Some(&rest[i + 1..]);
                break;
            }
            _ => label_len += 1,
        }
    }
    if label_len == 0 {
        return false;
    }
    let Some(rest) = after_label.and_then(|s| s.strip_prefix(':')) else {
        return false;
    };
    let rest = rest.trim_start_matches([' ', '\t']);
    if rest.is_empty() {
        return false;
    }
    let rest = if let Some(inner) = rest.strip_prefix('<') {
        let mut end = None;
        for (i, c) in inner.char_indices() {
            match c {
                '>' => {
                    end = Some(i);
                    break;
                }
                '<' | '\n' => return false,
                _ => {}
            }
        }
        let Some(end) = end else {
            return false;
        };
        &inner[end + 1..]
    } else {
        let mut end = rest.len();
        for (i, c) in rest.char_indices() {
            if c.is_whitespace() {
                end = i;
                break;
            }
            if c == '<' || c == '>' {
                return false;
            }
        }
        if end == 0 {
            return false;
        }
        &rest[end..]
    };
    let after_ws = rest.trim_start_matches([' ', '\t']);
    if after_ws.is_empty() {
        return true;
    }
    if after_ws.len() == rest.len() {
        return false;
    }
    let mut chars = after_ws.chars();
    let close = match chars.next() {
        Some('"') => '"',
        Some('\'') => '\'',
        Some('(') => ')',
        _ => return false,
    };
    let inner = &after_ws[1..];
    let mut end = None;
    for (i, c) in inner.char_indices() {
        if c == close {
            end = Some(i);
            break;
        }
        if c == '\n' || (close == ')' && c == '(') {
            return false;
        }
    }
    let Some(end) = end else {
        return false;
    };
    inner[end + 1..].bytes().all(|b| b == b' ' || b == b'\t')
}

struct ListMarker {
    len: usize,
    marker: u8,
    start_one: bool,
    empty: bool,
}

fn list_marker(text: &str) -> Option<ListMarker> {
    let bytes = text.as_bytes();
    let &first = bytes.first()?;
    if matches!(first, b'-' | b'+' | b'*') {
        if !matches!(bytes.get(1), None | Some(b' ' | b'\t')) {
            return None;
        }
        let empty = bytes
            .get(2..)
            .is_none_or(|rest| rest.iter().all(|&b| b == b' ' || b == b'\t'));
        return Some(ListMarker {
            len: 1,
            marker: first,
            start_one: false,
            empty,
        });
    }
    let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    if !(1..=9).contains(&digits) {
        return None;
    }
    let &delim = bytes.get(digits)?;
    if delim != b'.' && delim != b')' {
        return None;
    }
    let after = digits + 1;
    if !matches!(bytes.get(after), None | Some(b' ' | b'\t')) {
        return None;
    }
    let nz = bytes[..digits].iter().take_while(|&&b| b == b'0').count();
    let start_one = digits - nz == 1 && bytes[nz] == b'1';
    let empty = bytes[after..].iter().all(|&b| b == b' ' || b == b'\t');
    Some(ListMarker {
        len: after,
        marker: delim,
        start_one,
        empty,
    })
}

fn can_interrupt_list(m: &ListMarker, sibling_marker: Option<u8>) -> bool {
    if sibling_marker == Some(m.marker) {
        return true;
    }
    if m.empty {
        return false;
    }
    matches!(m.marker, b'-' | b'+' | b'*') || m.start_one
}

fn blank_inline_code(line: &str) -> std::borrow::Cow<'_, str> {
    if !line.contains('`') { return line.into(); }
    let chars: Vec<char> = line.chars().collect();
    let mut out = chars.clone();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != '`' {
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && chars[i] == '`' {
            i += 1;
        }
        let n = i - start;
        let mut j = i;
        let mut end = None;
        while j < chars.len() {
            if chars[j] != '`' {
                j += 1;
                continue;
            }
            let run = j;
            while j < chars.len() && chars[j] == '`' {
                j += 1;
            }
            if j - run == n {
                end = Some(j);
                break;
            }
        }
        if let Some(end) = end {
            for slot in &mut out[start..end] {
                *slot = ' ';
            }
            i = end;
        }
    }
    out.into_iter().collect::<String>().into()
}

pub(super) fn wiki_targets(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = line;
    while let Some(open) = rest.find("[[") {
        let after = &rest[open + 2..];
        let Some(close) = after.find("]]") else {
            break;
        };
        let inner = &after[..close];
        if !inner.contains(']') {
            out.extend(clean_target(inner));
        }
        rest = &after[close + 2..];
    }
    out
}

/// The targets of `[text](path)` and `![alt](path)` links on a line: files in the vault, so
/// not URLs (anything with a scheme, like `https:` or `mailto:`) and not `#heading` anchors in
/// the same note. A target is percent-decoded (`My%20Note.md`), without its `#fragment` or
/// title, and may be written in `<angle brackets>`.
pub(super) fn markdown_targets(line: &str) -> Vec<String> {
    let bytes = line.as_bytes();
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(off) = line[from..].find("](") {
        let close = from + off;
        from = close + 2;
        // The `[` that opens this link text (brackets inside it must balance); `[[...]]` is a wikilink.
        let mut depth = 0i32;
        let mut open = None;
        for j in (0..close).rev() {
            match bytes[j] {
                b']' => depth += 1,
                b'[' if depth == 0 => {
                    open = Some(j);
                    break;
                }
                b'[' => depth -= 1,
                _ => {}
            }
        }
        let Some(open) = open else { continue };
        if (open > 0 && bytes[open - 1] == b'[') || bytes.get(open + 1) == Some(&b'[') {
            continue;
        }
        let rest = &line[from..];
        let raw = if let Some(inner) = rest.strip_prefix('<') {
            match inner.find('>') {
                Some(end) => &inner[..end],
                None => continue,
            }
        } else {
            // Up to the `)` that closes the link (parentheses inside may nest), then the
            // destination ends at the first space (a title may follow).
            let mut depth = 0i32;
            let mut end = None;
            let mut escaped = false;
            for (k, c) in rest.char_indices() {
                if escaped {
                    escaped = false;
                    continue;
                }
                match c {
                    '\\' => escaped = true,
                    '(' => depth += 1,
                    ')' if depth == 0 => {
                        end = Some(k);
                        break;
                    }
                    ')' => depth -= 1,
                    _ => {}
                }
            }
            let Some(end) = end else { continue };
            rest[..end].trim().split_whitespace().next().unwrap_or("")
        };
        let raw = raw.split('#').next().unwrap_or("").trim();
        if raw.is_empty() || has_scheme(raw) {
            continue;
        }
        let mut chars = raw.strip_prefix("./").unwrap_or(raw).chars().peekable();
        let mut target = String::new();
        while let Some(c) = chars.next() {
            if c == '\\' && matches!(chars.peek(), Some('\\' | '(' | ')')) {
                target.push(chars.next().unwrap());
            } else {
                target.push(c);
            }
        }
        let target = percent_decode(&target);
        if !target.trim().is_empty() {
            out.push(target);
        }
    }
    out
}

/// Whether a link destination starts with a URL scheme (`https:`, `mailto:`, `file:`).
fn has_scheme(s: &str) -> bool {
    match s.find(':') {
        Some(i) if i > 0 => {
            let scheme = &s[..i];
            scheme
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        }
        _ => false,
    }
}

/// `%XX` escapes decoded as UTF-8 (invalid sequences are replaced, a stray `%` is kept).
pub(super) fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(b) = hex {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(super) fn clean_target(inner: &str) -> Option<String> {
    let inner = inner.trim();
    if inner.is_empty() {
        return None;
    }
    // `\|` is how a table cell writes a literal pipe inside `[[Note|alias]]`.
    let normalized = inner.replace("\\|", "|");
    let target = normalized.split('|').next().unwrap_or_default();
    let name = target.split('#').next().unwrap_or_default().trim();
    (!name.is_empty()).then(|| name.to_string())
}

fn parse_aliases(content: &str) -> Vec<String> {
    let Some(close) = frontmatter_close(content.lines(), usize::MAX) else {
        return Vec::new();
    };
    let lines: Vec<&str> = content.lines().take(close).skip(1).collect();
    let mut aliases = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        // Only column-one keys count. Indented text may belong to a YAML literal.
        let line = lines[i];
        let rest = key_rest(line, "aliases").or_else(|| key_rest(line, "alias"));
        let Some(rest) = rest else {
            i += 1;
            continue;
        };
        let rest = rest.trim();
        if rest.is_empty() {
            i += 1;
            while i < lines.len() {
                let raw = lines[i];
                if !(raw.starts_with(' ') || raw.starts_with('\t')) {
                    break;
                }
                let item = raw.trim();
                let Some(item) = item.strip_prefix('-') else {
                    break;
                };
                if let Some(value) = yaml_scalar(item) {
                    aliases.push(value.to_lowercase());
                }
                i += 1;
            }
            continue;
        }
        if let Some(inner) = rest.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            for value in split_csv(inner) {
                aliases.push(value.to_lowercase());
            }
        } else if let Some(value) = yaml_scalar(rest) {
            aliases.push(value.to_lowercase());
        }
        i += 1;
    }
    aliases
}

fn key_rest<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    line.strip_prefix(key)?.strip_prefix(':')
}

fn split_csv(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for c in s.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => cur.push(c),
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == ',' => {
                if let Some(value) = yaml_scalar(&cur) {
                    out.push(value);
                }
                cur.clear();
            }
            None => cur.push(c),
        }
    }
    if let Some(value) = yaml_scalar(&cur) {
        out.push(value);
    }
    out
}

fn yaml_scalar(s: &str) -> Option<String> {
    let s = s.trim();
    if s.is_empty() || s == "~" || s.eq_ignore_ascii_case("null") {
        return None;
    }
    let s = if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        &s[1..s.len() - 1]
    } else {
        s
    };
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_string())
}
