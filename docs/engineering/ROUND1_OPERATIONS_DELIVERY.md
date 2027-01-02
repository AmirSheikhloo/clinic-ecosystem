# Round 1 internal clinic operations

## Runtime and evidence

The internal panel runs with synthetic data on the disposable ACR-D0.11 schema after `tp0007`. The official migration sequence and RLS policies are unchanged. Verify with the PostgreSQL 15 integration suite and the Playwright browser stack.

- Appointment scope uses department and service plus coverage of every allocated practitioner. Apply it before list, calendar, history, dashboard counts, and pagination. Details conceal out-of-scope appointments. Lifecycle commands require their own scope. Restricted overlaps conceal the conflict record and are resolved by selecting another slot while the cross-scope acknowledgement contract remains pending.
- Single reception bookings can attach an eligible department. Service and practitioner links are managed through the operations screen. The department snapshot, canonical booking and any waitlist conversion commit together. Historical records retain their existing department. Department status prevents new bookings while retaining booked appointments and history.
- The operations screen can attach an unused practitioner resource to an active staff profile. Scoped schedules and encounter history use the actual resource allocation. Full patient profiles require an explicit unrestricted profile grant. The panel links to the existing protected appointment actions.
- The management dashboard shows exact permitted department activity and current posted receivables from active lines, adjustments and allocations. Financial summaries support whole-department scopes. Provider/service-only grants do not authorize a complete departmental figure. The full performance export requires the existing tenant-wide report grant.
- `test_dashboard_department_scope_pg.py`, `test_cashier_shifts_pg.py`, `test_inventory_workflow_pg.py`, and `round1-department-booking.spec.ts` exercise the changed boundaries.

## Decisions and follow-up

- `SRC-10` still needs the source rows and approved calculation contract. Recorded insurer and referrer facts are read from the ledger.
- `B-D09-10` still needs ratification for exceptional return to `CONFIRMED` after recorded lifecycle facts. Existing terminal correction preserves those facts.
- General clinical dossier content, clinical course progress scoped to one practitioner or department, recurring working hours and their effects on booking, and cross-department group settlement require confirmed product rules or source evidence. Department booking is available through the single-appointment workflow. Group booking remains atomic with the scope facts available on that command.
- The CSV and browser print view use the synthetic ledger. Acceptance with the clinic's Windows printer remains open. `B-MIG` is a separate production migration approval and deployment dependency.
