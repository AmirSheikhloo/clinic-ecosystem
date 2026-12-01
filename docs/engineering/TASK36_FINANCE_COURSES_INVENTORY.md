# Task 36 — finance, patient courses and inventory refinement
Baseline eabf872 (M0/M1 green; 347 Python passes, 160 frontend, 122 Chromium; one Python skip). Bounded synthetic preview development; no official migration, production release, external payment integration or new architecture package.

## Finance batch
- Civil-day report presets (1/7/30 days ending on selected Jalali day), real backend range, gross receipts/refund amounts plus net, honest invoice-created-in-range label, independent invoice list, no tenant-wide summary request for patient-filter view.
- Exact range maximum and timezone-aware API bounds; tenant-wide totals now require ALL scope because safe scoped aggregation is not implemented. Restricted users may still use authorized invoice rows. No partial totals fabricated.
- Synchronous local mutation lock for direct receipt/post actions, retained idempotency, disabled controls and corrected pagination/error display. No change to payment ledger contracts.
- Tests: date helper and real browser report/API validation added. Exact-tip CI pending.
- Remaining: cashier shifts, live payment and insurer settlement, restricted finance projections, official migration and product acceptance.

## Patient dossier and treatment courses batch
- Enforce immutable template policy on enrollment; reject inactive or cross-tenant patients before new enrollment. Preserve manually configured courses without a template and previously published versions. Existing prepaid prohibition unchanged.
- Distinguish course/template manage scope from read scope; UI filters lifecycle actions, adds status counts and allows termination from reassessment. Template fields locked on linked enrollment; explicit manual option retained.
- Dossier separates errors from empty records, links to full patient-filtered finance list, shows pinned notes first with Jalali timestamps, allows multiline bounded notes, serializes note/tag mutations and requires an explicit reason for retract. No note hard deletion.
- Browser regression extends real versioned template flow with policy mismatch and terminal filter assertions. Further visual acceptance and real PG tests pending exact-tip CI.
- Remaining: course completion selection and ambiguous active-course resolution, true reminder delivery, patient note relationship/scope parity, canonical patient merge and official migration. No claim these are completed.
