#!/usr/bin/env bash
# S1208 RA review r4: a restore that fails stops the run at once and keeps the original.
#   bash scripts/ra-day/test-swap-lib.sh [LIB]     LIB defaults to swap-lib.sh next to this file.
# verify.sh runs it on today's swap-lib.sh (must pass) and on 5d3f0e2's helpers (must fail).
set -u
lib=$(realpath "${1:-$(dirname "$0")/swap-lib.sh}")
work=$(mktemp -d /tmp/grove-s1208-ra-swaptest.XXXX)
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
cd "$work" || exit 1
echo "today" > note.ts
# One check swaps note.ts and cannot put it back (read-only); a later check swaps it again.
(
  out="$work/out"
  mkdir -p "$out/keep"
  # shellcheck source=/dev/null
  source "$lib"
  backup note.ts
  echo "old code" > note.ts
  chmod a-w note.ts
  restore
  echo "WENT ON"
  chmod u+w note.ts
  backup note.ts
  echo "older code" > note.ts
  restore
) > log 2>&1
code=$?
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
check "the run stops at the failed restore with exit 3 (got $code)" '[ "$code" = 3 ] && ! grep -q "WENT ON" log'
check "the original stays in its saved copy" 'grep -qx today out/keep/note.ts'
check "the failure names the file" 'grep -q "RESTORE FAILED: note.ts" log'
[ $fail = 0 ] || sed 's/^/  log: /' log
exit $fail
