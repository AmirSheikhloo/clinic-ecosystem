# Task 35 — Bounded operational completion and stabilization

Status: SOURCE IMPLEMENTED; NEW TIP CI NOT YET VERIFIED.
Authorization: PO continuation of existing Task 35 only; synthetic disposable preview; no official migration, new architecture package, merge or deployment. No Cursor or Work execution required.

## Baseline evidence

Exact prior tip e262718e060eb8ec083b288c36e1422fc16da9b0:
- M0 run 46273432771: SUCCESS.
- M1 run 46273432757: FAILURE in BETA-01B browser job 141379230325.
- Python: 317 passed, 1 skipped, 56 warnings; frontend unit: 141 passed; browser: 118 passed, 2 failed.
- Production build compiled, TypeScript build completed.
- The lint log recorded 21 errors (react-hooks/set-state-in-effect), despite a successful step status. Four npm pipelines lacked pipefail; this is a false-green CI defect, not passing lint.
- Browser failures: practitioner label exact match in appointment lifecycle; navigation URL wait for /access (query-backed route can include query params). The latter diagnosis is plausible, not independently proven by a captured browser trace.

## Source changes

- CI: propagate failures of npm test, typecheck, lint and build through tee; preserve output artifacts and existing checks.
- Appointment details: consistent practitioner label/name spans, including fallback; lifecycle assertions handle scheduled-time-dependent waiting presentation, while check-in/completion behavior remains exercised. Navigation test checks pathname and stable DOM nodes on every hop; no timeout extension or skip.
- React state: replace synchronous effect-driven resets in combobox, appointments, patient history/profile, finance, cashier and desk; use DOM-only attention animation; synchronize external service URL in a cancelable microtask.
- Patient safety: remount identity-scoped profile/list on patient change, reset queued desk lines, reject late booking/checkout UI results belonging to a superseded patient context. Server outcomes are not rolled back; returning to the relevant patient and refreshing remains necessary for ambiguous outcomes.
- Finance: display actual allocation/refund history, distinguish missing data and empty lists, gate mutations while details are stale/refreshing, restrict actions to ACTIVE invoice lines, require valid server-projected refund remaining, reject invalid amounts rather than silently clamp them, rotate receipt/refund/adjustment intent keys after confirmed success; preserve retries of same active intent. No change to payment-method or ledger contract.
- Receipt allocation tests now import production helper rather than only duplicating the algorithm. Added inactive line, invalid amount, contradictory projection, and server refundable-amount cases. Conservative UI rejection of contradictory amounts is not a new ledger rule.
- Print history: choose invoice when multiple UUID invoices are present; explicit loading/error/empty/retry states, refresh after successful batch persistence, avoid stale reprint parent references, show failure if simulated reprint fails. No hardware verification claim.
- Browser regression extends real synthetic desk checkout with print history read and controlled read-error/recovery (mocked failure, not mocked checkout).

## Validation and residuals

New exact-tip CI results are pending. No claim that all 21 lint errors are resolved until actual npm lint succeeds. No local Windows preview or independent screenshots obtained in this batch.
- Manual CARD_TO_CARD and posted receipt method correction remain BLOCKED_CONTRACT; Gemini independent review + PO-approved evidence/correction contract required.
- Dedicated waitlist conversion, cashier shift lifecycle, exceptional correction ratification and official migrations remain blocked.
- Historical inactive invoice lines in appointment-scoped drawer and pre-existing restricted finance projection/filter scope parity remain open. Print-job endpoint currently checks invoice-view permission and tenant context; object-scope parity needs review before broadening exposure outside its existing cashier UI.
- UI orange/white contrast caveat remains PO-approved visual decision; no change to palette.

Stop after this bounded batch. No polling loops, automatic repair cycles, or unapproved merge/deploy. Validate the final tip and obtain PO preview feedback before subsequent feature work.
