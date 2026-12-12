# Task 35 — Product Owner preview feedback: finance and appointment status

Status: SOURCE IMPLEMENTED for fixture, drawer and existing overlap acknowledgement fixes; CI pending. Product requirements captured separately below; no official contract ratification, migration, merge or deployment.

## Verified source defect

The previous demo seeder paired patients and services independently and linked invoices only when a candidate appointment happened to match both. This explains why completed demo appointments can have UNKNOWN financial status and no visible linked receipt. It does not prove any particular local database row was queried. The new planner prioritizes all eligible same-day appointments, one invoice per selected appointment, matches patient/service/practitioner by actual identifiers, uses catalog price, and retains standalone historical examples. Cancelled/no-show rows are not charged by this fixture plan. Existing disposable launcher creates a fresh PG15 container and seeds it; no deletion of unrelated DBs is needed. No invented receipts for existing real data.

## Source changes

- Correct demo appointment outcome timestamps (no future check-in, no-show or completed evidence from fixture buckets).
- Meaningful successful-empty finance drawer, no retry button for an empty success; preserve retry on actual request errors. Explicit unknown amount and absent visible receipt. Bidirectional appointment/finance navigation on both dashboard and appointments workspace.
- Drawer payment uses the selected invoice and line through existing receipt endpoint, not an appointment-wide quick action. Quick action no longer claims a new method when no balance exists and rejects cross-invoice allocation.
- Existing correction-to-confirmed endpoint already supports explicit exact conflict IDs. UI now presents its overlap confirmation dialogue and resubmits acknowledged IDs with a matching idempotency fingerprint. Does not bypass capacity or grant checks.
- Added fixture planner and browser regression coverage. Runtime evidence pending.

## PO requirements still requiring contract implementation

The PO explicitly wants staff-entered cash/POS/card transfer methods and correction of recorded payment method, without online bank API or mandatory tracking number. ACR-D0.11 §2.4 and B.4 reserve CARD_TO_CARD receipts for independently verified bank evidence, and the synthetic scope currently enables CASH/POS only. Do not fabricate bank references, set claims VERIFIED on staff assertion alone, or disguise card transfer as CASH/POS. Proposed separate staff-attested manual transfer class: record operator, amount, invoice allocation, timestamp, optional note/reference, explicit staff-reported (not bank-verified) provenance; append-only method correction preserves amount and allocation and changes only effective classification/reporting. Production/later provider settlement remains independent. Needs a narrow approved contract amendment and tests (not implementation in this batch).

The PO also explicitly wants an outcome selector for authorized corrections: completed, cancelled, no-show, and waiting only before the scheduled start. Ordinary terminal dashboard rows remain read-only; the correction action is separate. Current server supports only correction to CONFIRMED, including past corrections. A safe replacement must support direct terminal-to-terminal corrections without temporarily reclaiming capacity, preserve original attendance/service facts, require actual service evidence for completed outcome, require explicit correction reason and expected version, and define effective outcome versus historical facts for financial and course consumers. For waiting, enforce future-start boundary server-side and existing overlap acknowledgement. This is a proposed targeted amendment, not an approved change to D09-10. Do not silently hide unsupported options as if the feature were completed. Existing legacy correction path remains until replacement is approved.

Other unresolved: historical inactive line scope, general finance object-scope parity, refund and posted method correction, atomic waitlist conversion, shifts. No new package, official migration, live provider, merge or deployment.
