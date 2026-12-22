#!/usr/bin/env bash
# S1208 SY (from SS): ask the running app's page a question (scripts/sy-day/probe-client.js).
#
#   bash scripts/sy-day/ask.sh state
#   bash scripts/sy-day/ask.sh q '.nav-file-title'
#   bash scripts/sy-day/ask.sh rec start | rec stop
set -euo pipefail
op=$1; shift
args=$(python3 -c 'import json,sys; print(json.dumps([int(a) if a.lstrip("-").isdigit() else a for a in sys.argv[1:]]))' "$@")
curl -s -X POST http://localhost:1420/__sh/ask -d "{\"op\":\"$op\",\"args\":$args}" | python3 -c '
import json,sys
r=json.load(sys.stdin)
if r.get("error"): print("error:", r["error"]); sys.exit(1)
v=r.get("value")
print(v if isinstance(v,str) else json.dumps(v, indent=None if len(json.dumps(v))<200 else 1))'
