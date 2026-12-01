# Task 36 — finance, patient courses and inventory refinement
Baseline eabf872 (M0/M1 green; 347 Python passes, 160 frontend, 122 Chromium; one Python skip). Bounded synthetic preview development; no official migration, production release, external payment integration or new architecture package.

## Finance batch
- Civil-day report presets (1/7/30 days ending on selected Jalali day), real backend range, gross receipts/refund amounts plus net, honest invoice-created-in-range label, independent invoice list, no tenant-wide summary request for patient-filter view.
- Exact range maximum and timezone-aware API bounds; tenant-wide totals now require ALL scope because safe scoped aggregation is not implemented. Restricted users may still use authorized invoice rows. No partial totals fabricated.
- Synchronous local mutation lock for direct receipt/post actions, retained idempotency, disabled controls and corrected pagination/error display. No change to payment ledger contracts.
- Tests: date helper and real browser report/API validation added. Exact-tip CI pending.
- Remaining: cashier shifts, live payment and insurer settlement, restricted finance projections, official migration and product acceptance.
