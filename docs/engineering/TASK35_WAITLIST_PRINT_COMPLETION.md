# Task 35 — Waitlist and print workflow completion (bounded continuation)

Status: SOURCE IMPLEMENTED; exact-tip CI PENDING. Synthetic/disposable preview only. No Merge, Deploy, official migration or new architecture package authorized.

## Prior baseline evidence

ce28b7569c37bbbcba73cc46f490167c7616aa98:
- M0 run 46280337820: success.
- M1 run 46280338157: failure; Python 317 passed, 1 skipped, 56 warnings; frontend 144 passed; Chromium 119/120 (one failure in newly added print-history assertion).
- All four npm steps now propagate exit status (lint, test, typecheck, build passed). Two previous browser regression failures no longer appear.
- Root cause of missing print history in source: UUID regex accepted v1–v5 but invoice IDs are v7. Additional source defects: print endpoint runtime CREATE TABLE, missing explicit commit, and missing object-scope parity.

## This batch

- Waitlist: search all eligible rows by patient name, service, or literal note; count and list share predicates, with status and stable pagination. SQL binds escaped LIKE text and applies existing permission scope union (OR between rows, AND within a row). Manage scopes constrain create and update; terminal states remain immutable. UI removes terminal mutation buttons, retains CONTACTED -> OPEN, corrects all-status label, uses Jalali date and shared time-range control, and reports loading/error/empty/total distinctly.
- Print: UUIDv7 accepted. Existing proposed print tables provisioned through the already disposable-only bootstrap, with explicit transaction, RLS and SELECT/INSERT grants; application request does not create tables. Old unverified tables without marker are refused; preserve any local data and request explicit authorization for disposable recreation. No official Alembic migration. Invoice and every line must pass existing view scope before history or non-test print record; unrelated parent print jobs rejected. Explicit commit before success response. Simulated print only, no hardware claim.
- Browser assertions: waitlist real create/search/contact/reopen/expire/terminal denial; no silent success on failed creation. Existing real checkout test extends print history read/retry to simulated print/reprint persistence. UUID tests include v7. Real PG15 test covers scoped search/page/count, escaped wildcard, tenant isolation and terminal guard.
- No actual execution or success of these newly added tests has been established yet.

## Remaining blockers

Atomic waitlist conversion (canonical booking + versioned waitlist mutation + idempotency/outbox, preferred-window acknowledgement) still requires contract/implementation authorization; desk link remains manual navigation only, not a conversion. Terminal correction ratification, manual card-to-card, posted receipt-method correction, cashier shifts, official migrations, historical inactive invoice lines and pre-existing restricted finance projection parity remain open. Print schema is a disposable candidate, not production approval. Marker alone is not a full schema attestation; legacy incompatible installations must not be silently migrated. No automatic timers/polling; stop after this bounded batch and inspect exact-tip CI when requested.
