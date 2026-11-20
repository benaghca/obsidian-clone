//! Section, block and task ranges. A line-by-line port of `src/shell/searchRegions.ts`.
//! Frontmatter and fences follow `parse.rs`: a closing `---` within 2,000 lines, and a
//! backtick or tilde fence of length at least 3 indented by at most three spaces.

use super::query::TaskKind;

/// Half-open ranges of line indexes.
pub(super) fn sections(lines: &[&str]) -> Vec<(usize, usize)> {
    let start = frontmatter_end(lines);
    let heads = headings(lines, start);
    let mut out = Vec::new();
    let first = heads.first().map(|h| h.0).unwrap_or(lines.len());
    if has_text(lines, start, first) {
        out.push((start, first));
    }
    for (h, &(index, level)) in heads.iter().enumerate() {
        let mut end = lines.len();
        for &(later, later_level) in heads.iter().skip(h + 1) {
            if later_level <= level {
                end = later;
                break;
            }
        }
        if end > index {
            out.push((index, end));
        }
    }
    out
}

pub(super) fn blocks(lines: &[&str]) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut i = 0;
    let fm = frontmatter_end(lines);
    if fm > 0 {
        out.push((0, fm));
        i = fm;
    }
    let mut fence: Option<(u8, usize, usize)> = None;
    while i < lines.len() {
        let text = lines[i];
        if let Some((marker, len, start)) = fence {
            i += 1;
            if fence_close(text, marker, len) {
                out.push((start, i));
                fence = None;
            }
            continue;
        }
        if let Some((marker, len)) = fence_open(text) {
            fence = Some((marker, len, i));
            i += 1;
            continue;
        }
        if is_blank(text) {
            i += 1;
            continue;
        }
        if atx_level(text).is_some() {
            out.push((i, i + 1));
            i += 1;
            continue;
        }
        if is_table(text) {
            let start = i;
            i += 1;
            while i < lines.len() && is_table(lines[i]) && fence_open(lines[i]).is_none() {
                i += 1;
            }
            out.push((start, i));
            continue;
        }
        if let Some((indent, _)) = list_info(text) {
            let start = i;
            i += 1;
            while i < lines.len() {
                let next = lines[i];
                if is_blank(next)
                    || list_info(next).is_some()
                    || fence_open(next).is_some()
                    || atx_level(next).is_some()
                    || is_table(next)
                    || leading_indent(next) <= indent
                {
                    break;
                }
                i += 1;
            }
            out.push((start, i));
            continue;
        }
        let start = i;
        i += 1;
        while i < lines.len() {
            let next = lines[i];
            if is_blank(next)
                || list_info(next).is_some()
                || fence_open(next).is_some()
                || atx_level(next).is_some()
                || is_table(next)
            {
                break;
            }
            if setext_level(next).is_some() && paragraph_candidate(lines[i - 1]) {
                i += 1;
                break;
            }
            i += 1;
        }
        out.push((start, i));
    }
    if let Some((_, _, start)) = fence {
        out.push((start, lines.len()));
    }
    out
}

pub(super) fn tasks(lines: &[&str], kind: TaskKind) -> Vec<(usize, usize)> {
    blocks(lines)
        .into_iter()
        .filter(|&(start, _)| match task_mark(lines[start]) {
            Some(mark) => kind == TaskKind::Any || mark == kind,
            None => false,
        })
        .collect()
}

fn frontmatter_end(lines: &[&str]) -> usize {
    if lines.first().is_none_or(|line| line.trim() != "---") {
        return 0;
    }
    let last = lines.len().saturating_sub(1).min(2000);
    for i in 1..=last {
        if lines[i].trim() == "---" {
            return i + 1;
        }
    }
    0
}

fn indent_spaces(line: &str) -> usize {
    line.bytes().take_while(|b| *b == b' ').count()
}

fn is_blank(line: &str) -> bool {
    line.bytes().all(|b| b == b' ' || b == b'\t' || b == b'\r')
}

fn fence_open(line: &str) -> Option<(u8, usize)> {
    let indent = indent_spaces(line);
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let marker = *rest.as_bytes().first()?;
    if marker != b'`' && marker != b'~' {
        return None;
    }
    let n = rest.bytes().take_while(|b| *b == marker).count();
    if n < 3 {
        return None;
    }
    if marker == b'`' && rest[n..].contains('`') {
        return None;
    }
    Some((marker, n))
}

fn fence_close(line: &str, marker: u8, len: usize) -> bool {
    let indent = indent_spaces(line);
    if indent > 3 {
        return false;
    }
    let rest = line[indent..].trim_end().as_bytes();
    rest.len() >= len && rest.iter().all(|b| *b == marker)
}

fn atx_level(line: &str) -> Option<usize> {
    let indent = indent_spaces(line);
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    if !rest.starts_with('#') {
        return None;
    }
    let n = rest.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&n) {
        return None;
    }
    match rest.as_bytes().get(n) {
        None | Some(b' ' | b'\t') => Some(n),
        Some(_) => None,
    }
}

fn setext_level(line: &str) -> Option<usize> {
    if indent_spaces(line) >= 4 {
        return None;
    }
    let text = line.trim();
    if text.len() >= 3 && text.bytes().all(|b| b == b'=') {
        Some(1)
    } else if text.len() >= 3 && text.bytes().all(|b| b == b'-') {
        Some(2)
    } else {
        None
    }
}

fn is_table(line: &str) -> bool {
    line.contains('|')
}

/// Spaces and tabs before a list marker, and the checkbox when the first line has one.
fn list_info(line: &str) -> Option<(usize, Option<TaskKind>)> {
    let bytes = line.as_bytes();
    let mut i = 0;
    let mut indent = 0;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t' || bytes[i] == b'>') {
        if bytes[i] != b'>' {
            indent += 1;
        }
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    let start = i;
    if bytes[i].is_ascii_digit() {
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == start || i >= bytes.len() || (bytes[i] != b'.' && bytes[i] != b')') {
            return None;
        }
        i += 1;
    } else if bytes[i] == b'-' || bytes[i] == b'*' || bytes[i] == b'+' {
        i += 1;
    } else {
        return None;
    }
    if i >= bytes.len() || (bytes[i] != b' ' && bytes[i] != b'\t') {
        return None;
    }
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    let task = if bytes.get(i) == Some(&b'[') {
        let mark = *bytes.get(i + 1)?;
        if bytes.get(i + 2) != Some(&b']') || mark == b'\n' || mark == b']' {
            None
        } else if mark == b'x' || mark == b'X' {
            Some(TaskKind::Done)
        } else {
            Some(TaskKind::Todo)
        }
    } else {
        None
    };
    Some((indent, task))
}

fn task_mark(line: &str) -> Option<TaskKind> {
    list_info(line)?.1
}

fn leading_indent(line: &str) -> usize {
    line.bytes().take_while(|b| *b == b' ' || *b == b'\t').count()
}

fn paragraph_candidate(line: &str) -> bool {
    !is_blank(line)
        && indent_spaces(line) < 4
        && atx_level(line).is_none()
        && list_info(line).is_none()
        && fence_open(line).is_none()
        && !is_table(line)
}

fn has_text(lines: &[&str], from: usize, to: usize) -> bool {
    lines[from..to].iter().any(|line| !is_blank(line))
}

fn headings(lines: &[&str], start: usize) -> Vec<(usize, usize)> {
    let mut heads = Vec::new();
    let mut fence: Option<(u8, usize)> = None;
    for (i, text) in lines.iter().enumerate().skip(start) {
        if let Some((marker, len)) = fence {
            if fence_close(text, marker, len) {
                fence = None;
            }
            continue;
        }
        if let Some(open) = fence_open(text) {
            fence = Some(open);
            continue;
        }
        if let Some(level) = atx_level(text) {
            heads.push((i, level));
            continue;
        }
        if i > start {
            if let Some(level) = setext_level(text) {
                if paragraph_candidate(lines[i - 1]) && atx_level(lines[i - 1]).is_none() {
                    heads.push((i - 1, level));
                }
            }
        }
    }
    heads
}
