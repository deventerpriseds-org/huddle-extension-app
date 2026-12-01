#!/usr/bin/env bash
# WHAT:          Runs every Trinnex offline suite (bun:test files with `bun test`, plain scripts with `bun`) and prints one
#                pass/fail line per file plus a total. Exit 1 if any suite fails.
# WHY:           Trinnex memory v2 touches the shared ingest path; the brief requires every trinnex suite green before each
#                commit, and the suites use two different runners (some are bun:test, some print their own tally).
# SUPERSEDES:    nothing. SUPERSEDED-BY: nothing -- current.
# EVIDENCE:      docs/qc-evidence/BUILD-trinnex-memory-v2.md (each chunk records this script's output).
cd "$(dirname "$0")/.." || exit 1
bad=0
for f in scripts/trinnex-*.test.ts scripts/verify-trinnex-*.test.ts; do
  if grep -q 'from "bun:test"' "$f"; then
    out=$(bun test "$f" 2>&1)
    p=$(printf '%s\n' "$out" | grep -E '^ *[0-9]+ pass' | grep -oE '[0-9]+' | head -1)
    x=$(printf '%s\n' "$out" | grep -E '^ *[0-9]+ fail' | grep -oE '[0-9]+' | head -1)
  else
    out=$(bun "$f" 2>&1)
    p=$(printf '%s\n' "$out" | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+' | tail -1)
    x=$(printf '%s\n' "$out" | grep -oE '[0-9]+ failed' | grep -oE '[0-9]+' | tail -1)
  fi
  p=${p:-0}; x=${x:-?}
  if [ "$x" != "0" ]; then bad=1; echo "FAIL-SUITE $f pass=$p fail=$x"; printf '%s\n' "$out" | grep -E '^FAIL|\(fail\)' | head -5; else echo "ok $f pass=$p"; fi
done
[ $bad = 0 ] && echo "ALL TRINNEX SUITES GREEN" || { echo "SOME TRINNEX SUITE FAILED"; exit 1; }
