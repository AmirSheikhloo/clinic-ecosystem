# Task 35 — ChatGPT continuation: UI and finance read-side closeout

Status: IMPLEMENTED IN SOURCE / TESTS ADDED / RUNTIME VALIDATION PENDING.
Scope: PR #10 working branch, synthetic disposable operations only. No official migration, deployment, merge or new implementation package.

## Reconciled baseline

- Cursor checkpoint 68b5cea0ec07298132a84ae29660ef4580844c5c had successful M0 and M1 workflows 46259604457 and 46259604467.
- UI integration 3ad9817a2acf014c47a6f995737b8700b574a7d8 reconciles all six isolated PO UI commits through 1be976e2c2abebe4a136498c3e976f1059d5cd69, retaining Cursor changes.
- See TASK35_PO_UI_HANDOFF.md for frozen visual choices, including the explicitly PO-selected orange/white contrast caveat.

## Finance changes

- Read-only NO_PAYMENT projection for cancelled appointments: only if unrestricted finance-view scope, relevant disposable schema available, and no direct invoice line (including inactive history), service record, payment attempt, or group/visit-linked invoice. It means no recorded appointment-linked finance; it does not assert that the patient has no other debt or credit. Existing debt, payment and refund data take precedence. Missing or restricted data must not be interpreted as zero. Shared SQL predicate for the NO_PAYMENT and UNKNOWN filters. Does not modify ledger facts.
- Appointment drawer shows explicit loading, empty, permission and detail error/retry states; action failures visible outside operation form. Matching patient/invoice/appointment line enforced before display; mutations held during refresh. Existing append-only refund flow retained. Only server-projected refundable APPLY amounts offered. Negative adjustment approval checkbox uses absolute value. No unapproved money mutation semantics.
- Tests: source-level frontend classification tests, controlled synthetic read-response browser regression, added PG15 appointment absence assertions to existing integration test. Execution status is pending until CI confirms exact tip. Browser mocks do not prove ledger integrity.

## Blocked: payment-method changes

Observed source: ACR-D0.11-COMPLETE-OPERATIONS-CONTRACTS.md §§2.4 and method-specific evidence (including §B.4); disposable extracted 01.sql; presentation/http/finance.py ReceiptIn and reception payment input accept CASH/POS only; presentation/http/overview.py finance_quick explicitly rejects CARD_TO_CARD; posted receipts immutable. The existing contract requires independently verified bank evidence for CARD_TO_CARD, not a screenshot or self-declared reference. No approved append-only receipt-method correction command is present in reviewed finance API.

- F01 manual card-to-card: BLOCKED_CONTRACT. A legitimate manual *unverified claim* is distinct from a settled receipt. Need a PO-approved contract distinguishing staff-recorded manual payment evidence, verification authority, settlement status, limits and audit fields before enabling a paid balance. No fabricated provider evidence or repurposed POS.
- F02 posted method correction: BLOCKED_CONTRACT. Need an append-only correction record linked to original receipt, original/new method, reason, actor, time, idempotency, authorization, effective method projection and reporting/shift treatment. No UPDATE of the receipt, duplicate cash collection, fake refund or change in balance. Before posting, selecting CASH/POS remains available as existing behavior.
- F03 cancelled no linked payment: IMPLEMENTED read-side conditional; ambiguous financial evidence remains UNKNOWN.
- F04–F07: drawer read states, exact appointment filtering, eligibility and actionable failure display improved; actual browser/PG evidence pending. Historical lines not surfaced by existing ACTIVE-only list remain a known limitation; do not infer zero from missing history.
- B-D09-10 exceptional correction ratification, B-WAIT-CONVERT, B-CASHIER-SHIFT and B-MIG unchanged. Separate scoped finance projection/filter parity audit is still needed for pre-existing non-ALL scope behavior, outside the new NO_PAYMENT predicate.

## Usage and development policy

For the next 17 days use ChatGPT and Gemini (only where independent architecture review helps), not Cursor/on-demand. Work in bounded batches; retain existing tests and use CI/local Windows preview as evidence. No recurring polling or autonomous timers. Prefer targeted regression checks and one final CI per coherent batch. Never mark source changes tested until an actual result is available.
