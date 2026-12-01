// WHAT:       Offline table test for ingestFailKind (lib/trinnex/library-core.ts): the KIND recorded when a meeting's
//             Trinnex ingest fails for a reason other than an embedding error.
// WHY:        2026-12-01: a 36-min meeting failed and stored only "ingest_failed"; the cause was unknowable.
// SUPERSEDES: nothing.  SUPERSEDED-BY: nothing -- current.
// EVIDENCE:   azure-pg-query run 46559934036 (trinnex_state failed / ingest_failed, counts only).
// Run: bun scripts/trinnex-ingest-fail-kind.test.ts
import { ingestFailKind } from "../src/features/huddle/lib/trinnex/library-core";

let fail = 0;
let pass = 0;
const t = (name: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`);
  }
};
const withCode = (msg: string, code: string) => Object.assign(new Error(msg), { code });
class TrinnexNotConfiguredError extends Error { constructor() { super("x"); this.name = "TrinnexNotConfiguredError"; } }

t("pg statement timeout code", ingestFailKind(withCode("canceling statement due to statement timeout", "57014")), "57014");
t("node socket code", ingestFailKind(withCode("read ECONNRESET", "ECONNRESET")), "ECONNRESET");
t("named error class", ingestFailKind(new TrinnexNotConfiguredError()), "TrinnexNotConfiguredError");
t("plain Error with timeout words", ingestFailKind(new Error("Connection terminated due to connection timeout")), "timeout");
t("plain Error with connection words", ingestFailKind(new Error("Connection terminated unexpectedly")), "connection");
t("plain Error, unknown", ingestFailKind(new Error("something about Andrew's budget")), "error");
t("message text never leaks", ingestFailKind(new Error("Andrew said the budget is 40k")).includes("Andrew"), false);
t("code with spaces rejected", ingestFailKind(withCode("x", "bad code here")), "error");
t("string throw", ingestFailKind("timed out"), "timeout");
t("null throw", ingestFailKind(null), "error");
t("undefined throw", ingestFailKind(undefined), "error");

console.log(`trinnex-ingest-fail-kind: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
