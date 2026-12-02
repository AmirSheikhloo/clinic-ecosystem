# Round 3 internal operations checkpoint

Baseline `810c12ce6c97cb62b78a0f851f43c1b499e985da`, PR #10. The executable schema in this round is restricted to the disposable tenant-plane preview after TP0007. Formal migration identifiers still require approval.

## Practitioner share contract

Section 50, clauses 715–724, and the Round 3 product decisions govern this feature. For an eligible performed service, freeze the effective, latest version of the service-specific practitioner rule, or its default if no enabled service rule exists. A zero service rule overrides the default. Rule validity starts when the version is recorded. Legacy unversioned financial entries retain their original facts.

Take gross price G, eligible discount D and patient payable P from the linked service line. For ordinary lines with G and P positive and P = G - D:

| Rule | Discount affects the practitioner | Clinic funds the discount |
| --- | --- | --- |
| Percentage in basis points B | round((G - D) × B / 10000) | round(G × B / 10000) |
| Fixed whole-IRR amount F | round(F × (G - D) / G) | F |

Use integer IRR and exact intermediates. Each nonnegative round is to the nearest IRR, with halves up. The full contractual amount E is computed first. At any source event, C is net allocation to the service line, including prepayments allocated to that line and subtracting relevant reversals. The cumulative recognized share is round(E × min(max(C, 0), P) / P). Append only the difference from the previous recognized amount. There is no separate per-installment rounding. The clinic-funded excess over payable must be explicitly distinguishable from collections. The ordinary ceiling for a single rule is the original eligible gross.

The disposable ledger applies to newly performed appointments with active practitioner mappings, ordinary discounts, and one canonical posted charge. Prepayments become eligible upon performance. Later receipt allocation and reversal write signed events in the same transaction. Each event points to the immutable source allocation or, for the initial basis, the service or posting correlation. A refund consumes the corresponding reversal once; the refund keeps its own operator, shift and method evidence in the payment ledger. Historical invoices, rule versions, performed facts and previously recorded share allocations are preserved. The report dates new amounts by the realization or reversal event. Existing allocations retain their original report date and adjustment cutoff.

The single-beneficiary clinic-funded deficit is reported separately in the ledger. Ordinary multiple-beneficiary amounts must fit the original gross, the payable, and the collected ceiling after rounding. Allocation of a multi-beneficiary subsidy or an indivisible rounding remainder, zero-payable services, unsupported price components, competing posted charges and retroactive changes to a frozen posted base require a financial review. The SQL rejects those transactions as a unit. Courses that already use a performed appointment and its charge inherit the same identity; any separate course-charge model requires a verified link. Earlier performance is preserved without backfilling an invented rule or monetary snapshot.

## Delivery state

The first change added versioned discount policies and exact percentage and fixed previews. Existing configuration versions use `AFFECTS_SHARE` on upgrade. The API records each policy edit as a separate version. PostgreSQL 15 tested persistence, active rule precedence and historical versions. Frontend and Chromium tested both policies.

The second change connects realization to actual performance, receipt allocations, reversals and the authorized recorded-share report. Four PostgreSQL 15 cases exercise percentage and fixed rates under both discount policies, advance collections, full collection, historical changes, partial and full refunds, report reconciliation and idempotent retries. Chromium verified an 8,000,000 IRR prepayment, a 3,000,000 IRR share on performance, a 750,000 IRR reversal and the 2,250,000 IRR total in the report and CSV after a 2,000,000 IRR refund. Local regression has 372 backend/PG passes and one existing demo-load skip, 168 frontend passes, and a successful build, typecheck and lint. Full Chromium regression and CI are tracked independently. Dedicated transaction drill, expanded financial report fields, clinical collaboration, notes, dashboard closure and final stabilization are open.

## Shared clinical course

The third change adds append-only membership versions and a course manager UI. A manager with course scope can assign, confer shared-note access, or revoke a mapped practitioner. An explicitly assigned clinician still needs a scoped appointment for the same patient and service. Active membership exposes course totals, remaining sessions and follow-up, and allows recording the first performed session. Existing courses retain their previous related-session behavior until explicit membership history exists. Revocation then closes that course even if the clinician has prior performed sessions.

The shared-note control requires clinical permission and an active course grant for sharing. A receiving member needs the same grade of grant and a related encounter in the note's original department. Private notes stay with their author. Directory, scheduling and financial access remain separate. PostgreSQL 15 verified the projection and revocation with two practitioners and a private-versus-shared note. Chromium exercised manager assignment, first session and shared-note entry. Its synthetic finance resource is distinct from the clinical test resource to keep full-suite execution reproducible.

## Appointment notes

The appointment detail drawer supports typed operational notes and opt-in inclusion in the appointment note report. Reading needs scoped appointment detail permission. Adding needs scoped scheduling permission. The author with that permission or an authorized outcome corrector can append a reasoned retraction. The calendar and list expose only a presence marker, and only to a caller allowed to see the appointment details. The current report omits retracted entries. Clinical notes remain in their separate clinical workspace.

PostgreSQL verified idempotence, a denied calendar-only reader, report inclusion, removal of the marker after retraction, and retention of both history rows. Chromium verified persistence, the day calendar marker, CSV output and rendering of the RTL browser print document. The previous checkpoint's full Chromium suite passed 139 tests. After adding notes, local Backend and PG passed 374 tests with one existing demo-load skip. The production-style preview build, TypeScript and ESLint succeeded.

An isolated native PostgreSQL 15 restore rehearsal validated the custom archive TOC, a transactionally restored clean database on a second instance, equal counts in 15 relations, scoped invoice visibility and protected history privileges. The demo contained 10,500 appointments, 2,000 invoices, 2,173 service records and 50 stock movements. Further rehearsal with populated new note, team and share tables is pending. This exercise does not cover live restore or the physical Windows environment.

## Practitioner dashboard and preview rehearsal

The practitioner dashboard lists active assigned courses only when an independently scoped appointment anchors access to that patient and service. It shows the completed and planned counts and the Jalali next-visit suggestion. PostgreSQL verified the dashboard projection before and after assignment revocation. Chromium verified that a first recorded session appeared on the dashboard.

The populated backup test ran the real browser flows for clinical collaboration, appointment notes and practitioner shares before dumping. A 4,197,224-byte custom archive restored successfully into an empty database on a second PostgreSQL 15 instance. All 15 row counts matched, including 2,001 invoices, 2,175 performed records, 50 stock movements, one course and session, one appointment note, two clinical notes and two realization events. Invoice access returned zero rows for missing and unrelated tenant contexts, and history mutation privileges remained disabled.

A separate PostgreSQL 15 database used the exact Round 2 `810c12c` preview provisioner and synthetic data before applying the Round 3 preview extension twice. The original rule and its version survived with the new default, tenant isolation remained forced, and appointment count, billed amount, receipts, clinical and stock facts stayed unchanged. Earlier services did not gain new earnings. Formal migration identifiers and production release approval remain open.

## Financial notes

The invoice detail workspace records terms at the invoice level or links a note to an actual same-invoice discount, refund, allocation, financial adjustment or realized-share reversal. The existing invoice view and adjustment scopes apply across the whole invoice. Notes on share adjustments additionally require practitioner-share report authority. Retractions are appended with the operator and a reason. The opt-in report path excludes retracted and unapproved items.

PostgreSQL 15 rejected foreign-invoice and mismatched source references, verified report selection and retained the original note after retraction. Chromium selected a share reversal from the actual ledger after a partial refund and saved the related explanation. Local synthetic API sampling on the demo dataset used five warm requests per endpoint. Median times were 135 ms for login, 165 ms for a calendar day, 7 ms for the patient directory, 10 ms for patient search, 4 ms for patient detail, 12 ms for the daily financial report, 5 ms for inventory items and 10 ms for paged inventory lots. The local disposable stack reached readiness in 11.89 seconds. These are isolated observations with uncontrolled host load.

## Financial event evidence and remaining acceptance

The share report can open the movements forming the total. The event view identifies the allocation or performed/posting source, its date, the independent performance date, the frozen rule version and validity date, tariff, discount, payable, allocated cash after reversals, contractual share, recognized share, adjustment and clinic funding or remainder. Manager and personal views use independent permissions. Each export labels its current page. Historical allocations keep their original report behavior.

PostgreSQL 15 verified the event projection against the aggregate report for all four price/discount cases. Concurrent 1 IRR receipts for a 3 IRR charge generated exactly one IRR of share over the three allocations. The zero-payable case rejected completion and preserved the original checked-in status with no performed record. Chromium displayed the actual 2,250,000 IRR net reversal, version and source, then attached a scoped financial note. Build, TypeScript, ESLint, 168 frontend tests, and 377 backend/PG tests passed locally, with the established demo-load skip. The populated 4,202,592-byte backup restored successfully into a clean instance with all 16 relation counts matching, including the financial note.

The remaining acceptance includes the independent patient-credit application and nonappointment course-charge scenarios, all cross-role combinations, multi-beneficiary subsidy and odd-IRR policy edges, unified full-range export, exceptional appointment compensation without an approved append-only source, the historical SRC-10 and referrer formulas, formal migration numbering, and Windows and printer acceptance. The disposable backup and upgrade exercises preserve tenant isolation and ordinary history; the production release process remains subject to its own gates.

## Full-range exports and beneficiary boundaries

The summary and movement reports now offer complete CSV downloads for their authorized date and entity filters. A single database statement builds the snapshot independently of the visible page and its offset. The export accepts up to 10,000 rows and rejects broader results with a narrower-filter prompt. Printed documents keep the current page clearly labeled.

PostgreSQL verified exports with a one-row display limit, ordinary simultaneous beneficiaries under the distributable ceiling, and a clinic-funded case where 80 IRR in patient collection carries 90 IRR of share and a distinct 10 IRR clinic obligation. Chromium reconciled both the page CSV and the full-range CSV to the adjustment and its originating operation. Open higher-order cases include simultaneous several-beneficiary subsidies, policy for excess combined rounding, standalone credit and course-charge flows, and full-range printed pagination.

## Clinical note reporting and retraction

Clinical authors can opt a note into the scoped clinical report. CSV and printed output use the same permission-filtered projection and omit notes without consent and retracted notes. The author can retract a note with a reason while the original encounter and any shared-course grant remain in scope. Retractions use their own append-only relation and audit event. The original note text and follow-up are retained in storage. The author can see the retraction date and reason. Other assigned practitioners lose access to the withdrawn note, including through the report.

PostgreSQL 15 verified report visibility for an authorized second practitioner, denied retraction by that practitioner, recorded the author's retraction, retained the source text and verified that the note disappeared from the other practitioner's report. Chromium verified that the clinical CSV includes the authorized opted-in note, excludes a private note without consent, and updates the form after retraction. On the final source, local Backend and PG passed 379 tests with one existing demo-load skip. The panel build, TypeScript, ESLint and all 168 frontend tests passed locally.
