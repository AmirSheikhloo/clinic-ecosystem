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
