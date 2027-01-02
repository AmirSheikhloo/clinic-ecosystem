# Round 4 internal clinic operations checkpoint

Baseline: `a913ba3a57fe37c7fb52e5b1fcdcb8e19f4cdcd3`, PR #10. Work uses synthetic data and the disposable PostgreSQL 15 operations schema.

## Note search and complete report output

Appointment, clinical and invoice workspaces search the text of notes inside the existing appointment, encounter or invoice permission boundary. Search is a literal, case-insensitive substring. Retracted text is excluded from search even for callers authorized to review the retained history. Each report continues to include only opted-in, accessible and current notes. Clinical team membership and the separate finance-share note permission still apply. The UI shows pages of 25, and complete print and CSV outputs reload all matching authorized notes together. Oversize exports above 2,000 notes require a narrower search.

Recorded-share summaries and movement details can print every row of their authorized server-side export. The print document repeats headers across pages and isolates signed amounts left-to-right. The page-level CSV and print actions are still available. Larger ranges respect the existing 10,000-row cap.

Three targeted PostgreSQL 15 cases passed, covering note search permission, retraction, membership, pagination and full export. Three Chromium scenarios passed for the appointment search and clinical workspace and share/CSV/print reconciliation. The compiled panel passed TypeScript, ESLint and all 168 frontend unit tests.

## Verified patient credit and zero-payable services

Specification clauses 708–711 govern allocation of a verified prepayment without a second receipt. The invoice workspace lists available credit sources within the caller's invoice and allocation department scopes. The operator selects one original receipt, one active posted line, and an exact IRR amount. The existing allocation ledger, receipt guard, financial audit and practitioner-share transaction process the application. Available credit subtracts net allocations and actual refunds. The preview presents only verified receipts with an existing attributable patient. A manual, unverified transfer remains outside this credit action.

The PostgreSQL 15 regression verified that a 15,000 IRR receipt left 10,000 IRR unapplied, a 4,000 IRR pre-performance application realized 1,000 IRR once after performance, and competing 4,000 IRR applications could consume only one remaining balance. No new receipt was issued. Chromium applied 2,000 IRR from the original receipt through the financial workspace and verified the net outstanding amount.

A zero-tariff service with no share and a fully discounted service with an effective zero share can complete. At a positive contractual share and zero payable, realization stays blocked until a policy establishes the independently funded event. This preserves the historical rate and ordinary share ceiling. PostgreSQL 15 tested both percentage and fixed discount-affected terms, a zero-rule free service, rollback of the unsupported subsidy, installment rounding, history and ordinary refunds. All 12 target finance cases passed.

## Performed services and receivable age

The finance workspace now includes a performed-service cohort anchored to immutable service records and the chosen Tehran period. Poster, staff, service and department facts come from the applicable source records. New preview performance captures the assigned practitioner mappings on the existing service-record relation in the same transaction. Earlier records without recorded attributions are shown as unattributed unless their frozen share terms supply a practitioner. Each performed service appears once and invoice facts are aggregated once, even with multiple practitioners. An ambiguous indirect charge link does not attach a charge to multiple services. Historical draft-era share facts are displayed separately from realized earnings. The report uses invoice and refund events as of the period cutoff, shows clinic funding and clinic remainder as distinct amounts, and opens source invoices under their existing view authorization. Full CSV and print use the same authorized range.

Receivables reuse the posted patient-balance projection used by the dashboard. Age runs from the posted date to the selected Tehran civil day. Posted charges, patient-side adjustments, and allocation reversals are included through that cutoff. The report identifies the invoice's posting department, includes mixed-department invoices only within a full-document grant, and does not infer a contractual due date. Financially settled invoices are excluded. Both read reports and exports use the same authorization.

Fifteen targeted PostgreSQL 15 cases passed, including performed services with and without a share, a refund, net share, aging, complete exports and scoped departments. Chromium reconciled the newly performed entry, opened its actual invoice and displayed receivables. Build, TypeScript and ESLint passed.

## Atomic multi-allocation refunds

A posted invoice now accepts one cash or manually recorded transfer refund operation for two or more original allocations. The existing per-line scope, actual method, reason, shift and ledger checks apply to every selected allocation. Their reverse allocations and refund rows commit atomically. The operation retains each original receipt and invoice-line identity and records a separate audit event for each money-out fact. The invoice, linked appointment resources and receipt guards are locked in deterministic order across competing refund requests. POS retains the existing individual refund workflow.

PostgreSQL 15 verified a full rollback when the second allocation was invalid, duplicate selection rejection, safe replay, and concurrent batches competing for the same refundable amount. All 13 targeted share and refund cases passed. Chromium applied existing credit from one receipt, recorded a second payment for a second line, and registered a 1,000 IRR refund against each original allocation in one operation. The resulting posted balance and both refund entries matched the ledger.

## Correction preview, receivable warning and access evidence

The authorized correction preview now reports the presence of original allocations, actual refunds and financial adjustments in addition to the prior operational facts. The finance fact flags require the existing tenant-wide invoice-view authority. The preview checks current capacity for a return to the bookable state and reports a conflict without disclosing the other appointment. Confirming still revalidates capacity and requires the established overlap acknowledgement where applicable.

The implemented transition matrix is: CHECKED_IN to CONFIRMED or NO_SHOW, COMPLETED to CONFIRMED, CANCELLED or NO_SHOW, CANCELLED to CONFIRMED, COMPLETED or NO_SHOW, and NO_SHOW to CONFIRMED, COMPLETED or CANCELLED. Confirmation requires future time and available or explicitly acknowledged capacity. NO_SHOW requires elapsed start. Completion attests an actual service and preserves existing facts. Associated clinical, course, stock and financial facts are subject to the existing reconciliation guard. No compensation for an incorrectly posted performance is inferred from a status change. Cash refunds use the independent financial workflow.

The dashboard now reports the posted balance aged 30 civil days or more within its authorized finance scope. This is the age of the posted patient obligation. No contractual due date has been assigned.

PostgreSQL 15 verified seven targeted cases for corrections, scope, reporting and concurrent membership/reception work, plus eight distinct role rows covering owner, manager, deputy, receptionist, clinician, finance, inventory and a department-scoped custom user. Concurrent receptionists competed for a real resource, only one gained the booking, its retry returned the same appointment, and the original appointment's correction preview detected the occupied capacity. Concurrent revocation of a course member created only one new membership version. Three targeted Chromium scenarios passed for the appointment correction, financial dashboard and inventory regression.

## Receivables query plan

On the disposable 2,000-invoice dataset, PostgreSQL 15 EXPLAIN ANALYZE revealed a repeated aggregate and document join with 2,000 inner loops. Indexed per-document aggregates now look up active lines, adjustments and allocations using the existing tenant/invoice indexes. The original and revised query plans took 808.413 ms and 12.953 ms in isolated runs. The median of five warm HTTP report requests changed from 677.2 ms to 22.5 ms. Date, scope and integer-IRR reconciliation were retested in three targeted PostgreSQL 15 cases. No index migration was needed.
