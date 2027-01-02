# Task 35 — Waitlist workspace R2

## Round 1 follow-up

The authorized reception desk can now convert an open entry through canonical single-appointment booking. Booking, the terminal conversion, and its audit event commit in one transaction. The conversion permission and its object scope are checked separately from booking. Patient, service, and any preferred practitioner are checked at conversion time. Booking outside the preferred window requires acknowledgement. PostgreSQL 15 coverage verifies rollback and retry after rejection, same-key replay, and rejection of a second appointment for the converted entry. Group conversion and automatic expiry remain outside the delivered workflow. The R2 checkpoint below describes the earlier state.

## R2 checkpoint

Status: SOURCE IMPLEMENTATION / REGRESSION TESTS ADDED / exact-tip validation pending.
Baseline: 432d410aa1a6e0d9b8b2dfa5a067efd06e7666f6 (M0 and M1 workflows successful; 344 Python passes, 1 skip; 156 frontend passes; 122 browser passes). Synthetic disposable development only; no official migration, merge, deploy, production approval or new architecture package.

## Changes
- Search-scoped status totals independent of pagination/status selection, using the existing tenant and permission predicates. Row manage capability respects manage scopes rather than the union of view/manage scopes; terminal rows never offer mutation.
- Creation validates active tenant-visible patient/service/optional department. The existing transactional idempotency helper supports keyed create requests; new UI supplies a stable per-form key for uncertain retries and rotates after success. Legacy callers without a key remain supported; retries across a full reload or a lost form are not guaranteed. No arbitrary duplicate-patient/service business prohibition introduced.
- Shared custom status/page-size selects, clickable status summaries, responsive cards, separate contact state, readable preferred windows including cross-day display, explicit irreversible close confirmation and permission-aware actions. Input controls locked during submission; errors and empty results remain distinct; page offset corrected after shrink.
- Optional preferred window requires a date and both valid times or all absent. No capacity reservation; no automatic expiry policy introduced. Existing canonical booking deep-link remains navigation only; no conversion or silent terminal update.
- Added real PG15 API coverage for replay/conflicting key, scoped counts, version conflict and terminal guards, and inactive/other-tenant targets; added frontend model tests and strengthened browser mutation/soft-navigation assertions. Test execution pending until CI confirms exact SHA.

## Remaining
B-WAIT-CONVERT remains blocked: canonical booking + same-UoW waitlist transition, scoped WAITLIST_CONVERT, out-of-window acknowledgement, lock order, rollback, idempotency and outbox evidence. Outbox/erasure obligations and other program blockers are unchanged. Scope grant combinations and visual Windows preview still need explicit acceptance. Status totals and list rows are separate statements under the existing transaction isolation; no claim of a transaction-wide snapshot under concurrent writes. No permission grants or schema changes.

## Follow-up validation additions
- Guard invalid typed optional Jalali date drafts before submission (the shared date field emits an empty model value for invalid text).
- Browser regression intentionally loses the response after a real successful create, then asserts same key, same entry ID, replay flag and a single persisted result.
- PG15 mixed-grant regression distinguishes view-ALL from manage-by-service for both row capability and actual mutation.
- No changes to the previously documented scope or conversion blocker; exact-tip CI remains pending.
