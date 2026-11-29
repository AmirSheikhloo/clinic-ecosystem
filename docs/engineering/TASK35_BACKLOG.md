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
| T35-09 | Online booking review workspace | P1 | DONE | Dashboard filter + details `markOnlineReviewed` + toast deep-link | Keep failure alert honesty |
| T35-10 | Cashier shift close | P1 | BLOCKED | **B-CASHIER-SHIFT** no HTTP open/close | PO shift contract |
| T35-11 | Calendar overlap accessibility | P1 | DONE | DayTimeline lane aria + OverlapDialog conflict list a11y; `task35-timeline-overlap` | Soft-skip when no dense day |
| T35-12 | Global search completeness | P2 | DONE | Patients/services/resources/staff with FA type subtitles | Inventory closed for marathon |
| T35-13 | Audit workspace polish | P2 | DONE | target_type/operation soft-nav + FA labels | Keep UUID in tooltip only |
| T35-14 | Responsive overflow remaining | P2 | DONE | overflow e2e + mobile logout/desk | Spot-check only |
| T35-15 | Performance 10k+ | P2 | DONE | WS28 benches + TASK35_PERF_REPORT | Re-measure only if schema changes |

## Assumptions

1. Desk deep-link is the authorized waitlist booking path until convert API exists.
2. UI freeze preserved; no dashboard/drawer redesign.
3. Live payment providers remain disabled.
