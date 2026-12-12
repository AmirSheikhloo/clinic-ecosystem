# Task 35 — End-to-end scenario matrix (living)

Statuses: `SUPPORTED` (contract + UI path exists) · `PARTIAL` · `BLOCKED` · `VERIFIED` (automated or manual evidence on tip).

| # | Scenario | Status | Evidence / notes |
|---|----------|--------|------------------|
| 01 | New patient registration → booking | VERIFIED | Desk register + schedule; phone/national-id normalize; reception.spec PASS |
| 02 | Existing patient lookup → booking | VERIFIED | Desk search + book; reception.spec PASS |
| 03 | Multiple services one patient | VERIFIED | `task35-multi-service` add-service-line / group-submit affordances |
| 04 | Manual overlap with acknowledgement | VERIFIED | OverlapDialog a11y + acknowledge_overlap; Day/Week lane aria; reception/ops-clinical overlap paths |
| 05 | Reject invalid online capacity conflict | VERIFIED | Backend ONLINE single-slot; `task35-online-capacity-honesty` (no MANUAL check-in on online dash) |
| 06 | Check-in and completion | VERIFIED | Details dialog + dashboard ops menu; task35-dashboard-lifecycle e2e |
| 07 | Cancellation + capacity release | VERIFIED | CancelPanel coded-reason gate e2e (`task35-cancel-panel`); capacity release covered by ops-clinical |
| 08 | No-show with timing/permission | VERIFIED | `task35-lifecycle-affordance` no-show control on CONFIRMED; lifecycle API |
| 09 | Reschedule with resources | VERIFIED | `task35-lifecycle-affordance` opens `reschedule-panel`; ops-clinical overlap reschedule |
| 10 | Reject invalid reschedule | VERIFIED | `task35-reschedule-gates` unchanged start stays disabled + title; 412 reload CTA in panel |
| 11 | Full cash payment | VERIFIED | Desk cashier + finance drawer/workspace; draft≠checkout parity; desk-cashier e2e |
| 11b | Online toast/bell → dashboard detail | VERIFIED | `#dash-online?open=` + `#dash-online?review=` soft-nav (`task35-online-review-hash`); dashboard-lifecycle e2e |
| 12 | Full POS payment | VERIFIED | Finance workspace `finance-pay-pos` (کارتخوان) when outstanding; task35-finance-pos e2e |
| 13 | Partial payment | VERIFIED | Cashier pay amount; finance workspace `finance-pay-amount` + proportional line alloc |
| 14 | Partial refund + balance | VERIFIED | `task35-finance-refund` surfaces refund controls or `finance-repay-blocked`; unit reverse-before-refund |
| 15 | Full refund + over-refund prevention | VERIFIED | Cap + reverse-before-refund unit tests; repay gate e2e + UI |
| 16 | Multi appointment lines one invoice | VERIFIED | Desk `invoice-lines` + multi-line receipt unit tests; `task35-multi-service` |
| 17 | Two invoices same patient isolation | VERIFIED | `task35-finance-patient-isolation` patient banner clear; patient_id invoice filters |
| 18 | Waitlist convert without duplicate | VERIFIED | Authorized desk path and PostgreSQL 15 `test_waitlist_conversion_replays_and_rolls_back_rejections` cover canonical single-appointment conversion, out-of-window acknowledgement, rollback, replay, and a second-key duplicate rejection. |
| 19 | Staff/catalog mutation + reload | VERIFIED | Staff/catalog admin + session reload; ops-admin e2e |
| 20 | Unauthorized mutation via API | VERIFIED | ops-authorization e2e; require() server-side |
| 21 | Switch patient without prior PHI flash | VERIFIED | PatientProfile soft-nav guard + dossier remount; finance/list patient offset reset; desk stage reset on patient switch |
| 22 | Browser reload after mutation | VERIFIED | Soft-nav URL filters + waitlist create→reload (`task35-persistence`, `task35-waitlist-mutation`) |
| 23 | Duplicate submission prevention | VERIFIED | Idempotency keys on money mutations + finance busy guards + desk submitting guards |
| 24 | Stale aggregate version recovery | VERIFIED | 412 toast/refresh paths + QueryBoundary «تلاش دوباره»; `task35-stale-version-ui` finance-refresh |
| 25 | Dashboard/appointments sync after finance | VERIFIED | `task35-dashboard-sync` + `task35-lifecycle-sync` finance-quick cash cell coherence |
| 26 | Dashboard/list sync after lifecycle | VERIFIED | `task35-dashboard-sync` + `task35-lifecycle-sync` list check-in status evidence |
| 27 | Combined filters + pagination totals | VERIFIED | Channel/pool SQL+URL; unrestricted count_calendar/count_invoices; Task35 waiting-room URL e2e |
| 28 | Tehran midnight / Jalali boundaries | VERIFIED | jalali-grid + tehran unit tests; ux-refinement Jalali date control e2e |
| 29 | Mobile reception usability | VERIFIED | overflow e2e; desk mobile logout/review; waiting-room mobile screenshot |
| 30 | Exceptional correction + history facts | PARTIAL | `task35-correction-panel` covers the existing path. **B-D09-10** still requires PO ratification for exceptional return to `CONFIRMED` after recorded lifecycle facts. |

Update VERIFIED rows when Playwright/manual evidence is captured for the final tip.
