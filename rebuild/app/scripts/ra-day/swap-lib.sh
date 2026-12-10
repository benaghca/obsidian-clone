# S1208 RA: the old-code checks' file swaps, sourced by verify.sh and tested by
# test-swap-lib.sh. Needs $out, a temp dir; keeps its copies in $out/keep.

# Files swapped for an old-code check and not yet put back.
swapped=()

keep_of() { echo "$out/keep/$(echo "$1" | tr / _)"; }

# backup FILE: save FILE before it is changed. Nothing is changed if this fails. It is refused
# while an earlier copy of FILE still waits to be put back, so a saved original is never
# overwritten by a later check (S1208 RA review r4).
backup() {
  local keep
  keep=$(keep_of "$1")
  if [ -e "$keep" ]; then echo "BACKUP REFUSED: $1 still has a copy to put back at $keep"; return 1; fi
  mkdir -p "$out/keep" && cp "$1" "$keep" || { echo "BACKUP FAILED: $1"; rm -f "$keep"; return 1; }
  swapped+=("$1")
}

# restore: put every swapped file back and drop its copy. If one cannot be put back, stop the
# whole run at once with exit 3 (S1208 RA review r4): no later check runs on a tree that is not
# today's, and the original stays in its copy, named in the message.
restore() {
  local file keep
  while [ ${#swapped[@]} -gt 0 ]; do
    file=${swapped[0]}
    keep=$(keep_of "$file")
    if ! cp "$keep" "$file"; then
      echo "RESTORE FAILED: $file. Its original is kept at $keep. Stopping."
      trap - EXIT INT TERM
      exit 3
    fi
    rm -f "$keep"
    swapped=("${swapped[@]:1}")
  done
}
