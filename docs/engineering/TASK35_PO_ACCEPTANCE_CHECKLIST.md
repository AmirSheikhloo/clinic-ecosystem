# Task 35 — Product Owner manual acceptance checklist

Prioritize visible workflows. Skip re-checking assertions already covered by automated suites unless a defect appears.

## Reception & patients

1. Login as receptionist; land on dashboard or desk with RTL Persian UI.
2. Search patient by national ID with Persian digits; results use Latin digits.
3. Search patient by phone with Persian digits; phone stays string with leading zero.
4. Register a new synthetic patient; selection persists for booking.
5. Book a single appointment with service + practitioner + time.
6. Acknowledge manual overlap when prompted; reject / cancel leaves no fabricated success.
7. Complete multi-service draft for one patient when supported.
8. Cashier cash payment for outstanding > 0; second pay disabled at zero balance.
9. POS payment path appears and records without claiming live card rails.
10. Multi-patient cart settles separately; lines bind to booked appointments when available.
11. Desk insurance note remains non-persisted (hint visible); register form does not duplicate unwired insurance.
12. Open waiting-room link (CHECKED_IN today) from desk description.

## Dashboard & appointments

13. Metric cards filter the day schedule; combined filters + search keep usable totals.
14. Check-in from dashboard ops menu for a CONFIRMED row.
15. Cancel from dashboard opens reason panel (not silent RECEPTION_DASHBOARD).
16. Online booking review failure does not toast success.
17. Appointment list channel/pool filters; terminal rows lack ordinary status actions.
18. Bulk cancel requires confirmation + coded reason.
19. Day calendar shows current-time indicator when viewing today.
20. Week/month highlight today; day/week/month soft-nav via `?view=` works without full remount loss.
21. Patient history “تقویم” opens appointment detail via `open=` deep link.

## Finance

22. Finance workspace lists invoices; status filter + pagination work.
23. Post a draft invoice when permitted.
24. Record CASH/POS receipt against outstanding lines.
25. Partial refund with reason; remaining refundable amount respected.
26. Appointment finance drawer shows patient/service labels (not primary UUIDs).
27. Patient profile “مالی” deep-link filters finance by patient and shows clear banner.

## Waitlist, catalog, staff, access, ops

28. Create waitlist entry; filter statuses; cancel entry; “book at desk” deep-link works.
29. Catalog search from global `?q=` survives soft navigation.
30. Staff list/search; deactivate does not erase historical appointments.
31. Role/permission change refreshes session permissions without full browser logout.
32. Ops: create department; set online closure; write-off then return last write-off.

## Audit, search, responsive

33. Audit target + operation filters return honest empty or filtered lists.
34. Global search `/` or Ctrl+K navigates to permitted hits only.
35. Notification bell uses in-app navigation (no full reload) for deep links.
36. At 390×844: desk and dashboard usable; no horizontal page scroll.
37. At 768×1024: drawers/dialogs remain reachable.
38. Tables may scroll horizontally inside their frame without shifting the page.

## Boundaries / blockers (verify honesty, not invent)

39. Waitlist has no silent “convert API” success — booking goes through desk.
40. Cashier shift open/close UI is absent (no fake shift close).
41. Status correction remains exceptional; historical arrival/service facts preserved.
42. Live card-to-card / external booking integrations remain disabled.

## Reload & consistency

43. After a successful mutation, browser reload shows persisted server state.
44. Switching patient profiles never briefly shows the previous patient’s private fields.
45. Dashboard and appointment list refresh after lifecycle/finance mutations from drawers.
