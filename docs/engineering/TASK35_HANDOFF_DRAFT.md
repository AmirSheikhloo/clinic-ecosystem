# Task 35 — Interim Handoff Draft (living document)

**Branch:** `cursor/d010-ops-contracts-validation-95a4`  
**PR:** https://github.com/AmirSheikhloo/clinic-ecosystem/pull/10  
**Baseline:** `06a3cac`  
**Tip at last draft update:** `c9da33b`

This draft is updated during the marathon. Final handoff replaces it when the session ends.

## Repository status (interim)

- Merge: not requested / not performed
- Deployment: none
- Working branch only; `main` and PR target untouched

## Completed / advanced this sprint (high level)

- r073: reschedule gates + online capacity honesty + finance draft-post + waitlist desk deeplink + correction panel e2e; scenarios **05/10 VERIFIED**; Task35 **57 PASS** (2026-11-29 11:53 UTC)
- r072: `task35-multi-service` + `task35-stale-version-ui`; scenarios **03/16/24/28 VERIFIED** (2026-11-29 11:50 UTC)
- r071: `task35-lifecycle-affordance` + `task35-finance-patient-isolation`; scenarios **08/09/17 VERIFIED**; Task35 **49 PASS** (2026-11-29 11:44 UTC)
- r070: access/waitlist `q` deeplink e2e; scenario **04 VERIFIED**; handoff next-steps refreshed; screenshots **117** (2026-11-29 11:42 UTC)
- r069: apply explore residuals — finance refund pre-disable/seed; dashboard online review busy+toast+hash; week/month a11y; audit FA/filters; ops submit titles + lot busy; access/waitlist `q` soft-nav; FA unknown fallbacks; `/ops` overflow (2026-11-29 11:35 UTC)
- r068: `task35-resource-create-scope` (ROOM|DEVICE only); lifecycle uses `dashboard-day-page-size-select`; Task35 **42 PASS** + lifecycle (2026-11-29 11:30 UTC)
- r067: DayTimeline/OverlapDialog a11y; finance VOIDED soft-nav e2e; hardened `appointment-lifecycle` dashboard search flake; local Task35 **41 PASS** + lifecycle (2026-11-29 11:28 UTC)
- r066: `task35-finance-refund` + `task35-lifecycle-sync`; scenarios **14/15 VERIFIED**, **25/26 deepened**; local Task35 **39 PASS** (2026-11-29 11:12 UTC)
- Waitlist management UI + desk booking deep-link (convert API still blocked)
- Finance workspace post/receipt/refund/adjust + drawer pay/post; repay blocked after refund
- Desk cashier: safe appointment bind; preview≡queued lines; unsaved-draft checkout block; continue-to-cashier
- Dashboard lifecycle fidelity; management metric cards keep real Links
- Mobile logout via shared LogoutButton; topbar overflow visible for NotificationBell
- Session reload after access mutations
- Appointment channel/pool **server** filters on management list (accurate totals); terminal rows read-only
- List status + service/resource filter writeback into appointments URL (including اتاق انتظار); list↔calendar filter alignment
- Eligibility list shows practitioner resource names
- Audit target column uses type label (UUID in tooltip only)
- Persian operator copy polish (waitlist, multi-cart, print history time, invoice “بدون شماره”)
- Extra FA error maps for management/dashboard filter codes
- CHECKED_IN label unified to «حضور ثبت‌شده»
- Reception queue/disabled-submit explanations; catalog requirements invalid-row hint
- Management channel/pool filters pushed into SQL before fetch-limit
- Soft-nav deep links: catalog `q`, appointments `view/date/status/open`, finance `patient`
- Audit operation + target filters + Persian labels for finance/waitlist/ops
- Phone Persian/Arabic digit normalization; insurance local-note honesty
- Day timeline Tehran “now” indicator
- Responsive: overflow-x clip; segmented wrap; pagination stack; drawer buttons
- Thermal print best-effort `POST /finance/print-jobs` for UUID invoices
- Invoice list balance enrichment batched (2 SQL)
- Notification inbox path/cache dedupe; focus trap; GlobalSearch activedescendant
- Persian enums for payment/identity/lot/financial status across workspaces
- Windows PowerShell preview instructions
- BFF allowlist for `notifications` + `courses`; courses health `schema_ready` fix
- Working-day workspace smoke 18/18 on disposable preview
- Restored `SqlTreatmentCourseStore.list_courses_for_patient` (profile courses no longer AttributeError)
- D01–D05: cashier patient-switch clear; list status sync; bulk eligibility; dossier remount; print FA
- Waitlist expire/reopen; course terminate/reassess; Persian operator enums
- Global search includes bookable resources with Persian type subtitles
- Appointment list “اتاق انتظار” quick filter → CHECKED_IN + today
- Finance workspace: busy-guard + adjustment Idempotency-Key; reset offset/selection on `?patient=`
- B-033: invoice/appointment balances include `financial_adjustments.patient_delta_irr`
- B-032: `/finance/receipts|refunds|adjustments` wrapped in `run_idempotent` (header or body key)
- U-001: opening finance closes appointment details (no nested Escape conflict)
- B-035: NotificationBell only when `can(APPOINTMENTS_LIST)`
- Desk: clear drafts + reset insurance on deep-link/register patient switch
- Ops inventory nav/list accepts VIEW|ADJUST; month preview opens details
- Appointment details: online review ack + `online_reviewed` projection
- Audit FA labels for payment_receipt / payment_refund / financial_adjustment
- Finance line display uses effective payable (incl. adjustment_delta)
- finance-quick / draft / discount idempotency; post UPDATE version race fix
- R-042: catalog `q` soft-nav writeback; Services/Resources admin initialQuery sync; Ops depts VIEW|MANAGE fetch; global search staff_kind FA; patients `?register=` sync; desk stage reset on patient switch; desk catalog reload on focus
- Explore leftovers (bc-852/f80): print status FA; governance/courses disabled titles; creatable resources ROOM|DEVICE only; drawer submit pre-disable + tone parity; billable formatCount; cashier-partial e2e
- Finance workspace partial `finance-pay-amount` + money-out approval parity with drawer; scenario 13 VERIFIED
- R-056–R-060: dashboard financial_status includes adjustments; print snapshot line adj parity; payment method FA; staff kind/status + catalog type soft-nav; Task35 **34 PASS**
- Waitlist create mutation persists after reload (`task35-waitlist-mutation`); Task35 **32 PASS**
- R-055: catalog services `status` URL soft-nav; scenarios 25/26 VERIFIED (`task35-dashboard-sync`); Task35 **31 PASS**
- R-053: audit `target_type`/`operation` URL soft-nav (Suspense boundary); finance adjust disabled titles; persistence reload e2e (finance/waitlist/patients/audit); Task35 Playwright **27 PASS**
- Soft-nav e2e for finance/waitlist status + patients `q`; Task35 Playwright batch **23 PASS**
- WS28: appointment SQL benches +1k/+10k/+100k (page_day_limit_50 ≤8.2 ms at 110k); preview nav + BFF API medians; `TASK35_PERF_REPORT.md`
- Screenshots **106** (dense + soft-nav states); scenario matrix 21–23 VERIFIED
- R-043: staff list `q` URL soft-nav writeback; expanded Persian error map for courses/inventory/correction/notifications
- Desk catalog focus reload throttled to 30s; access account search digit normalize
- Finance/waitlist `status` URL soft-nav
- Task35 Playwright deeplinks +2 (`?register=`, catalog `q`); local batch **20 PASS** on rebuilt panel
- patient_balance pages all POSTED invoices; invoice list projects service_id for scope
- Desk strips `?patient=` on clear; service deep-link clears when param removed
- Day GET rejects raw national_id/phone; FA maps for waitlist/finance codes
- Treatment courses list joins `service_name` for profile labels
- Bulk selection clears on list query change; eligibility counts + disabled titles
- Patient profile → `/appointments?view=list&patient=` with clearable banner
- Unrestricted scopes: management `count_calendar` + finance `count_invoices` true OFFSET totals
- Desk: clear draft/queued lines on patient switch/clear (R-001)
- List offset reset on patient deep-link; details dialog remount by id/mode; finance drawer selection reset
- Waitlist → desk deep-link carries `service=`; hide clinic-wide finance summary under `?patient=`
- Waitlist list returns `total` + FE pagination; preferred window create/display
- Ops eligibility exposes `available_mappings` for first-time practitioner links
- Inventory lots expose `last_write_off_movement_id` so return survives reload
- Online booking toasts carry actionable `href` deep-links
- Multi-cart unbound hint only when lines lack appointment binds
- Calendar GET honors `booking_channel` / `capacity_pool` (parity with list)
- Desk clear-patient also resets insurance + preferred practitioner UI state
- Operator-facing labels use Latin digits (CashierPanel % hint and related copy) for BETA-01B digit gate
- Desk: stamped appointmentId on booked lines; service/time change no longer drops binds; group book remaps cashier lines
- Finance: refundable uses server `refundable_irr`; drawer adjust accepts signed patient_delta
- Online toasts deep-link to dashboard `#dash-online`; waitlist search scoped honestly to current page
- Dashboard `#dash-online?open=<uuid>` opens appointment details; hash cleaned on close
- Notification bell routes ONLINE items to the same dashboard online surface
- Patient history offset resets on patient change; waitlist search resets pagination offset

## Current closure state

- Matrix: every non-blocked scenario is VERIFIED on tip.
- Remaining PARTIALs are strictly architectural/PO: **18** (`B-WAIT-CONVERT`) and **30** (`B-D09-10`).
- CI on current tip is still in flight as of 2026-11-29 11:54 UTC; prior M0/M1 runs on earlier tips were green after the lifecycle hardening.
- No merge, deploy, or migration was performed.

## Blockers (unchanged authority)

| ID | Topic |
|----|-------|
| B-D09-10 | Correction → CONFIRMED vs ACR D09-10 forward-only facts |
| B-WAIT-CONVERT | Dedicated waitlist convert API absent |
| B-CASHIER-SHIFT | Shift open/close/reconcile API absent |
| B-MIG | Unapproved schema migrations |

## Local verification (session update)

- Frontend unit: **137 PASS**
- Playwright Task35 batch + appointment-lifecycle: **45–47 PASS** on disposable preview (tip `7103e3b`+)
- WS28 dense benches + `TASK35_PERF_REPORT.md` already landed earlier in marathon
- Screenshots include `r066-*` / `r069-*` / `r073-*` under `/opt/cursor/artifacts/task35-screenshots`
- Explore P1/P2 honesty residuals applied (refund disable, online review hash, week/month a11y, audit FA, ops titles/busy, soft-nav `q`)

## Next unfinished workstreams

- Await CI green on tip; re-harden only if new BETA-01B flakes appear
- Scenarios still PARTIAL only by architecture: **18** (B-WAIT-CONVERT), **30** (B-D09-10). All other matrix rows VERIFIED on tip.
- Optional polish: print-job history list UI; shared notifications context beyond cache window
- Final PO handoff replaces this draft when marathon closes (no merge/deploy/migrations)

## Visual evidence (interim)

- Artifact dir: `/opt/cursor/artifacts/task35-screenshots` (index 122; r066/r069/r073 evidence)

## Windows preview (pointer)

See `TASK35_WINDOWS_PREVIEW.md` for PowerShell-safe fetch/checkout/preview commands.
