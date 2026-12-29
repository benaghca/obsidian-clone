use super::parse::{markdown_targets, percent_decode, wiki_targets};
use super::*;
use crate::fsutil::tmp_dir;
use serde_json::json;
use std::fs;
use std::time::Instant;

fn sample() -> Index {
    Index::from_notes(&[
        ("Hello.md", "See [[World]] and [[missing]]\n"),
        ("world.md", "back\n"),
        ("sub/Deep.md", "[[Hello#Heading|alias]] and ![[world]]\n"),
        ("a/Note.md", "local\n"),
        ("b/Note.md", "other\n"),
        ("a/Source.md", "[[Note]]\n"),
        ("b/Source.md", "[[Note]]\n"),
        ("Root.md", "[[Note]]\n"),
        ("pic.png", ""),
        (
            "Nick.md",
            "---\naliases:\n  - Nickname\n  - \"Second Name\"\nalias: Also\n---\nbody [[Hello]]\n",
        ),
        (
            "Code.md",
            "before [[World]]\n```\n[[notcode]]\n```\n`[[nope]]` [[World]]\n",
        ),
    ])
}

#[test]
fn ignores_alias_keys_in_yaml_literals_and_resolves_lists_below_them() {
    let idx = Index::from_notes(&[
        (
            "A.md",
            "---\ndescription: |\n  Example\n  ---\n  aliases: [Project]\naliases:\n  - Local\n---\n",
        ),
        ("Z.md", "---\naliases: [Project]\n---\n"),
        ("Source.md", "[[Project]] and [[Local]]\n"),
    ]);

    assert_eq!(idx.resolve("Source.md", "Project").as_deref(), Some("Z.md"));
    assert_eq!(idx.resolve("Source.md", "Local").as_deref(), Some("A.md"));
}

#[test]
fn resolves_names_paths_aliases_and_skips_code() {
    let idx = sample();
    // (linking note, link target, the note it resolves to)
    for (from, target, want) in [
        ("Hello.md", "world", Some("world.md")),
        ("Hello.md", "WORLD", Some("world.md")),
        ("sub/Deep.md", "Hello#Heading", Some("Hello.md")),
        ("a/Source.md", "Note", Some("a/Note.md")),
        ("b/Source.md", "Note", Some("b/Note.md")),
        ("Root.md", "Note", Some("a/Note.md")),
        ("Root.md", "b/Note", Some("b/Note.md")),
        ("Root.md", "b/Note.md", Some("b/Note.md")),
        ("sub/Deep.md", "../world", Some("world.md")),
        ("Root.md", "pic.png", Some("pic.png")),
        ("Root.md", "Nickname", Some("Nick.md")),
        ("Root.md", "second name", Some("Nick.md")),
        // A real note name wins over an alias.
        ("Root.md", "Hello", Some("Hello.md")),
        ("Root.md", "missing", None),
        ("Root.md", "#Heading", None),
    ] {
        assert_eq!(idx.resolve(from, target).as_deref(), want, "{target} from {from}");
    }

    let links = idx.link_index();
    let value = serde_json::to_value(&links).unwrap();
    assert_eq!(value["outgoing"]["Hello.md"], json!(["world.md"]));
    assert_eq!(
        value["outgoing"]["sub/Deep.md"],
        json!(["Hello.md", "world.md"])
    );
    assert_eq!(value["outgoing"]["Code.md"], json!(["world.md"]));
    assert!(value.get("backlinks").is_none());
    let backlinks = serde_json::to_value(idx.backlinks(&["world.md".into()])).unwrap();
    let backs = backlinks["world.md"].as_array().unwrap();
    assert!(backs.iter().any(|b| b["from"] == "Hello.md"
        && b["line"] == 1
        && b["text"] == "See [[World]] and [[missing]]"));
    assert!(backs
        .iter()
        .all(|b| b["from"] != "nope" && !b["text"].as_str().unwrap().contains("notcode")));
    // Two mentions in Code.md, both to world, one line each that survived the fence.
    let from_code: Vec<_> = backs.iter().filter(|b| b["from"] == "Code.md").collect();
    assert_eq!(from_code.len(), 2);
}

#[test]
fn skips_fenced_code_inside_lists_and_quotes_for_backlinks() {
    let idx = Index::from_notes(&[
        ("Target.md", "target\n"),
        (
            "ListQuote.md",
            concat!(
                "- item\n",
                "    ```\n",
                "    [[Target]] [md](Target.md)\n",
                "    ```\n",
                "> ```\n",
                "> [[Target]]\n",
                "> ```\n",
                "- item\n",
                "lazy\n",
                "    ```\n",
                "    [[Target]]\n",
                "    ```\n",
                "- ```\n",
                "  [[Target]]\n",
                "- [[Target]]\n",
            ),
        ),
    ]);
    let backs = &idx.backlinks(&["Target.md".into()])["Target.md"];
    assert_eq!(backs.len(), 1);
    assert_eq!(backs[0].from, "ListQuote.md");
    assert_eq!(backs[0].line, 15);
    assert_eq!(backs[0].text, "- [[Target]]");
}

#[test]
fn blockquote_tabs_link_refs_and_deep_bullets_stay_accurate_and_fast() {
    // Include a separate fenced block so `has_fence` is true and `FenceReader` actually processes
    // the 4,000 nested bullets and the deep list continuation line below them.
    let deep = format!(
        "{}[[Target]]\n{}[[Target]]\n```\n[[Target]]\n```\n",
        "- ".repeat(4000),
        "  ".repeat(4000),
    );
    let started = Instant::now();
    let idx = Index::from_notes(&[
        ("Target.md", "target\n"),
        (
            "Tabs.md",
            concat!(
                "> ```\n",
                ">\t  ```\n",
                "> [[Target]]\n",
                ">\t```\n",
                "> [[Target]]\n",
                "- [ref]: /url\n",
                "lazy\n",
                "    ```\n",
                "    [[Target]]\n",
                "    ```\n",
            ),
        ),
        ("Deep.md", &deep),
    ]);
    assert!(
        started.elapsed().as_millis() < 500,
        "deep bullet line scanned too slowly: {:?}",
        started.elapsed()
    );
    let backs = &idx.backlinks(&["Target.md".into()])["Target.md"];
    let found: Vec<(&str, u32)> = backs.iter().map(|b| (b.from.as_str(), b.line)).collect();
    assert_eq!(
        found,
        vec![("Deep.md", 1), ("Deep.md", 2), ("Tabs.md", 5), ("Tabs.md", 9)]
    );
}

#[test]
fn markdown_links_and_unresolved_targets_for_the_graph() {
    let idx = Index::from_notes(&[
        (
            "a.md",
            "[Design](Design.md) and [again](<design.md>) [web](https://example.com/x.md) [mail](mailto:x@y.z)\n",
        ),
        ("b/c.md", "[up](../a.md#Top \"title\") [x](My%20Note.md) [pic](img.png) ![alt](img.png)\n"),
        ("Design.md", "[[Nowhere]] [[nowhere#h|alias]] [gone](Gone.md) [[a]] `[code](a.md)` [[x]](a.md)\n"),
        ("My Note.md", "[[weird]x]] [self](#heading) [](a.md)\n"),
        ("img.png", ""),
    ]);
    let links = idx.link_index();
    assert_eq!(links.markdown["a.md"], ["Design.md"]);
    assert_eq!(links.markdown["b/c.md"], ["a.md", "My Note.md", "img.png"]);
    assert_eq!(links.markdown["My Note.md"], ["a.md"]);
    // Outgoing keeps its wikilink map; backlinks include Markdown mentions too.
    assert!(links.outgoing.get("a.md").is_none());
    assert_eq!(idx.backlinks(&["Design.md".into()])["Design.md"].len(), 2);
    assert_eq!(links.outgoing["Design.md"], ["a.md"]);
    // Inline code and `[[x]](a.md)` are not markdown links.
    assert!(links.markdown.get("Design.md").is_none());
    // Per line: wikilinks first, then markdown links.
    assert_eq!(links.unresolved["Design.md"], ["Nowhere", "x", "Gone"]);
    assert!(links.unresolved.get("a.md").is_none());
}

#[test]
fn markdown_target_parsing() {
    assert_eq!(
        markdown_targets("[a](b.md) [c](<d e.md>) [f](g%C3%A9.md#x)"),
        vec!["b.md", "d e.md", "gé.md"]
    );
    assert_eq!(markdown_targets("[a](./b/c.md 'title')"), vec!["b/c.md"]);
    assert_eq!(
        markdown_targets("[a [nested]](n.md) [p](x_(1).md)"),
        vec!["n.md", "x_(1).md"]
    );
    assert!(markdown_targets(
        "[a](http://x) [b](obsidian://open) [c](#h) [d]( ) ](x) [e](unclosed"
    )
    .is_empty());
    assert_eq!(percent_decode("a%2"), "a%2");
    assert_eq!(percent_decode("100%"), "100%");
}

#[test]
fn escaped_markdown_parentheses_are_syntax_and_index_as_backlinks() {
    assert_eq!(
        markdown_targets(r"[x](Projects/a\(b\).md) [one](a\).md) [two](é\(x(y)\).md#Top)"),
        vec!["Projects/a(b).md", "a).md", "é(x(y)).md"]
    );
    let idx = Index::from_notes(&[
        ("Source.md", "---\ntags: [r22]\n---\n[x](Projects/a\\(b\\).md)\n"),
        ("Projects/a(b).md", "target"),
    ]);
    let links = idx.link_index();
    assert_eq!(links.markdown["Source.md"], ["Projects/a(b).md"]);
    assert_eq!(idx.backlinks(&["Projects/a(b).md".into()])["Projects/a(b).md"][0].from, "Source.md");
    assert_eq!(idx.backlinks(&["Projects/a(b).md".into()])["Projects/a(b).md"][0].line, 4);
    assert!(links.unresolved.get("Source.md").is_none());
}

#[test]
fn wikilink_target_parsing() {
    assert_eq!(
        wiki_targets("[[a#h|x]] ![[b]] [[c\\|d]] [[ ]] [[e[f]] [[C^abc]] [[g]] [[h"),
        vec!["a", "b", "c", "e[f", "C^abc", "g"]
    );
    assert_eq!(wiki_targets("[[[Note]]] [[a\\[b]]"), vec!["[Note", "a\\[b"]);
    assert!(wiki_targets("[[a]b]] [[|x]] [[#h]]").is_empty());
}

#[test]
fn duplicate_links_on_one_line_dedupe_outgoing() {
    let idx = Index::from_notes(&[("a.md", "[[Hello]] and [[hello]]\n"), ("Hello.md", "x\n")]);
    let links = idx.link_index();
    assert_eq!(links.outgoing["a.md"], ["Hello.md"]);
    assert_eq!(idx.backlinks(&["Hello.md".into()])["Hello.md"].len(), 2);
}

#[test]
fn scan_skips_hidden_dirs_and_names_notes() {
    let dir = tmp_dir("scan");
    fs::create_dir_all(dir.path.join(".obsidian")).unwrap();
    fs::create_dir_all(dir.path.join(".git")).unwrap();
    fs::create_dir_all(dir.path.join(".trash")).unwrap();
    fs::create_dir_all(dir.path.join(".cinder")).unwrap();
    fs::create_dir_all(dir.path.join(".grove")).unwrap();
    fs::create_dir_all(dir.path.join("sub")).unwrap();
    fs::write(dir.path.join(".obsidian").join("app.json"), "{}").unwrap();
    fs::write(dir.path.join(".git").join("config"), "").unwrap();
    fs::write(dir.path.join(".trash").join("old.md"), "[[Hello]]").unwrap();
    fs::write(dir.path.join(".cinder").join("README.md"), "[[Hello]] cinder-only\n").unwrap();
    fs::write(dir.path.join(".grove").join("app.json"), "{\"cinder-only\":true}").unwrap();
    fs::write(dir.path.join("Hello.md"), "[[sub/Deep]]\n").unwrap();
    fs::write(dir.path.join("sub").join("Deep.md"), "hi\n").unwrap();
    fs::write(dir.path.join("pic.png"), "x").unwrap();
    fs::write(dir.path.join(format!("skip{}", fsutil::TEMP_MARK)), "nope").unwrap();

    let idx = Index::scan(&dir.path).unwrap();
    let list = idx.list();
    let paths: Vec<_> = list.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(paths, vec!["Hello.md", "pic.png", "sub", "sub/Deep.md"]);
    let hello = list.iter().find(|e| e.path == "Hello.md").unwrap();
    assert_eq!(hello.name, "Hello");
    assert!(!hello.is_dir);
    assert_eq!(
        hello.size,
        fs::metadata(dir.path.join("Hello.md")).unwrap().len()
    );
    assert!(hello.mtime_ms > 0 && hello.ctime_ms > 0);
    let sub = list.iter().find(|e| e.path == "sub").unwrap();
    assert!(sub.is_dir);
    assert_eq!(sub.name, "sub");
    assert_eq!(sub.size, 0);
    assert_eq!(
        idx.resolve("Hello.md", "Deep").as_deref(),
        Some("sub/Deep.md")
    );
    assert!(idx.backlinks(&["Hello.md".into()]).get("Hello.md").is_none());
}

#[test]
fn rename_moves_children_and_resolution_follows() {
    let mut idx = Index::from_notes(&[
        ("dir/a.md", "see [[b]]\n"),
        ("dir/b.md", "target\n"),
        ("other.md", "[[b]]\n"),
    ]);
    assert_eq!(idx.resolve("dir/a.md", "b").as_deref(), Some("dir/b.md"));
    idx.relocate("dir", "dir2");
    assert!(!idx.contains("dir"));
    assert!(!idx.contains("dir/a.md"));
    assert!(idx.contains("dir2"));
    assert!(idx.contains("dir2/a.md"));
    assert!(idx.contains("dir2/b.md"));
    assert_eq!(idx.resolve("dir2/a.md", "b").as_deref(), Some("dir2/b.md"));
    assert_eq!(idx.resolve("other.md", "b").as_deref(), Some("dir2/b.md"));
    idx.relocate("dir2/b.md", "Renamed.md");
    // The file moved, but the link text is still `[[b]]`. The front end rewrites links.
    assert_eq!(
        idx.resolve("dir2/a.md", "Renamed").as_deref(),
        Some("Renamed.md")
    );
    assert!(idx.resolve("dir2/a.md", "b").is_none());
    let links = idx.link_index();
    assert!(links.outgoing.get("dir2/a.md").is_none());
    assert!(idx.backlinks(&["Renamed.md".into()]).get("Renamed.md").is_none());
}

#[test]
fn frontmatter_returns_only_the_block() {
    let idx = Index::from_notes(&[
        ("Props.md", "---\ntitle: Hi\ntags: [a]\n---\nbody\n---\n"),
        ("Dots.md", "---\ntitle: Dots\n...\nbody\n"),
        ("Plain.md", "no frontmatter\n---\n"),
        ("CRLF.md", "---\r\na: 1\r\n---\r\n"),
    ]);
    let all = idx.frontmatter(None);
    assert_eq!(all.len(), 2);
    assert_eq!(all["Props.md"], "---\ntitle: Hi\ntags: [a]\n---");
    assert_eq!(all["CRLF.md"], "---\na: 1\n---");
    let some = idx.frontmatter(Some(&[
        "Props.md".to_string(),
        "Plain.md".to_string(),
        "Nope.md".to_string(),
    ]));
    assert_eq!(some.keys().collect::<Vec<_>>(), ["Props.md"]);
}

#[test]
fn tags_follow_saves_renames_and_deletes() {
    let tmp = tmp_dir("tags");
    let mut idx = Index::from_notes(&[
        (
            "dir/a.md",
            "---\ntags: [front]\n---\n#a and #a\n```\n#code\n```\n",
        ),
        ("dir/plain.md", "no tags here\n"),
        ("other.md", "#other\n"),
        ("pic.png", "#notatag"),
    ]);
    let tags = |idx: &Index| serde_json::to_value(idx.tags(None)).unwrap();
    assert_eq!(
        tags(&idx),
        json!({ "dir/a.md": ["front", "a", "a"], "other.md": ["other"] })
    );

    // A save replaces the note's tags. A note that loses its last tag is left out.
    idx.upsert_note(
        &tmp.path,
        "other.md",
        "now #changed/nested\n",
        Stamp::sized(20),
    );
    idx.upsert_note(&tmp.path, "dir/a.md", "no more tags\n", Stamp::sized(13));
    idx.upsert_note(&tmp.path, "new.md", "#fresh", Stamp::sized(6));
    assert_eq!(
        tags(&idx),
        json!({ "new.md": ["fresh"], "other.md": ["changed/nested"] })
    );

    // A rename carries the tags along, a folder's notes included. Away from `.md`, they go.
    idx.upsert_note(&tmp.path, "dir/b.md", "#b", Stamp::sized(2));
    idx.relocate("dir", "moved");
    idx.relocate("new.md", "new.txt");
    assert_eq!(
        tags(&idx),
        json!({ "moved/b.md": ["b"], "other.md": ["changed/nested"] })
    );

    // Only the paths asked for. Folders and unknown paths are left out.
    let some = idx.tags(Some(&[
        "moved/b.md".into(),
        "moved".into(),
        "nope.md".into(),
    ]));
    assert_eq!(some.keys().collect::<Vec<_>>(), ["moved/b.md"]);

    idx.remove_tree("moved");
    assert_eq!(tags(&idx), json!({ "other.md": ["changed/nested"] }));
}

#[test]
fn search_is_case_insensitive_and_ranks_names_first() {
    let idx = Index::from_notes(&[
        ("Garden.md", "flowers\n"),
        (
            "notes/Log.md",
            "planted a garden today\nsecond line alpha beta\n",
        ),
        ("Skip.md", "alpha\nbeta\n"),
    ]);
    let hits = idx.search("GARD", 10);
    assert_eq!(hits[0].path, "Garden.md");
    assert_eq!(hits[0].line, 0);
    assert_eq!(hits[0].text, "Garden");
    assert!(hits
        .iter()
        .any(|h| h.path == "notes/Log.md" && h.line == 1 && h.text.contains("garden")));
    let both = idx.search("alpha beta", 10);
    assert!(both.iter().any(|h| h.path == "notes/Log.md" && h.line == 2));
    assert!(!both.iter().any(|h| h.path == "Skip.md" && h.line > 0));
    assert!(idx.search("   ", 10).is_empty());
    assert!(idx.search("garden", 0).is_empty());
    let limited = idx.search("garden", 1);
    assert_eq!(limited.len(), 1);
    assert_eq!(limited[0].line, 0);
}

#[test]
fn search_of_a_thousand_notes_stays_well_under_the_budget() {
    let mut idx = Index::default();
    for n in 0..1000 {
        let path = format!("n{n}.md");
        let body = format!("note {n}\nline with token-{n} inside a garden of words\n");
        idx.insert_file(&path, Stamp::sized(body.len()), || body.clone());
    }
    idx.rebuild_maps();
    let started = Instant::now();
    let hits = idx.search("token-42", 20);
    assert!(
        started.elapsed().as_millis() < 1000,
        "search took {:?}",
        started.elapsed()
    );
    assert!(hits.iter().any(|h| h.path == "n42.md" && h.line == 2));
}

#[test]
fn a_new_folder_is_indexed_like_a_scan() {
    let dir = tmp_dir("adopt");
    fs::write(dir.path.join("Top.md"), "top\n").unwrap();
    let mut idx = Index::scan(&dir.path).unwrap();
    fs::create_dir_all(dir.path.join("new/inner")).unwrap();
    fs::create_dir_all(dir.path.join("new/.grove")).unwrap();
    fs::create_dir_all(dir.path.join("new/.cinder")).unwrap();
    fs::write(dir.path.join("new/inner/Deep.md"), "[[Top]]\n").unwrap();
    fs::write(dir.path.join("new/.grove/app.json"), "{}").unwrap();
    fs::write(dir.path.join("new/.cinder/README.md"), "hidden\n").unwrap();
    fs::write(dir.path.join(format!("new/x.md{}", fsutil::TEMP_MARK)), "").unwrap();
    idx.refresh_path(&dir.path, "new");
    let paths: Vec<_> = idx.list().into_iter().map(|e| e.path).collect();
    assert_eq!(
        paths,
        vec!["Top.md", "new", "new/inner", "new/inner/Deep.md"]
    );
    assert_eq!(
        idx.resolve("new/inner/Deep.md", "Top").as_deref(),
        Some("Top.md")
    );
    let rescan: Vec<_> = Index::scan(&dir.path)
        .unwrap()
        .list()
        .into_iter()
        .map(|e| e.path)
        .collect();
    assert_eq!(paths, rescan);
}

#[test]
fn names_ending_in_multibyte_characters_are_not_notes() {
    assert!(!is_note_path("a😀"));
    assert!(!is_note_path("dir/aé€"));
    assert!(is_note_path("Ünïcode 😀.MD"));
    let idx = Index::from_notes(&[("a😀", ""), ("b😀.md", "[[a😀]]\n")]);
    assert_eq!(idx.resolve("b😀.md", "a😀").as_deref(), Some("a😀"));
}

#[test]
fn query_search_tracks_mutations_and_uppercase_notes() {
    let dir = tmp_dir("search-mutations");
    let mut idx = Index::from_notes(&[(
        "old/A.MD",
        "---\nstatus: draft\n---\n#Project/Alpha garden\n",
    )]);
    assert_eq!(
        idx.search_notes("tag:project [status:draft]", false)[0].path,
        "old/A.MD"
    );
    let body = "---\nstatus: done\n---\n#Other river river\n";
    idx.upsert_note(&dir.path, "old/A.MD", body, Stamp::sized(body.len()));
    assert!(idx
        .search_notes("garden OR tag:project OR [status:draft]", false)
        .is_empty());
    assert_eq!(idx.search_notes("river", false)[0].count, 2);
    idx.relocate("old", "new");
    assert!(idx.search_notes("path:old", false).is_empty());
    assert_eq!(
        idx.search_notes("path:new [status:done]", false)[0].path,
        "new/A.MD"
    );
    idx.relocate("new/A.MD", "new/picture.png");
    assert!(idx.search_notes("river", false).is_empty());
    assert_eq!(
        idx.search_match(&["file:png".into(), "river".into()]),
        vec![vec!["new/picture.png"], vec![]]
    );
    idx.remove_tree("new");
    assert_eq!(
        idx.search_match(&["-garden".into()]),
        vec![Vec::<String>::new()]
    );
}

#[test]
fn query_search_orders_paths_and_limits_only_passing_note_lines() {
    let idx = Index::from_notes(&[
        ("z.MD", "garden\ngarden garden\ngarden\n"),
        ("a/A.md", "Garden\n"),
        ("B.md", "else\n"),
        ("garden.png", "garden\n"),
        ("garden.canvas", "garden\n"),
    ]);
    assert_eq!(
        idx.search_notes("garden", false)
            .iter()
            .map(|n| (n.path.as_str(), n.count))
            .collect::<Vec<_>>(),
        [("a/A.md", 1), ("z.MD", 4)]
    );
    let paths = [
        "z.MD",
        "missing.md",
        "a",
        "B.md",
        "garden.png",
        "a/A.md",
        "z.MD",
    ]
    .map(String::from);
    let lines = idx.search_lines("garden", false, &paths, 2);
    assert_eq!(
        serde_json::to_value(&lines).unwrap(),
        json!({
            "a/A.md": [{"line":1,"text":"Garden","spans":[{"from":0,"to":6}]}],
            "z.MD": [{"line":1,"text":"garden","spans":[{"from":0,"to":6}]},{"line":2,"text":"garden garden","spans":[{"from":0,"to":6},{"from":7,"to":13}]}]
        })
    );
    assert!(idx.search_lines("garden", false, &paths, 0).is_empty());
    assert!(idx
        .search_lines("Garden", true, &paths, 5)
        .get("z.MD")
        .is_none());
    assert_eq!(
        idx.search_match(&["garden".into(), "".into(), "file:png".into()]),
        vec![
            vec!["a/A.md", "garden.canvas", "garden.png", "z.MD"],
            vec![],
            vec!["garden.png"]
        ]
    );
}

#[test]
fn query_search_empty_deep_and_large_notes_are_safe() {
    let mut idx = Index::from_notes(&[("normal.md", "garden\n")]);
    idx.insert_file(
        "huge Garden.MD",
        Stamp::sized(MAX_INDEX_BYTES as usize + 1),
        || panic!("large note must not be read"),
    );
    for query in [
        String::new(),
        "   ".into(),
        format!("{}garden{}", "(".repeat(65), ")".repeat(65)),
        "(".repeat(100_000),
    ] {
        assert!(idx.search_notes(&query, false).is_empty());
        assert!(idx
            .search_lines(&query, false, &["normal.md".into()], 5)
            .is_empty());
        assert_eq!(idx.search_match(&[query]), vec![Vec::<String>::new()]);
    }
    let found = idx.search_notes("garden", false);
    assert_eq!(found.iter().map(|n| n.count).collect::<Vec<_>>(), [0, 1]);
    assert!(idx
        .search_notes("content:garden", false)
        .iter()
        .all(|n| n.path != "huge Garden.MD"));
    assert!(idx
        .search_lines("file:huge", false, &["huge Garden.MD".into()], 5)
        .is_empty());
}

#[test]
fn query_search_counts_overlaps_adjacencies_and_unicode() {
    let idx = Index::from_notes(&[("counts.md", "star warsstar 😀😀 İSTANBUL\n")]);
    for (query, count) in [
        ("star OR \"star wars\"", 2),
        ("😀", 2),
        ("😀 OR 😀😀", 1),
        ("i̇stanbul", 1),
    ] {
        assert_eq!(idx.search_notes(query, false)[0].count, count, "{query}");
    }
    let props = Index::from_notes(&[("props.md", "\u{feff}---\r\nstatus: draft\r\n---\r\nbody\r")]);
    assert_eq!(
        serde_json::to_value(props.search_lines("[status:draft]", false, &["props.md".into()], 5))
            .unwrap(),
        json!({"props.md":[{"line":2,"text":"status: draft","spans":[{"from":8,"to":13}]}]})
    );
}

#[test]
fn partial_path_suffix_matches_today_and_does_not_scan() {
    let mut idx = Index::from_notes(&[
        ("zz/sub/note.md", ""),
        ("a/b/sub/note.md", ""),
        ("a/x/note.md", ""),
        ("m/x/note.md", ""),
        ("A/same/n.md", ""),
        ("a/same/n.md", ""),
        ("n/ab/note.md", ""),
        ("longpath/ab/note", ""),
        ("z/cd/note", ""),
        ("long/cd/note.md", ""),
        ("Dir/Folder/Note.md", ""),
        ("Pre/MiX/Note.md", ""),
        ("dir/.md", ""),
        ("deep/assets/pic.png", ""),
        ("x/sub/note/file.md", ""),
    ]);
    assert_eq!(idx.resolve("Root.md", "a/x/note").as_deref(), Some("a/x/note.md"));
    assert_eq!(idx.resolve("Root.md", "sub/note").as_deref(), Some("zz/sub/note.md"));
    assert_eq!(idx.resolve("Root.md", "x/note").as_deref(), Some("a/x/note.md"));
    assert_eq!(idx.resolve("Root.md", "same/n").as_deref(), Some("A/same/n.md"));
    assert_eq!(idx.resolve("Root.md", "ab/note").as_deref(), Some("n/ab/note.md"));
    assert_eq!(idx.resolve("Root.md", "cd/note").as_deref(), Some("z/cd/note"));
    assert_eq!(
        idx.resolve("Root.md", "folder/note").as_deref(),
        Some("Dir/Folder/Note.md")
    );
    assert_eq!(idx.resolve("Root.md", "mix/note").as_deref(), Some("Pre/MiX/Note.md"));
    assert_eq!(
        idx.resolve("Root.md", "assets/pic.png").as_deref(),
        Some("deep/assets/pic.png")
    );
    assert_eq!(idx.resolve("Root.md", "no/such").as_deref(), None);
    assert_eq!(idx.resolve("Root.md", "dir/.md").as_deref(), None);
    // `x/sub/note` is a shorter folder than `zz/sub/note.md`. A folder is not a target.
    assert_eq!(idx.resolve("Root.md", "sub/note").as_deref(), Some("zz/sub/note.md"));

    // Each node a file-list walk yields. The suffix map does not walk, so this stays 0.
    // Restoring `files.iter()` in `resolve_path` counts every node of every lookup.
    let _ = take_file_visits();
    for target in [
        "sub/note",
        "x/note",
        "same/n",
        "ab/note",
        "cd/note",
        "folder/note",
        "mix/note",
        "assets/pic.png",
        "no/such",
        "dir/.md",
        "missing/path",
    ] {
        let _ = idx.resolve("Root.md", target);
    }
    assert_eq!(take_file_visits(), 0, "partial paths walked the file list");

    idx.relocate("zz/sub/note.md", "moved/place.md");
    // The move rebuilds the maps and may walk the file list. The lookup after it must not.
    let _ = take_file_visits();
    assert_eq!(
        idx.resolve("Root.md", "sub/note").as_deref(),
        Some("a/b/sub/note.md")
    );
    assert_eq!(take_file_visits(), 0, "partial path after a move walked the file list");
}

#[test]
fn a_superseded_scan_of_20k_notes_stops_at_the_next_note() {
    let owned: Vec<(String, String)> = (0..20_000).map(|i| {
        let body = if i == 19_999 { "zebra-marker".to_string() } else { format!("alpha {i}") };
        (format!("n{i}.md"), body)
    }).collect();
    let refs: Vec<(&str, &str)> = owned.iter().map(|(path, body)| (path.as_str(), body.as_str())).collect();
    let idx = Index::from_notes(&refs);
    let cold = Instant::now();
    let snap = idx.search_snap();
    let cold_ms = cold.elapsed().as_secs_f64() * 1000.0;
    let warm = Instant::now();
    let again = idx.search_snap();
    let warm_ms = warm.elapsed().as_secs_f64() * 1000.0;
    let full_at = Instant::now();
    let full = snap.search_notes("alpha", false, || true).unwrap();
    let full_ms = full_at.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(full, idx.search_notes("alpha", false));
    assert_eq!(full.len(), 19_999);
    let zebra = snap.search_notes("zebra-marker", false, || true).unwrap();
    assert_eq!(zebra, idx.search_notes("zebra-marker", false));
    assert_eq!(zebra, vec![crate::model::SearchNote { path: "n19999.md".into(), count: 1 }]);
    let mut checks = 0u32;
    let stop_at = Instant::now();
    let stopped = snap.search_notes("alpha", false, || { checks += 1; checks == 1 });
    let stop_ms = stop_at.elapsed().as_secs_f64() * 1000.0;
    assert!(stopped.is_err(), "a superseded scan returned a result");
    assert_eq!(checks, 2, "the scan did not stop at the next note");
    eprintln!("search_cancel 20k cold_snap_ms={cold_ms:.2} warm_snap_ms={warm_ms:.2} full_ms={full_ms:.1} stop_ms={stop_ms:.2}");
    assert!(stop_ms * 4.0 < full_ms, "cancelled scan {stop_ms:.1} ms was not much faster than the full scan {full_ms:.1} ms");
    assert!(snap.same_list(&again), "a second search rebuilt the note list");
}

#[test]
fn a_rename_or_delete_keeps_the_snapshot_a_scan_already_holds() {
    let mut idx = Index::from_notes(&[("a.md", "alpha one"), ("b.md", "alpha two")]);
    let held = idx.search_snap();
    idx.relocate("a.md", "moved.md");
    let renamed = idx.search_snap();
    assert!(!held.same_list(&renamed), "a rename reused the snapshot a scan was walking");
    assert_eq!(
        held.search_notes("alpha", false, || true).unwrap(),
        vec![
            crate::model::SearchNote { path: "a.md".into(), count: 1 },
            crate::model::SearchNote { path: "b.md".into(), count: 1 },
        ]
    );
    assert_eq!(
        renamed.search_notes("alpha", false, || true).unwrap(),
        vec![
            crate::model::SearchNote { path: "b.md".into(), count: 1 },
            crate::model::SearchNote { path: "moved.md".into(), count: 1 },
        ]
    );
    assert_eq!(renamed.search_notes("alpha", false, || true).unwrap(), idx.search_notes("alpha", false));
    idx.remove_tree("b.md");
    let deleted = idx.search_snap();
    assert!(!renamed.same_list(&deleted), "a delete reused the snapshot a scan was walking");
    assert_eq!(
        held.search_notes("alpha", false, || true).unwrap(),
        vec![
            crate::model::SearchNote { path: "a.md".into(), count: 1 },
            crate::model::SearchNote { path: "b.md".into(), count: 1 },
        ]
    );
    assert_eq!(
        deleted.search_notes("alpha", false, || true).unwrap(),
        vec![crate::model::SearchNote { path: "moved.md".into(), count: 1 }]
    );
    assert_eq!(deleted.search_notes("alpha", false, || true).unwrap(), idx.search_notes("alpha", false));
}
