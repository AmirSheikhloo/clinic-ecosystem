# Task 35 — Extended Autonomous Product Completion Marathon

**Branch:** `cursor/d010-ops-contracts-validation-95a4`  
**PR:** https://github.com/AmirSheikhloo/clinic-ecosystem/pull/10  
**Baseline tip at sprint start:** `06a3cac8661eafa75f4711ae3e9f469bbcfd1d39`  
**Last updated:** 2026-11-29 · tip `68604b2` (soft-nav e2e 23 PASS; WS28 benches)
**Inventory artifact:** [`TASK35_FUNCTIONAL_INVENTORY_BACKLOG.md`](./TASK35_FUNCTIONAL_INVENTORY_BACKLOG.md)

## States

`NOT STARTED` · `IN PROGRESS` · `IMPLEMENTED` · `TESTED` · `VERIFIED` · `PARTIALLY COMPLETED` · `BLOCKED` · `OUT OF AUTHORIZED SCOPE`

## Workstream ledger

| ID | Scope | Status | Notes | SHA |
|----|-------|--------|-------|-----|
| WS01 | Repository reconciliation + inventory | IMPLEMENTED | Tip reconciled; ~40-item backlog published | |
| WS02 | Operational dashboard | IMPLEMENTED | Check-in, outcome hint, cancel→CancelPanel, review errors | |
| WS03 | Reception desk | TESTED | Stage resets on patient switch; catalog reloads on window focus/visibility | |
| WS04 | Patient registration / identification | TESTED | `?register=` soft-nav sync + URL writeback; phone/national-id validation | |
| WS05 | Patient management / profile | TESTED | Soft-nav guard; history→open appointment; finance+appointments patient deep-links; courses `service_name` | |
| WS06 | Appointment list | TESTED | Channel/pool SQL+URL; patient filter deep-link; unrestricted count_calendar totals; bulk clear+hint | |
| WS07 | Calendar (D/W/M) | TESTED | Soft-nav sync; day now-indicator; channel/pool filters apply to calendar API | |
| WS08 | Appointment lifecycle | TESTED | Bulk cancel confirm; lifecycle e2e PASS on preview | 7472a8b |
| WS09 | Exceptional status correction | PARTIALLY COMPLETED | ACR D09-10 blocker remains | 06a3cac |
| WS10 | Waiting list | TESTED | Pagination+total; preferred window; desk service deep-link; list VIEW\|MANAGE; convert API BLOCKED | a435562 |
| WS11 | Online booking ops | TESTED | Review ack; toast/bell → `#dash-online?open=`; dialog opens from hash; online closures | |
| WS12 | Invoice / billable services | PARTIALLY COMPLETED | Post from finance workspace; billable tab read-only | |
| WS13 | Payments / receipts | TESTED | Receipts/refunds/adjustments `run_idempotent`; FE Idempotency-Key header | |
| WS14 | Discounts / adjustments / refunds | TESTED | Payable includes `financial_adjustments.patient_delta`; repay gates | |
| WS15 | Cashier / shifts | BLOCKED | No approved shift open/close API in existing contracts | |
| WS16 | Finance workspace / reports | IMPLEMENTED | Patient deep-link filter+offset reset; busy guards; unrestricted count_invoices; refund/adjust UX | |
| WS17 | Finance drawer comprehension | TESTED | Nested details close before finance drawer; repay after refund blocked | |
| WS18 | Staff / practitioners | TESTED | Staff `q` URL soft-nav writeback; digit-normalize; form trim | 1e3eec6 |
| WS19 | Roles / access / session | TESTED | Session reload; ops-authorization Playwright PASS on preview | b7841bd |
| WS20 | Service catalog | TESTED | Catalog/admin `q` soft-nav writeback; ServicesAdmin+ResourcesAdmin initialQuery sync | |
| WS21 | Rooms / devices / resources | PARTIALLY COMPLETED | Optional ROOM/DEVICE | 06a3cac |
| WS22 | Operational configuration | TESTED | Depts fetch VIEW\|MANAGE; eligibility mappings; inventory return; closures | |
| WS23 | Global search / notifications / nav | TESTED | staff_kind Persian subtitles; bell gate; BFF allowlist; deep-links | |
| WS24 | Reporting / audit | IMPLEMENTED | Audit waitlist.created/updated FA; VOIDED status; expandedId clear on filter | a435562 |
| WS25 | Design system / a11y | IMPLEMENTED | Expanded FA error map (courses/inventory/correction); Persian enums | 1e3eec6 |
| WS26 | Responsive layouts | TESTED | overflow-x clip; topbar account overflow visible; segmented wrap; pagination stack; drawer buttons | |
| WS27 | API / mutation consistency | IMPLEMENTED | Money mutations idempotent; adjustment-aware balances; FE headers | |
| WS28 | Performance / large data | TESTED | SQL bench +1k/+10k/+100k; preview nav + BFF API medians; report `TASK35_PERF_REPORT.md` | 68604b2 |
| WS29 | Windows preview / demo DX | IMPLEMENTED | PowerShell preview instructions documented | |
| WS30 | Acceptance / evidence / handoff | IN PROGRESS | Task35 e2e **23 PASS**; screenshots **106**; scenario matrix updated | 68604b2 |

## Material assumptions

1. Continue only on existing PR #10 branch; no new architecture packages.
2. Preserve UI freeze from `f3a8633` / `25be7a6` and subsequent approved refinements.
3. ACR D09-10 vs status-correction remains an unresolved Product Owner decision — do not ratify.
4. Live payment providers stay disabled.
5. Rooms/devices remain optional unless service contract requires them.
6. Waitlist→appointment conversion uses desk deep-link until a dedicated convert API exists.

## Known blockers

| ID | Topic | Evidence | Decision needed |
|----|-------|----------|-----------------|
| B-D09-10 | Correction returning to CONFIRMED vs forward-only lifecycle facts | ACR D09-10; `transitions.py` CORRECTION_TRANSITIONS | PO ratification of exceptional correction contract |
| B-MIG | Unapproved schema migrations | Task authorization | Separate PO approval before any migration |
| B-WAIT-CONVERT | Waitlist→appointment conversion API absent | `waitlist.py` statuses; DB `CONVERTED` terminal | Dedicated convert command + capacity checks |
| B-CASHIER-SHIFT | Cashier shift open/close/reconcile API absent | No shift routes under finance/cashier HTTP | Approved shift contract before UI |

## Checkpoint log

| Time (UTC) | SHA | Summary |
|------------|-----|---------|
| sprint-start | 06a3cac | Reconciled; CI previously green |
| checkpoint-1 | 10f65fd | Waitlist management UI, finance reasons/caps, patient contamination guard |
| checkpoint-2 | aad33b0 | Dashboard check-in/outcome/cancel fidelity; online review errors; notify SPA nav; remove dead group link |
| checkpoint-3 | 6fc69c7 | Finance drawer CASH/POS pay; course enroll UI |
| checkpoint-4 | dc530ba | Historical onChanged; billable/cart truthfulness; ops department create |
| checkpoint-5 | edc4f2b | Orphan drawer cleanup; audit filters |
| checkpoint-6 | 8a7d5c7 | Finance workspace post + multi-line receipt pay |
| checkpoint-7 | ac0d857 | Online closures form on ops config |
| checkpoint-8 | 31a4c71 | Task 35 e2e dashboard/waitlist expansion |
| checkpoint-9 | eb25dec | Multi-line receipt allocation unit tests |
| checkpoint-10 | 9843804 | Session reload after access mutations |
| checkpoint-11 | 6c23133 | Finance drawer draft→post |

| checkpoint-12 | c44ce32 | Channel filters + catalog/access polish; FE unit 109 |

| checkpoint-13 | cce29c5 | Deep-links + audit operation filter; FE unit 113 |

| checkpoint-14 | dc8d21e | Phone digit normalization on desk + FE unit 116 |

| checkpoint-15 | e9f14be | Responsive overflow-x clip + expanded overflow e2e paths |

| checkpoint-16 | e6eb637 | Day timeline now-indicator |

| checkpoint-17 | 4db90cc | Multi-patient cart binds appointment ids; FE unit 120 |

| checkpoint-18 | beeefc5 | Bulk cancel confirm; 83 screenshots artifact |

| checkpoint-19 | 5152a23 | Inventory return; PO checklist; perf medians; 83 screenshots |

| checkpoint-20 | 77df3c4 | Focused Playwright PASS on rebuilt preview; overflow PASS |

| checkpoint-21 | a33dd19 | Cross-workspace Persian digit normalize for search inputs |

| checkpoint-22 | 9769bf1 | Audit details expander; digit normalize across search surfaces |

| checkpoint-23 | b7841bd | ops-admin + ops-authorization Playwright 7 PASS on preview |

| checkpoint-24 | 41dbb8e | BFF notifications+courses; courses schema_ready; notification unread/deep_link; Escape |

| checkpoint-25 | c8b41b8 | desk-open-list; finance invoice labels; Collapsible a11y; 87 screenshots |

| checkpoint-26 | 7b6872a | Eligibility upsert form; cashier disabled hints |

| checkpoint-27 | de67456 | ops eligibility e2e PASS on preview |
| checkpoint-28 | 71900c4 | Management metric Links; mobile logout; cashier preview≡submit; repay gate; responsive CSS |
| checkpoint-29 | 0e9e923 | Server print-job persist (UUID invoices); insurance local-note on register; FE unit 122 |
| checkpoint-30 | 3c00065 | Persian enums; notify focus trap; search a11y; invoice balance batch; FE unit 123; py 206/1s |
| checkpoint-31 | c65c521 | Notification inbox path/cache dedupe (bell + online toasts) |
| checkpoint-32 | cf8de00..7d6143d | Error-code FA map; paymentMethodFa reuse; tip for e2e |
| checkpoint-33 | 14b1949 | Task35 Playwright focused suites PASS on disposable preview |
| checkpoint-34 | f95b719 | Desk cashier hint + mobile logout e2e (+2) |
| checkpoint-35 | cd3353c | Fix BETA-01B reception gate: booked-* lines excluded from queuedCount; reception.spec 2 PASS local |
| checkpoint-36 | 7496f0f | Docs tip; CI M0+M1+BETA-01B green (72 e2e) after reception fix |
| checkpoint-37 | 09aa405 | Fix `list_courses_for_patient`; global search resources; waiting-room list filter |

| checkpoint-38 | 0b38044 | waiting-room/courses e2e 2 PASS; Task35 batch 11 PASS |
| checkpoint-39 | 62cd4a5 | Patient dossier invoice financialStatusFa + empty state |
| checkpoint-40 | 65e9c33 | D01–D05 cashier/list/bulk/dossier/print FA |
| checkpoint-41 | fc52025 | Waitlist expire/reopen + Persian empty copy |
| checkpoint-42 | 7c5b283..b9a672c | Course terminate/reassess; Persian billing_mode; e2e 9 PASS |
| checkpoint-43 | 2f0c51e..a00fc55 | Explore D01–D12 closed; list status URL sync; print history; dossier JSON label |
| checkpoint-44 | e0a5c17 | Waitlist/multi-cart FA; print Tehran time; waiting-room URL e2e |
| checkpoint-45 | 46e721e | Management GET booking_channel/capacity_pool; FE list uses server filters |
| checkpoint-46 | 953cb78 | Eligibility list joins practitioner resource names |
| checkpoint-47 | 46e721e..9b5629a | Management channel/pool API + SQL filters |
| checkpoint-48 | f64d07e | List channel/pool URL soft-nav + e2e |
| checkpoint-49 | a978193 | Unify CHECKED_IN FA label «حضور ثبت‌شده» |
| checkpoint-50 | a46389d..560ab2c | Reception/catalog/waitlist disabled-submit explanations |
| checkpoint-51 | 560ab2c | Local Task35 Playwright batch 13 PASS |
| checkpoint-52 | 10b8b5f | Explore residuals: finance busy/offset; courses service_name; bulk clear; patient appt deep-link; count_calendar/count_invoices |
| checkpoint-53 | 4edf93c | Inventory closed residuals; Task35 Playwright batch **14 PASS** on rebuilt panel |
| checkpoint-54 | 9be38b5 | Clear-all filters also clears patient deep-link; reception.spec 2 PASS on rebuilt panel |
| checkpoint-55 | ef01355 | R-001 desk draft clear on patient switch; R-002/003/005/010 soft-nav contamination |
| checkpoint-56 | bdefd7d | R-004 waitlist total/pagination; R-006 available_mappings; R-007 lot write-off id; R-008 toast href; R-009 multi-cart hint; R-011 preferred window; R-012 calendar channel/pool |
| checkpoint-57 | 857b34d | Latin digits in operator labels (CashierPanel % hint) — BETA-01B assertNoNonLatinDigits |
| checkpoint-58 | d71b340 | R-013/014 desk binds + group cashier remap; R-015 refundable_irr; R-016 print snapshot; R-017 waitlist search honesty; R-018 signed adjust; R-019 toast→dashboard online; R-020 preferred practitioner copy |
| checkpoint-59 | fcb9193 | Docs tip; CI M0+M1+BETA-01B SUCCESS; local Task35 e2e 14 PASS on fresh stack |
| checkpoint-60 | 71c3cd7 | R-021 hash open dialog; R-022 bell/toast dashboard online; R-023 history offset; R-024 waitlist search offset; Task35 e2e 15 PASS |
| checkpoint-61 | a435562 | R-027 afterCheckoutCleared; stage gates; insurance/VOIDED/no_show FA; finance UX; waitlist VIEW\|MANAGE; FE 134; e2e 15 PASS |
| checkpoint-62 | 25c3a0c | R-032 booking-bind clear + finance FA codes; Task35 e2e 16 PASS |
| checkpoint-63 | 24392e1 | EXPIRED_HOLD terminal ops; screenshots 91 (desk stage-3 + finance VOIDED) |
| checkpoint-64 | 56c3a29 | CancelPanel scenario-07 e2e; py unit 211+1s; screenshots 91 |
| checkpoint-65 | ce937a6 | Refund-aware balances; repay gates; desk stage-3 queued lines; depts VIEW|MANAGE; e2e 18 PASS |
| checkpoint-66 | ced2ef7 | Docs tip for refund-aware batch |
| checkpoint-67 | 8f0ec2d | B-033 adjustments in payable; B-032 money idempotency; U-001 nested drawer; B-035 bell gate |
| checkpoint-68 | 9286954 | Invoice line `adjustment_delta_irr` for receipt alloc parity; FE unit 135 |
| checkpoint-69 | e476b1e | Desk deep-link draft/insurance isolation; inventory VIEW\|ADJUST; month open; online review in details; audit FA targets |
| checkpoint-70 | 7137851 | finance-quick/draft/discount idempotency; post version race; patient_balance paging; invoice service_id scope; desk URL sync |
| checkpoint-71 | 8acb81a | R-042: catalog q soft-nav; depts VIEW\|MANAGE; staff_kind FA; patients register sync; desk stage+catalog refresh |
| checkpoint-72 | 1e3eec6 | R-043: staff q URL writeback; remaining course/inventory/notification FA codes |
| checkpoint-73 | 10ebbe8 | Desk catalog focus throttle; access account search digit normalize |
| checkpoint-74 | 9925bbf | Deeplink e2e +2 (patients register, catalog q); Task35 batch **20 PASS** |
| checkpoint-75 | 10d750b | Finance/waitlist status URL soft-nav |
| checkpoint-76 | 85fab04 | R-043–R-052: balance count, dossier POSTED, catalog tab, patients q, courses VIEW|MANAGE, print/desk titles, specialist FA |
| checkpoint-77 | 68604b2 | Soft-nav status/q e2e (+3); patient_balance COUNT unit guard; Task35 e2e **23 PASS** |
| checkpoint-78 | 68604b2 | WS28 benches 1k/10k/100k; perf report; screenshots 106; softnav+dense shots |
| checkpoint-79 | f5e5aa7 | R-053: audit target_type/operation soft-nav + Suspense; persistence e2e (4); finance adjust disabled titles; Task35 **27 PASS** |
| checkpoint-80 | 2c646e5 | R-055 services status soft-nav; scenarios 25/26 VERIFIED via dashboard-sync e2e; Task35 **31 PASS** |
| checkpoint-81 | 1b49588 | Waitlist create→reload mutation e2e; Task35 **32 PASS** |
| checkpoint-82 | 2cbadea | R-056–R-060: adjustment-aware dash finance filter; print line adj; payment FA; staff/catalog soft-nav; Task35 **34 PASS** |
| checkpoint-83 | 89b06f8 | Access tab soft-nav; finance detail QueryBoundary + 404 clear; Task35 **34 PASS** |
| checkpoint-84 | 149254a | Finance partial pay amount + money-out approval gates; scenario 13 VERIFIED; Task35 **34 PASS** |
| checkpoint-85 | a8526e0 | Explore leftovers: print JOB_STATUS FA; governance/courses titles; ROOM/DEVICE-only create; drawer submit gates + tone; billable formatCount; cashier-partial e2e; Task35 **36 PASS** |

| checkpoint-86 | 1b89b07 | r066: finance-refund + lifecycle-sync e2e; scenarios 14/15 VERIFIED; Task35 **39 PASS** |

| checkpoint-87 | 5182470 | r067: overlap a11y + VOIDED soft-nav; harden appointment-lifecycle flake; Task35 **41** + lifecycle PASS |

| checkpoint-88 | d3343f4 | r068: resource create ROOM|DEVICE e2e; lifecycle page-size select fix; Task35 **42 PASS** + lifecycle |

| checkpoint-89 | 7103e3b | r069: explore P1/P2 residuals — refund disable, online review hash/toast, week/month a11y, audit FA/filters, ops titles/busy, soft-nav q |

| checkpoint-90 | ec66af9 | r070: access/waitlist q deeplinks; scenario 04 VERIFIED; handoff polish; screenshots 117 |

| checkpoint-91 | 917d1d1 | r071: lifecycle affordance + finance patient isolation e2e; scenarios 08/09/17 VERIFIED; Task35 **49 PASS** |

| checkpoint-92 | b4cfe9d | r072: multi-service + stale-version e2e; scenarios 03/16/24/28 VERIFIED |

| checkpoint-93 | pending | r073: scenarios 05/10 VERIFIED; draft-post/waitlist-desk/correction e2e; Task35 **57 PASS** |

## Residual follow-ups (non-blocking for tip)

Last local Task35 batch: **57 PASS** (2026-11-29 11:53 UTC) — scenarios 05/10 VERIFIED; 18/30 PARTIAL evidence deepened.

Still open only by architecture / PO:
- **B-D09-10** exceptional correction decision
- **B-WAIT-CONVERT** waitlist convert API
- **B-CASHIER-SHIFT** cashier shift ledger
- **B-MIG** unapproved migrations

Do not merge / deploy / run migrations from this marathon.
