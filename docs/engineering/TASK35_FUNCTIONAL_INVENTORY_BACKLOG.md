# Task 35 — Functional inventory backlog (UI ↔ backend)

**Repo tip inventoried:** `06a3cac` (`cursor/d010-ops-contracts-validation-95a4`)  
**Method:** Cross-walk of `beta-panel/app` routes + `NAV_ITEMS`, `beta-panel/features/*`, and `src/clinic_ecosystem/presentation/http/*`. Items are **observed** gaps (wired UI without API, backend without UI, permission/nav mismatch, silent failure, broken deep-link), not speculative product ideas.  
**Out of authorized scope (noted, not backloged as build work):** live payment gateways, prepaid course entitlements, shared multi-beneficiary settlement (`FEATURE_FLAGS.multiPatientSharedSettlement === false`).

## Route / nav map (baseline)

| UI route | Nav (`permissions.ts`) | Primary feature |
|----------|------------------------|-----------------|
| `/dashboard` | always | `DashboardView` |
| `/desk` | schedule \| patientsSearch | `DeskView` |
| `/appointments` | appointmentsList | `AppointmentsView` |
| `/waitlist` | waitlistView \| waitlistManage | `WaitlistView` |
| `/finance` | invoiceView \| summary | `FinanceView` |
| `/patients`, `/patients/[id]` | search \| register | directory / `PatientProfileView` |
| `/catalog`, `/catalog/manage` | read/manage (manage **not** in sidebar) | `CatalogView` / `CatalogAdminView` |
| `/ops` | departmentsView \| eligibilityManage \| inventoryView \| coursesView | `OpsConfigView` |
| `/staff` | staffView | `StaffView` |
| `/access` | accounts \| roles \| governance | `AccessView` |
| `/audit` | auditView | `AuditView` |
| `/preferences` | always (local) | `PreferencesView` |

## Prioritized backlog

| ID | Area | Severity | Status | Evidence | Suggested fix scope |
|----|------|----------|--------|----------|---------------------|
| T35-01 | Finance drawer — `pay` intent | P0 | DONE | `AppointmentFinanceDrawer.tsx:35` declares `intent?: "view"\|"refund"\|"pay"`; only `refund` is honored (`:126–128`); no receipt/post UI. Dashboard popover can open detail with pay intent type. | Wire `intent==="pay"` to `POST /api/v1/dashboard/appointments/{id}/finance-quick` (CASH/POS) or `/finance/receipts` + refresh (`onChanged`). |
| T35-02 | Finance workspace — receive/post | P0 | DONE | `FinanceView.tsx` adjusts/refunds only (`:98–151`); never calls `POST /finance/receipts`, `/invoices/draft`, `/invoices/{id}/post`. Backend: `finance.py:594–756`. | Add authorized post/pay actions on selected invoice (reuse desk-checkout or receipts API); keep live gateway off. |
| T35-03 | Desk insurance — never persisted | P0 | PARTIAL | Desk `insuranceCode` state (`DeskView.tsx:78,243–255`); cart stores it (`multi-patient-cart.ts:7`); register POST body omits insurance (`useDeskPatients.ts:234–242`); no insurance HTTP route. Catalog is local (`insurance-catalog.ts:10–21`). | Persist on patient/appointment when schema exists, or hide/disable control until API; stop implying coverage. |
| T35-04 | Billable items tab — display only | P0 | DONE | Loads `GET /ops/billable-items` (`DeskView.tsx:92`); `BookingForm.tsx:188–214` lists prices with **no** add-to-invoice action; checkout lines are services only (`CashierPanel.tsx:106–114`). | Add line builder → desk-checkout `ITEM` lines (or hide tab until charge path exists). |
| T35-05 | Multi-patient cart checkout | P0 | DONE | `MultiPatientCartPanel.tsx:66–72` always sends `appointment_id: null` + `charge_without_service_reason`, ignoring booked appointments; insurance unused. | Map cart lines to appointment IDs like `CashierPanel.appointmentIdForLine`; fail closed if booking missing. |
| T35-06 | Course enroll UI | P0 | DONE | Empty state claims enroll “به‌زودی” (`PatientCoursesPanel.tsx:93–96`) while `POST /api/v1/courses/enroll` exists (`treatment_courses.py:116–139`). Templates read-only (`CourseTemplatesStub.tsx`). | Enroll form on dossier/ops (template + sessions + interval) calling enroll; gate with `COURSES_MANAGE`. |
| T35-07 | Course session completion UI | P0 | BLOCKED | Complete API requires `service_record_id`; panel has no service-record surface yet. | Need appointment/service-record projection before dossier complete button. |
| T35-08 | Waitlist create | P0 | DONE | UI only lists `OPEN` + PATCH contact (`WaitlistView.tsx:38,53–70`). `POST /waitlist/entries` exists (`waitlist.py:94–127`). | Add-entry form (patient, service, priority, notes) on waitlist and/or desk. |
| T35-09 | Waitlist status coverage | P1 | DONE | PATCH supports `OPEN\|CONTACTED\|CANCELLED\|EXPIRED` (`waitlist.py:40`); UI only `CONTACTED` and only queries `status=OPEN` (`WaitlistView.tsx:38,57–63`). Contacted rows vanish after refresh. | Status filter + cancel/expire/reopen actions; keep OPEN default. |
| T35-10 | Nav vs page: waitlistManage-only | P1 | DONE | Nav `anyOf: [waitlistView, waitlistManage]` (`permissions.ts:82`); page requires `waitlistView` (`WaitlistView.tsx:36–49`) → manage-only users see nav then AccessDenied. | Align gate: allow manage **or** view on page; or remove manage from nav anyOf. |
| T35-11 | Ops create mutations | P0 | PARTIAL | Ops UI is read lists + lot write-off/quarantine (`OpsConfigView.tsx:83–185`). Backend also has `POST /ops/departments`, `/eligibility`, `/online-closures`, `/inventory/return` (`ops_management.py:88,172,250,354`). | Minimal create forms per permission; wire return for write-offs that need reverse. |
| T35-12 | Online closures UI | P1 | DONE | `POST /ops/online-closures` + `ONLINE_CLOSURE_MANAGE` (`ops_management.py:250`; `permissions.ts:51`) — no UI; nav `/ops` omits this permission (`permissions.ts:86`). | Closures section on `/ops`; add permission to nav anyOf. |
| T35-13 | Cashier shifts | P1 | missing | Permission `CASHIER_SHIFT_MANAGE` (`permissions.ts:52`); table seeded (`persist_ops.py` / schema) but **no** HTTP shift open/close routes under `presentation/http/`. Finance uses `open_shift` internally (`overview.py:614`). | Decide: expose shift API + desk UI, or drop/hide permission until API exists. |
| T35-14 | Print jobs not server-persisted | P1 | disconnected | UI `printJobs.ts` / `PrintActions.tsx` simulate locally; never call `POST /finance/print-jobs` or `GET …/print-jobs` (`finance.py:474–560`). Snapshots via GET are used. | After print, POST job record; list history on reprint UI. |
| T35-15 | Dashboard online review errors | P1 | DONE | `TodaySchedule.tsx:97–102` `markReviewed` ignores `!result.ok` and still calls `onMutated`. | Surface toast/alert on failure; refresh only on success. |
| T35-16 | Dashboard “انجام نشد” → wrong mode | P1 | DONE | `OpsStatusMenu` opens `outcome` (`OpsStatusMenu.tsx:111–114`); `TodaySchedule.tsx:315` collapses non-reschedule to `"view"`; dialog has no `outcome`/`cancel` initial mode (`AppointmentDetailsDialog.tsx:27,53`). User lands on view, not no-show. | Pass/open `no-show` (or cancel) panel from dashboard; extend `initialMode`. |
| T35-17 | Dashboard cancel skips cancel reasons | P1 | DONE | Menu cancel posts `{ reason: "RECEPTION_DASHBOARD" }` (`OpsStatusMenu.tsx:86–94`); detail `CancelPanel` requires reason codes (`CancelPanel.tsx:26–41`, `finance-reasons`). | Route dashboard cancel through CancelPanel, or accept coded reason in menu. |
| T35-18 | Dashboard missing check-in | P1 | DONE | Check-in only in details dialog (`AppointmentDetailsDialog.tsx:207–210`); `OpsStatusMenu` has complete/cancel/reschedule only. Reception waiting-room flow expects check-in. | Add check-in action when `CONFIRMED` + permission (or deep-link to dialog mode). |
| T35-19 | Bulk ops: group deep-link dead | P1 | DONE | `BulkAppointmentOps.tsx:68–72` navigates `?view=list&group=…`; `AppointmentsView`/`AppointmentListView` never read `group`; management API has no group filter (`appointment_admin.py`). | Remove control **or** add `group_id` query to management API + list. |
| T35-20 | Bulk cancel/no-show without reasons | P2 | DONE | Bulk cancel reason `BULK_CANCEL` (`BulkAppointmentOps.tsx:54`); no confirmation of terminal eligibility/version freshness beyond If-Match. | Confirm dialog + optional reason; skip non-eligible rows client-side using status. |
| T35-21 | FinanceView refund/adjust UX | P1 | DONE | Refund hard-capped `min(amount, 10_000)` (`FinanceView.tsx:138`); adjust always uses `lines[0]` (`:106–107`) — wrong line risk. | Line picker + amount field (mirror AppointmentFinanceDrawer). |
| T35-22 | Orphan `FinanceDrawer.tsx` | P2 | DONE | Legacy drawer still in tree (`FinanceDrawer.tsx:64`); **no imports**; lacks parent `onChanged`. Live path is `AppointmentFinanceDrawer`. | Delete or redirect exports to AppointmentFinanceDrawer to avoid dual contracts. |
| T35-23 | Orphan `InvoicePreview.tsx` | P2 | DONE | `InvoicePreview.tsx` unused; desk uses `CashierPanel`. | Remove or re-home as presentational child of CashierPanel. |
| T35-24 | Nav: departmentsManage / coursesManage | P2 | DONE | Ops nav anyOf uses `departmentsView` not `departmentsManage` (`permissions.ts:86`); manage-only roles may lose nav. Courses manage reachable only via profile panel. | Include manage codes in nav anyOf where page supports mutations. |
| T35-25 | `/catalog/manage` off sidebar | P2 | partial | Manage linked from catalog header (`CatalogView.tsx:49–52`) and management quick-actions (`quick-actions.ts:42`); not in `NAV_ITEMS`. Direct URL works. | Optional nav child or keep as intentional drill-in (document). |
| T35-26 | Patient register insurance control | P1 | DONE | `PatientQuickRegister` insurance select (`:122–136`) optional callback; `DeskView` does not pass `insuranceCode`/`onInsuranceCodeChange` (`DeskView.tsx:256–276`); API omit. | Wire desk state **and** backend field, or remove select from register form. |
| T35-27 | Preferred practitioner filter only | P2 | partial | Combobox filters services / toggles resource locally (`BookingForm.tsx:217–230`); not a distinct API field on schedule. | Accept as UI filter **or** persist preferred resource preference. |
| T35-28 | Synthetic reminders health | P2 | DONE | `GET /courses/health/synthetic-reminders` (`treatment_courses.py:246`) unused in ops UI. | Ops health strip (read-only; no live SMS claim). |
| T35-29 | Inventory return path | P1 | DONE | `POST /ops/inventory/return` (`ops_management.py:354`); UI write-off/quarantine only (`OpsConfigView.tsx:134–180`). | Return action needing original movement id after write-off. |
| T35-30 | Appointment finance: draft→post | P1 | DONE | Drawer can discount DRAFT (`AppointmentFinanceDrawer.tsx:202–219`) but cannot post invoice or record receipt; desk-checkout is separate. | Post + pay controls when `financeInvoicePost` / `financeReceiptRecord`. |
| T35-31 | Waiting room vs waitlist naming | P2 | partial | Desk link filters `CHECKED_IN` list (`DeskView.tsx:164–170`) — correct for physical room; `/waitlist` is future queue. Copy OK; no dedicated `GET …/waiting-room` UI (API exists in `appointments.py` / `appointment_admin.py`). | Optional waiting-room workspace consuming waiting-room endpoint; avoid merging with waitlist. |
| T35-32 | Notification deep_link hard nav | P2 | DONE | `NotificationBell.tsx:85` uses `window.location.href = item.deep_link` (full reload). | `router.push` for in-app paths; keep mark-read. |
| T35-33 | Global search kinds incomplete | P2 | partial | `/api/v1/search` hits typed as patient\|staff\|service only (`search-links.ts:1–17`); resources/appointments not deep-linked despite catalog/resources APIs. Staff `?q=` binds (`StaffView.tsx:33–35`). | Extend search kinds + hrefs when overview search returns them; else document intentional limit. |
| T35-34 | Historical entry refresh gap | P2 | DONE | Historical save reloads hist query (`AppointmentDetailsDialog.tsx:328–338`) but does not call `onChanged` for parent lists. | Call `onChanged` after successful historical POST if lists show late-entry markers. |
| T35-35 | Desk → appointments after book | P2 | partial | Booking success stays on desk (`useDeskSubmit`); no automatic waiting-room/list refresh elsewhere until navigation. | Optional “open in list” CTA with `onChanged` pattern / query invalidation. |
| T35-36 | Access/governance vs object scopes | P2 | partial | `scope_access.py` helpers exist; beta panel has no UI to edit role_permission_scopes. ACR notes application cutover incomplete. | Out of panel scope unless PO opens D09-08; track as backend/governance. |
| T35-37 | Status correction contract | P1 | partial | UI + `POST …/correct-status` wired (`AppointmentDetailsDialog.tsx:106–124`); ACR D09-10 still PO-blocked (`TASK35_SPRINT_TRACKER` B-D09-10). | Do not expand until PO ratification; keep exceptional path as-is. |
| T35-38 | Finance quick REFUND via API | P2 | disconnected | Backend `finance-quick` supports `REFUND` (`overview.py:518–667`); UI routes refund to drawer (`FinanceStatusPopover.tsx:180–190`) — intentional. Quick REFUND unused. | Keep drawer-only **or** document; avoid dual UX. |
| T35-39 | Pay-per-session stub flags | P2 | stub | `payPerSession.ts` always `prepaidEntitlementEnabled: false`; backend rejects prepaid (`treatment_courses.py:121–125`). | Leave fail-closed; do not expose redemption UI. |
| T35-40 | Upcoming appointments endpoint | P2 | missing | `GET /appointments/upcoming` (`appointment_admin.py:251`) unused; dashboard uses `/dashboard/day` + metrics. | Optional; prefer dashboard day unless list needs dedicated upcoming feed. |

| T35-41 | Notifications BFF allowlist | P0 | DONE | `NotificationBell` called `/api/v1/notifications` but `PROXY_ROOTS` omitted `notifications`/`courses` → 404 Unknown resource; FE fields mismatched API (`is_read`/`notification_kind`). | Allowlist roots; map response; unread_count + deep_link; Escape closes panel. |

## Highest-leverage next slices (suggested WS order)

1. **Finance continuity (T35-01, T35-02, T35-21, T35-30)** — pay intent + workspace receive/post + line-accurate adjust/refund.  
2. **Reception truthfulness (T35-03, T35-04, T35-05, T35-26)** — insurance/billable/cart must not look live while disconnected.  
3. **Courses + waitlist create (T35-06–T35-10)** — APIs already present.  
4. **Ops mutations + closures (T35-11, T35-12, T35-29)** — match HTTP surface.  
5. **Dashboard lifecycle fidelity (T35-15–T35-18)** — review errors, outcome mode, check-in, cancel reasons.  
6. **Cleanup (T35-19, T35-22, T35-23, T35-14)** — dead links, orphan modules, print-job persistence.

## Explicit non-gaps (working)

- Appointment lifecycle from details dialog (check-in/complete/no-show/cancel/reschedule) ↔ appointment_admin routes.  
- Desk manual + group booking ↔ `POST /appointments`, `/appointments/group` with overlap ack.  
- Desk cashier ↔ `POST /finance/desk-checkout` with idempotency.  
- Dashboard finance quick CASH/POS ↔ `finance-quick` + `onChanged` refresh.  
- Staff / access / audit / catalog admin CRUD broadly wired.  
- Preferences local-only by design.
