# Task 35 — Prioritized backlog (WS01)

Baseline tip: `06a3cac`. Updated as work proceeds.

| ID | Area | Sev | Status | Evidence | Fix |
|----|------|-----|--------|----------|-----|
| T35-01 | Waitlist UI incomplete vs API | P1 | DONE | WaitlistView read-only | Create/filter/cancel/desk-link |
| T35-02 | Waitlist→booking convert | P1 | BLOCKED | No convert HTTP command; CONVERTED terminal in DB only | PO contract |
| T35-03 | Finance workspace raw EN enums | P1 | DONE | FinanceView StatusBadge | financialStatusFa / invoiceLifecycleFa |
| T35-04 | Finance refund hardcoded 10k + first APPLY | P0 | DONE | FinanceView applyRefund | Amount + alloc select + reasons |
| T35-05 | Patient soft-nav contamination | P0 | DONE | PatientProfileView override | Clear on patientId change |
| T35-06 | ACR D09-10 vs correction | P0 | BLOCKED | transitions CORRECTION_TRANSITIONS | PO ratification |
| T35-07 | Appointments finance refresh | P0 | DONE@06a3cac | AppointmentsView | onChanged wired |
| T35-08 | Course templates stub | P2 | OUT OF SCOPE | CourseTemplatesStub | No new package |
| T35-09 | Online booking review workspace | P1 | OPEN | notifications / dashboard toasts | Complete review ack UX |
| T35-10 | Cashier shift close | P1 | OPEN | CashierPanel | Inspect contract |
| T35-11 | Calendar overlap accessibility | P1 | OPEN | calendar views | Dense layout |
| T35-12 | Global search completeness | P2 | OPEN | shell search | Inventory |
| T35-13 | Audit workspace polish | P2 | OPEN | audit feature | Labels/filters |
| T35-14 | Responsive overflow remaining | P2 | OPEN | e2e responsive | Viewport pass |
| T35-15 | Performance 10k+ | P2 | OPEN | demo profiles | Measure before optimize |

## Assumptions

1. Desk deep-link is the authorized waitlist booking path until convert API exists.
2. UI freeze preserved; no dashboard/drawer redesign.
3. Live payment providers remain disabled.
