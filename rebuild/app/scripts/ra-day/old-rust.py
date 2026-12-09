#!/usr/bin/env python3
"""S1208 RA: put one fix's old Rust code back into today's file, for verify.sh's old-code checks.

    old-rust.py based REV        vault.rs: REV's editor save (write_note_based and the helpers
                                 defined with it) in place of today's, and no aside recovery at
                                 vault open. Today's tests and test hooks run against it.
    old-rust.py last-resort REV  fsutil.rs: REV's no-replace fallback in place of today's.
    old-rust.py exclusive REV    fsutil.rs: REV's fallback and its exclusive create (5d3f0e2).
    old-rust.py recovery REV     fsutil.rs: REV's recover_asides in place of today's.
    old-rust.py claim REV        fsutil.rs: REV's recover_asides, which claimed with move_noreplace.
    old-rust.py claim-lookup REV fsutil.rs: REV's claim_move, which took any failed lookup of the
                                 claim name for "nothing there" (its lookup goes through today's
                                 test hook).

The test hooks today's code fires (a crash after the exchange or after the move aside, the
"rollback" and "last-resort" steps) are added at the same points of the old code, so a test
can stop the old code where it stops the new. Everything else is today's. Exits non-zero, and
changes nothing, if a piece is not where it is expected.
"""
import subprocess
import sys

patch, rev = sys.argv[1], sys.argv[2]


def old(path):
    return subprocess.run(["git", "show", f"{rev}:rebuild/app/{path}"], check=True, capture_output=True, text=True).stdout


def cut(text, start, end):
    a = text.index(start)
    return a, text.index(end, a)


def insert_before(text, anchor, code):
    if text.count(anchor) != 1:
        sys.exit(f"anchor not found once: {anchor!r}")
    return text.replace(anchor, code + anchor, 1)


def insert_after(text, anchor, code):
    if text.count(anchor) != 1:
        sys.exit(f"anchor not found once: {anchor!r}")
    return text.replace(anchor, anchor + code, 1)


if patch == "based":
    path = "src-tauri/src/vault.rs"
    then, now = old(path), open(path).read()
    a, b = cut(then, "    pub fn write_note_based(", "\n    fn replace_note(")
    body = then[a:b].replace("pub fn write_note_based(", "fn old_write_note_based(", 1)
    with_preserve = "preserve: &mut dyn FnMut(&str, &str) -> Result<(), String>" in body.split("{", 1)[0]
    # Today's test hooks, at the same points of the old code (when the old code has them).
    hook = '        #[cfg(test)]\n        if fsutil::crash_point(fsutil::CrashPoint::{0}) {{\n            return Err("injected crash".into());\n        }}\n'
    if "        let displaced_bytes = fs::read(&displaced).ok();" in body:
        body = insert_before(body, "        let displaced_bytes = fs::read(&displaced).ok();", hook.format("AfterExchange"))
    if "        let moved = fs::read(&aside)" in body:
        body = insert_before(body, "        let moved = fs::read(&aside)", hook.format("AfterAside"))
    if "return Err(keep_staging(&err.to_string(), preserve));\n            }\n" in body:
        body = insert_after(body, "return Err(keep_staging(&err.to_string(), preserve));\n            }\n", '            #[cfg(test)]\n            fsutil::fire_step("rollback", full);\n')
    # Today's signature, over the old function. File recovery refuses a note over its size limit.
    keep = "&mut |_: &str, text: &str| if text.len() as u64 > crate::history::DEFAULT_MAX_NOTE_BYTES { Err(\"too large for file recovery\".to_string()) } else { Ok(()) }"
    call = f"self.old_write_note_based(path, content, base{', ' + keep if with_preserve else ''})"
    wrapper = (
        "    pub fn write_note_based(&mut self, path: &str, content: &str, base: &str) -> Result<BasedWrite, String> {\n"
        f"        {call}.map(|out| match out {{\n"
        "            None => BasedWrite::Saved,\n"
        "            Some(text) => BasedWrite::Changed(text),\n"
        "        })\n"
        "    }\n\n"
    )
    c, d = cut(now, "    /// An ordinary editor save (S1208 RA)", "\n    fn replace_note(")
    # Today's aside names take the bytes first put there; the old code put a placeholder.
    body = body.replace("fsutil::aside_path(full)", "fsutil::aside_path(full, b\"\")")
    hybrid = now[:c] + wrapper + body + now[d:]
    # The old code's own helper, if today's file no longer has it.
    if "editor_text(" in body and "\nfn editor_text(" not in hybrid:
        e, f = cut(then, "\nfn editor_text(", "\n}\n")
        hybrid = hybrid.replace("\nfn editor_form(", then[e:f] + "\n}\n\nfn editor_form(", 1)
    # No recovery of asides at vault open (it came with the fix).
    g, h = cut(hybrid, "        // A save that stopped half way (S1208 RA review r3)", "        let index = Index::scan(&root)?;")
    hybrid = hybrid[:g] + hybrid[h:]
elif patch == "last-resort":
    path = "src-tauri/src/fsutil.rs"
    then, now = old(path), open(path).read()
    a, b = cut(then, "fn publish_without_noreplace(", "\n}\n")
    body = insert_before(then[a:b], "    fs::rename(tmp, path)", '    #[cfg(test)]\n    fire_step("last-resort", path);\n')
    c, d = cut(now, "fn publish_without_noreplace(", "\n}\n")
    hybrid = now[:c] + body + now[d:]
elif patch == "exclusive":
    # REV's no-replace fallback with its exclusive create. Steps where today's tests stop it:
    # "part-written" once the file is on the note's path and before its bytes are in (not for a
    # temp name), "written" after its bytes are in and before its inode check.
    path = "src-tauri/src/fsutil.rs"
    then, now = old(path), open(path).read()
    a, b = cut(then, "fn publish_without_noreplace(", "\n}\n")
    fallback = then[a:b]
    a, b = cut(then, "/// Write `bytes` into a new file at `path`, created only if nothing", "\n}\n")
    create = then[a:b]
    create = insert_after(create, ".create_new(true).open(path)?;\n", '    #[cfg(test)]\n    if !path.to_string_lossy().ends_with(TEMP_MARK) {\n        fire_step("part-written", path);\n    }\n')
    create = insert_before(create, "    use std::os::unix::fs::MetadataExt;", '    #[cfg(test)]\n    fire_step("written", path);\n')
    c, d = cut(now, "fn publish_without_noreplace(", "\n}\n")
    hybrid = now[:c] + fallback + "\n}\n\n" + create + now[d:]
elif patch == "recovery":
    # REV's recovery of leftover asides, over today's aside names, with today's "aside-read"
    # step right after it reads an aside.
    path = "src-tauri/src/fsutil.rs"
    then, now = old(path), open(path).read()
    a, b = cut(then, "pub fn recover_asides(", "\n}\n")
    body = then[a:b]
    if "        let bytes = fs::read(&aside)?;\n" in body:
        body = insert_after(body, "        let bytes = fs::read(&aside)?;\n", '        #[cfg(test)]\n        fire_step("aside-read", &aside);\n')
    c, d = cut(now, "pub fn recover_asides(", "\n}\n")
    hybrid = now[:c] + body + now[d:]
elif patch == "claim":
    # REV's recovery, whose claim was move_noreplace, with today's "aside-read" step, and a
    # "linked" step in move_noreplace's hard-link fallback between the link and the unlink.
    path = "src-tauri/src/fsutil.rs"
    then, now = old(path), open(path).read()
    a, b = cut(then, "pub fn recover_asides(", "\n}\n")
    c, d = cut(now, "pub fn recover_asides(", "\n}\n")
    hybrid = now[:c] + then[a:b] + now[d:]
    hybrid = insert_after(hybrid, "            publish_without_noreplace(from, to)?;\n", '            #[cfg(test)]\n            fire_step("linked", from);\n')
elif patch == "claim-lookup":
    path = "src-tauri/src/fsutil.rs"
    then, now = old(path), open(path).read()
    a, b = cut(then, "fn claim_move(", "\n}\n")
    c, d = cut(now, "fn claim_move(", "\n}\n")
    body = then[a:b]
    if body.count("fs::symlink_metadata(to)") != 1:
        sys.exit("REV's claim_move has no lookup of the claim name")
    hybrid = now[:c] + body.replace("fs::symlink_metadata(to)", "claim_lookup(to)") + now[d:]
else:
    sys.exit(f"unknown patch {patch}")

if hybrid == now:
    sys.exit("the hybrid is the same as today's file")
open(path, "w").write(hybrid)
print(path)
