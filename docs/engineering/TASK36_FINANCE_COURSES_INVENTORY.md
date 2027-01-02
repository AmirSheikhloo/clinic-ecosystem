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

## Inventory batch
- Replace fixed one-unit demo buttons with searchable item/lot workspace, real status counts, 25-row pagination, stock-scale aware exact decimal input, mandatory operator reason, confirmation, retry key, and clear success/error. Expiry is derived from Tehran transaction day; available item total excludes expired lots. Quantity string fields avoid JS precision loss on reads.
- Preserve canonical signed ledger and Rank 8 item -> lot locking. API validates active item, lot state, stock balance, original movement and unreturned cap; keyed operations use existing transactional idempotency. Tenant-wide inventory requires unrestricted inventory scope because no department/service/provider mapping exists. Legacy unkeyed callers remain compatible.
- Correct previous invalid direct write-off return UI: deployed candidate trigger only permits RETURN against SALE/SERVICE_CONSUMPTION; expose most recent eligible original with unreturned balance, not a write-off. A paired corrective write-off return is explicitly blocked until ratified. No stock consumption, sale, or purchase receipt created from fictional clinical/financial facts.
- Remaining: full receipt/configuration/consumption workflows require their specific permissions and entitlement contract, FEFO service completion integration, linked quarantine returns selection, release/transfer, official migration, real user acceptance. Exact-tip CI pending.

## Validation expansion
- Fixed residual import/reference in parent ops view and disabled destructive confirmation until a reason is entered.
- Added real PG15 integration cases: restricted summary and invalid date range; immutable course policy and patient activity/tenant; append-only note history; scaled stock write-off with idempotent retry, expiry exclusion, invalid write-off return and quarantine preservation. Added browser tests for actual ledger write-off and note lifecycle.
- No actual successful execution of the new final-tip tests is claimed until CI is complete.
