# Clinic Ecosystem — Living Product Owner Handbook Register

**Revision:** H0.3 — 2026-12-06
**Purpose:** Durable source register for the future comprehensive Persian, illustrated Product Owner handbook and later staff training. This is a working register, not a completed user manual or release acceptance.
**Implementation reference:** PR #10, observed implementation SHA `3f0c313c401b689f3b90f84a48f438a5b9c94768`.
**Authority:** `docs/FINAL_MASTER_SPECIFICATION_v3.0.1_FINAL.txt` and explicitly approved amendments. Product decisions below are owner-approved directions, not assertions that architecture amendments, SQL, migrations or tests have been completed.
**Scope:** Internal clinic operations only. No production deployment, payroll, patient application, messaging, or SaaS Control Plane expansion.
**Maintenance:** ChatGPT maintains this register directly in GitHub during product discussions, without consuming Work quota. When a requirement, behavior, navigation path or acceptance finding changes, append a dated entry and update the affected sections. Preserve superseded decisions and distinguish APPROVED DIRECTION, PROPOSED, REPORTED IMPLEMENTED/TESTED, VERIFIED SOURCE, and BLOCKED. Do not infer implementation from approval. At final handoff, Work must read this register, inspect the final repository and running panel, verify every path and permission, and produce the complete Persian visual handbook. No automatic unattended updates are promised.

## 1. Owner-approved product decision register (2026-12-06)

| ID | Approved direction | Implementation / evidence status |
|---|---|---|
| PO-D01 | Preserve historical agreed charges. Authorized historical invoice reconstruction requires contemporaneous evidence, provenance, actor, reason, and original service/patient/appointment links. Never substitute today's tariff or invent prior receipts. Link actual existing verified payment rather than duplicate it. | APPROVED DIRECTION; historical positive workflow still BLOCKED in referenced build. Future invoice creation reported tested. |
| PO-D02 | Preserve percentage and fixed shares and two discount policies. If discount is borne by clinic, a positive frozen contractual share survives a 100% discount and becomes an independent clinic-funded obligation at verified eligible performance, with linked reversals and report dates. No fictitious patient receipt, allocation or practitioner payout. If discount affects share, reduce the fixed amount proportionally to net/gross and percentage share on net; zero payable gives zero where gross is positive. | APPROVED DIRECTION; positive share at zero payable requires compatible event contract and tests. Existing ordinary formulas source-confirmed in Round 3 checkpoint. |
| PO-D03 | Independent beneficiary shares; explicit service basis for genuinely shared service, frozen terms, approved aggregate ceiling and clinic-funded limit, exact IRR residual handling. Do not change ordinary independent-service commissions. Prefer proportional distribution and largest-remainder assignment with a stable tie break where a shared residual exists; never silently reduce a contractual share. | APPROVED DIRECTION; exact contract/cap and residual event rules require source-grounded specification and review. Ordinary multi-beneficiary cases reported tested. |
| PO-D04 | Distinguish clinical course from financial package. Support per-session billing and independently identifiable package sales, even before booking. Preserve price and eligible session terms, avoid duplicate charges/receipts, recognize practitioner share only for actually performed and validly settled sessions. Unused value is not automatically refundable. | APPROVED DIRECTION; independent charge identity, allocation, cancellation/refund terms and accounting contract remain open. |
| PO-D05 | Authorized routine corrections without per-action manager approval; complex correction in a focused page with evidence-based compensating records for service/course/stock/share/finance. No automatic refund or stock return solely from status change, no erasure of original facts. | APPROVED DIRECTION; routine correction reported tested, exceptional compensation remains BLOCKED/PARTIAL. |
| PO-D06 | Preserve role plus permission model, department/tenant scope, server authorization and RLS; complete applicable grant combinations and allowed/denied direct API tests. | APPROVED DIRECTION; remaining combinations require tests. |
| PO-D07 | Formally defer historical SRC-10/report requirements from first internal acceptance only through approved scope amendment; do not mark them verified. Retain informational referral-source recording/analytics where approved, but do not activate medical referral compensation without verified legal and contractual basis. Insurance stays informational; no price/share impact. | APPROVED DIRECTION; SRC-10 source and referral contract remain BLOCKED; no claim of scope amendment or legal clearance. |
| PO-D08 | Complete transfer of detailed accounting to dedicated invoice page, with quick drawer retaining essential actionable amounts, warnings and recent relevant transactions; preserve authorized access and same-tab return context. | APPROVED DIRECTION; partial in referenced build. |

### 1.1 Existing share calculation contract (source: ROUND3_OPERATIONS_CHECKPOINT.md)

For ordinary positive gross G, eligible discount D, and patient payable P = G - D:
- Percentage with discount effect: rate × P; without discount effect: rate × G.
- Fixed amount F with discount effect: round(F × P/G); without discount effect: F.
- Exact IRR, cumulative recognition on eligible performed and allocated amounts; append deltas, not per-installment rounding. Preserve original rule version and report date; refunds/compensations use linked signed events. Do not change existing rounding in supported ordinary workflows without approved amendment.
- P=0 with positive contractual share is a separate approved product direction, not division by zero. Determine performance recognition, reversals, reporting and idempotency in a compatible amendment before executable implementation.
- Clinic-funded share means an obligation/calculation, not proof of actual payout. For partially funded cases distinguish discount impact on share from actual subsidy required beyond eligible patient funding.

### 1.2 Practitioner-requested free service exception (APPROVED DIRECTION, implementation pending)

Owner asks whether a practitioner can sponsor ten free sessions by changing the discount policy and returning it afterward. Recommended: never toggle a clinic-wide setting to implement a local exception. Keep clinic default; allow authorized, reasoned service-line-specific override when recording a discount, with default inherited / clinic-funded / discount affects share choices. If a provider requests it, record that request and applicable consent/reference; avoid exposing authority to change clinic-wide policy. Freeze effective policy and scope in the relevant service facts. Do not retroactively change finalized historical shares; use authorized adjustments. Prefer individual scoped overrides initially; no campaign/quota engine unless separately approved. Report baseline policy, effective policy, reason, requester/actor, original share, discount-adjusted share, recognized amount, clinic funding, reversals and dates. For shared services, do not change other beneficiaries' terms without authority. Exact override permission and point of freezing must be settled by approved contract.

## 2. Product-wide pragmatic controls

Owner explicitly asks to avoid over-engineering rare situations when professional products use clear warnings and assign legitimate operational judgment to authorized users. Use the minimum appropriate control:
1. Information: rate/price changes apply prospectively; historical records stay unchanged.
2. Warning + acknowledgment: allowed overlap or another permitted business choice; explain exact consequences before proceeding.
3. Confirmation + reason/audit: important authorized changes, documented historical price reconstruction, corrections with actual effects. No unnecessary repeated manager approval when existing permissions suffice.
4. Hard guard: unauthorized access, tenant/department violations, duplicate money effects, invalid allocations/refunds, fabricated facts, destructive history rewrite, invalid inventory amounts. Warnings cannot substitute for security, financial consistency or mandatory contract gates.

Examples: warn about future bookings before deactivating a practitioner, only allow safe resolution; show clinic-funded amount before 100% discount; explain refund vs discount vs correction; avoid generic popups or alert fatigue. Use inline feedback for contextual messages, focused confirmation for significant choices. Capture actor, time, affected record and reason where required. Do not use warnings to waive actual system defects.

References for design comparison (not authoritative implementation contracts):
- https://quickbooks.intuit.com/learn-support/en-global/help-article/close-books/close-books-quickbooks-online/L59LelyPM_ROW_en
- https://developer.apple.com/design/human-interface-guidelines/alerts
- https://help.cliniko.com/en/articles/1023924-view-the-log-of-changes-to-an-appointment
- https://help.cliniko.com/en/articles/2635865-view-the-log-of-changes-to-invoices-and-payments
- https://help.cliniko.com/en/articles/9492754-reschedule-an-appointment
- https://jane.app/guide/discounts-and-price-adjustments
- https://jane.app/guide/compensation-report
- https://jane.app/guide/understanding-package-membership-compensation

## 3. Persistent UI and localization rules

- Persian RTL, English digits, Jalali dates, Tehran civil time, Toman in UI and exact IRR storage/API; label exports explicitly.
- Tooltips for brief contextual explanations; popovers for quick choices; modals for short focused confirmation; drawers for quick contextual workflows; dedicated existing pages/tabs for complex accounting, reconciliation, reports, history and compensation. No unnecessary nested overlays or new sidebar items.
- Equal comparable button/control heights, aligned labels/icons/badges, balanced card rows, centered pagination, consistent spacing, readable semantic contrast, no duplicate icons, no unnecessary nested cards, no clipped footer, motion tokens with reduced-motion support.
- Financial badge: one compact badge, warning icon only for meaningful explanation; no duplicate outside icon; hover/focus/touch explanation and full badge outline on hover/menu open. Preserve operational outcome icon.
- Notes: red dot means visible active note exists (not unread), recent notes and creation in drawer; full scoped history/search/report/print on dedicated page; withdrawal via overflow menu with reason. Never disclose hidden note existence.
- No independent patient attendance/check-in tracking, buttons, timestamps, counters or hidden prerequisite. Preserve actual old facts for compatibility. Direct completion records real service and linked effects; nonperformed outcome remains distinct from attendance tracking. OPS-01 reported verified at reference SHA.
- Insurance is informational only. No patient price, discount or practitioner share change from insurance status.
- Session default 15 minutes genuine inactivity; dedicated preview configuration 30 minutes; max 12 hours, short-lived rotating access credential, actual activity only. Explicit logout/revocation; multiple tabs. Reported tested; physical Windows remains open. Browser without Web Locks or lost refresh response may require reauthentication.
- Synthetic preview only; compact profile (72 patients, 12 practitioners, 10 staff, 24 services, 5 sections, 16 stock items, 6 rooms, 4 devices at reference build). No real patient records or passwords in handbook.

## 4. Workflow inventory and navigation ledger

The following initial entries are sourced from the reported acceptance guide and checkpoint at the reference build, or explicitly marked proposed. Routes and Persian labels must be verified against the final application before illustrated handbook generation. Example amounts are illustrative or labeled acceptance cases, not live clinic data.

| ID | Task / role | Navigation / operation | Conditions, effect, exceptions | Status / acceptance reference |
|---|---|---|---|---|
| W01 | Book and register patient / receptionist | میز پذیرش `/desk` → search or select patient → add service rows → choose practitioner, time and required resources → review → save | Separate appointment per service; inactive patient cannot be newly booked; acknowledge eligible overlap only; no attendance record | REPORTED TESTED: PAT-02/03, BOOK-GROUP/CAPACITY |
| W02 | Appointment lists / receptionist | مدیریت نوبت‌ها `/appointments` → date, filters, page size → list/calendar → appointment details | Check two 25-row pages; preserve filters and role scope | REPORTED TESTED: BOOK-TODAY/HORIZON, ACL-01 |
| W03 | Online booking review | داشبورد `/dashboard` → نوبت‌های آنلاین → open pending row → mark reviewed | Channel web/bot from source; custom tooltip; no false channel attribution | REPORTED TESTED: BOOK-ONLINE |
| W04 | Record outcome | داشبورد or appointments → outcome menu → انجام شد / appropriate valid outcome | After valid time and permission; one performed-service event under retry, no check-in prerequisite; inventory/course/share effects only as applicable | REPORTED TESTED: OUTCOME-01, STOCK-APPOINTMENT |
| W05 | Cancel/reschedule | appointments → details → لغو / جابه‌جایی → reason or changed slot → confirm | Preserve history; valid cancel frees capacity; unchanged requests blocked; no automatic refund | REPORTED TESTED: BOOK-CANCEL/RESCHEDULE/TIMING |
| W06 | Convert waitlist | `/waitlist` → open request → available slot → convert | Same patient/service; prevent repeated conversion; permission and overlap validation | REPORTED TESTED: WAIT-01/02 |
| W07 | Routine / exceptional correction | appointments → details → اصلاح وضعیت → focused modal for routine; linked evidence for complex | Reason and permissions; no independent attendance. Dedicated compensation page is proposed. Do not erase history or auto-refund/return goods. | Routine reported tested; complex PARTIAL: COR-01, PO-D05 |
| W08 | Appointment notes | appointments → details → یادداشت‌های نوبت → افزودن یادداشت → type/text/report flag → save; تاریخچه و گزارش یادداشت‌ها → overflow → withdraw with reason | Report flag is not public; authorization; red dot only for visible active notes; history stays | REPORTED TESTED: NOTE-OPS |
| W09 | Clinical/shared notes and sessions | patient profile / appointment → clinical workspace or دوره‌های درمانی → authorized assigned session → record actual service/note | Shared vs private notes, team membership, encounter scope; no attendance tracking | REPORTED TESTED: COURSE-NEXT, NOTE-01/PEER |
| W10 | Simple invoice and receipt | Dashboard/appointments → financial status → relevant authorized action / مدیریت مالی → create eligible future draft or open invoice → post → select payment method and amount → confirm | Valid tariff, scope, shift, invoice line; no arbitrary PAID override. Credit allocation is not new receipt. Historical resolution pending | REPORTED TESTED: FIN-FUTURE-DRAFT, FIN-TODAY-0/1/2, FIN-UNKNOWN |
| W11 | Refund and discount | Financial status menu → eligible refund / مالی → review eligible source, amount and method → confirm; full invoice for complex operations | Exact final controls to verify on final build; cash/manual transfer must reflect real refund. Separate refund, allocation reversal and discount. Debt and refundable amount can coexist. No refund without eligible source. | REPORTED TESTED: FIN-07/12/13; dedicated complex flow pending |
| W12 | Apply patient credit | `/finance` → invoice details → تخصیص اعتبار بیمار → select existing receipt and amount → confirm | No duplicate receipt; scoped allocation and remaining credit; concurrency | REPORTED TESTED: FIN-CREDIT |
| W13 | Full invoice, history, export and print | finance → invoice details → receipt, accounting details, report and authorized history; return to prior appointment context | Source invoice number/copy, exact amounts, filter/page/scroll/focus restored where supported; physical printer not tested | PARTIAL: FIN-PRINT, PO-D08 |
| W14 | Receivables | `/finance?report=receivables` → گزارش عمر مطالبات → select invoice → سررسید → date/reason/reference → save or revise | Date is recorded agreement, not automatically assumed; age vs overdue; balance unchanged; prior versions preserved | REPORTED TESTED: FIN-DUE |
| W15 | Cash shift / discrepancy | `/finance` → شیفت‌های صندوق → closed shift → پیگیری مغایرت → review → resolution note | Scoped owner/manager review; original counted/expected/variance unchanged. Resolution is not cash movement. Opening/closing sequence and prerequisites must be verified for full guide | REPORTED TESTED: SHIFT-01/02 |
| W16 | Practitioner share reports | `/finance/shares` → authorized personal/management scope → filter period/provider/service → view report/events → CSV/print | Frozen terms, allocation, reversals and clinic funding; not payroll; new zero-payable and multi-beneficiary policies pending | REPORTED TESTED ordinary FIN-03/04/05/06/07; PO-D02/03 pending |
| W17 | Stock | `/ops` → انبار و موجودی → goods/batches/movements → receive, quarantine/release, retire, edit or return consumption | FEFO, exact quantities, expiry, reason, real return and no excess. Performance consumes stock according to contract | REPORTED TESTED: STOCK-APPOINTMENT, STK-01/02/03/04/ACTIVE/RETURN |
| W18 | Clinic setup and access | `/ops`, `/catalog`, `/access` → sections, service, resources, schedules, accounts/roles | Optional resource rules, least applicable authority, department scope, effective permissions; verify precise controls and roles | REPORTED TESTED partial matrix: CFG-01, ACL-01..04 |
| W19 | Session controls | login → active work; `/access?tab=accounts` → account → پایان نشست‌ها by authorized owner | Activity vs idle; 15/30 minute configuration, 12-hour max; logout/revocation across tabs | REPORTED TESTED: AUTH-01..03; Windows retest |
| W20 | Historical financial reconstruction | Proposed full finance review → identify original evidence → authorized historical charge → draft/post → existing valid receipt or new actual collection | Missing evidence stays unresolved; no today's price substitution, no invented historical data | APPROVED DIRECTION, not implemented: PO-D01 |
| W21 | Package/course billing | Proposed patient profile → دوره‌های درمانی → associated financial package → invoice → installments/receipt → performed session consumes entitlement | Independent charge identity, frozen allocation terms, no fictitious appointment or duplicate charge; refund subject to terms | APPROVED DIRECTION, not implemented: PO-D04 |
| W22 | Referral source report | Proposed verified patient source field and authorized management report | No medical referral commission until legal/contract clearance; SRC-10 separate | APPROVED DIRECTION, exact UI/path not verified |
| W23 | Dashboard cards and pagination | dashboard → daily summary, department outcome table, waiting list, cash/receivables links | No attendance metrics; daily net cash flow not profit; scoped counts, balanced heights, accessible tooltips | REPORTED TESTED: UX-24..27/39 |
| W24 | Practitioner-requested discount override | Proposed invoice/service discount confirmation → effective policy → reason → confirmation | Scoped only, frozen facts, no global toggle, no payout. Exact role/route pending contract and implementation | APPROVED DIRECTION: section 1.2 |

### Financial example for handbook

FIN-12 reference acceptance: 750,000 IRR received, 57,000 IRR refunded, 693,000 IRR retained and pending refund, zero net allocation, 750,000 IRR invoice balance. UI in Toman: 75,000; 5,700; 69,300; zero; 75,000 respectively. Distinguish cash, allocations, invoice debt and remaining refundable amount. Do not reuse sample amounts as actual patient data.

## 5. Handbook coverage backlog and completion gate

Future handbook must include every final page/tab, quick action, form field, status/indicator, role/scope, prerequisite, navigation path, validation, confirmation, exception and recovery step. Include manager setup, practitioner workflow, receptionist, cashier, inventory, patient records, courses, reports, exports and printers, day-to-day scenarios, scheduling, discounts/credits/refunds, correction and troubleshooting. Include glossary for amounts and status labels, decision tables, examples, screenshot annotations and flow diagrams. Separate ordinary task instructions from special conditions and admin policy. Capture screenshots only from final verified synthetic build; no real patient data or secrets. Distinguish actual Windows/physical printer acceptance from Chromium simulation.

For every workflow, record: task ID; role and required permission; entry route and exact Persian labels; prerequisites; steps; alternate paths; outcome; money/state effects; warnings and blockers; undo/correction; audit/history; test ID and final SHA; screenshot/diagram reference. If a path is not verified, mark it pending rather than inventing it.

## 6. Evidence and open items

- Source checkpoint: `docs/implementation/INTERNAL_CLOSURE_CHECKPOINT.md` at reference SHA, including Consolidated product decisions.
- Formula source: `docs/implementation/ROUND3_OPERATIONS_CHECKPOINT.md`.
- Generated manual acceptance guide: `P03_HANDOFF/beta_panel_preview/runtime/ACCEPTANCE-FA.md`; dates/records generated per preview. Earlier owner delivery reports and screenshots remain separate evidence.
- Reference CI: database run 47629112770; panel run 47629112707. These belong to the implementation SHA only, not this documentation commit.
- Reference matrix reported 64/71 verified, 7 partial (90.14% strict; 95.07% historical half-weight score). No new implementation or test claims in this register.
- Outstanding: PO-D01..05 compatible contracts/implementation, combined role tests, SRC-10/referral disposition, complete invoice-page migration, real Windows/physical printer, formal migration and production gates. UX screenshots and owner's aesthetic review remain separate.
- The prior 71-item matrix must remain traceable; approved scope changes cannot be hidden by changing denominator or declaring deferred items verified.

## 7. Change log

| Date | Revision | Change |
|---|---|---|
| 2026-12-06 | H0.1 | Initial living register: eight approved product directions; warning versus hard-guard policy; existing fixed-share formula; proposed scoped practitioner-sponsored discount exception; initial 24-workflow inventory; evidence and handbook generation rules. No application code change. |


## 8. Product Owner Windows feedback — 2026-12-06 (H0.2)

Implementation reference remains `3f0c313c401b689f3b90f84a48f438a5b9c94768`. Owner explicitly approved service-line-specific discount policy override in subsequent discussion; no global temporary toggle. All eight original directions remain approved. No new implementation claim.

### Acceptance dataset amendment (owner request; pending implementation)
Preserve compact profile. Ordinary appointments should have coherent actionable financial records or valid authoritative agreed price enabling invoice creation. Do not seed a pervasive UNKNOWN condition merely by omitting invoices. Include a small deliberately labeled set of historical missing evidence, missing invoice with evidence, permission limitations, future not-yet-billed appointments and other exceptional cases. Never fabricate past prices in actual production data; synthetic dataset may construct coherent synthetic historical evidence. Preserve deliberate negative acceptance cases. Ensure newly approved commission, package, correction, permissions and refund workflows have suitable synthetic cases. Provide exact record/date/role/path/expected result. Inspect actual seed code and counts; no local DB inspection performed.

### New dashboard/common-component feedback (observed by owner; implementation pending)

| ID | Owner request / observed defect | Proposed acceptance direction |
|---|---|---|
| UX-48 | Toast low salience and in-drawer layout jumps | Shared semantic tinted toast, close control, same-tone bottom countdown filling over actual timeout, smooth exit. Short success 3s; longer/readable actionable or important errors, pause on hover/focus, reduced motion. Out-of-flow overlay near active workspace with no overlap of key controls, preserve accessible announcement and modal focus. Source: Toast.tsx + overlays.css currently static inside dialog. |
| UX-49 | Full invoice button awkward above summary | Place clear full invoice navigation directly below/within summary footer; remove redundant technical accounting disclosure from drawer per PO-D08. Keep essential distinct amounts and warnings. No nested controls; preserve return context. |
| UX-50 | Long invoice/receipt references clutter quick drawer | Remove raw long identifiers from quick view; retain true full references, search, copy and print in dedicated invoice/receipt detail. UI uses API invoice_number and receipt_number; exact generator and numbering contract not yet established. A human-readable official reference scheme is a proposal only; no cosmetic truncation used as unique identifier, no historical renumbering. |
| UX-51 | Note overflow menu looks split; no edit | One anchored menu surface, aligned full-width rows; add authorized edit using append-only revisions, original author/version and audit, update reason where required; withdrawal remains non-destructive. Do not rewrite signed clinical notes. Scope operational appointment notes initially; permissions and version conflict tests. |
| UX-52 | Disliked pencil note marker beside patient name | Use speech bubble/text-lines icon with small red dot, next to operational outcome cell, without altering its existing warning icon. Show only if active authorized note exists. Tooltip and access to correct notes; integrate drawer title icon, avoid duplicated markers. |
| UX-53 | Extra top line in full notes workspace | Remove redundant top border in full variant; preserve separation in drawer. Shared overflow menu applies to both. |
| UX-54 | Explicit return to history leads to table instead of exact drawer; patient profile has no equivalent return | Generalize same-tab navigation context for both invoice and appointment drawers, history and patient profile, dashboard/appointments/other relevant origins. Preserve source route, filters/page/scroll, appointment ID, drawer kind and intended subview; re-open same authorized record and fresh data, restore focus; safe fallback on stale or unauthorized context; avoid arbitrary external URLs. Source workspace-return.ts only accepts dashboard/appointments and uses limited origin; patient links lack rememberWorkspace. Reproduce actual Windows path and test both origins, page >1, direct entry, expiry and permissions. |
| UX-55 | Question about 30 notes in drawer | Existing code requests 5 drawer / 25 full; no infinite scroll in drawer. Recommended latest 5 with clear more/history link, full scoped search and pagination (25), optionally explicit load more only if justified. Test 30+ notes and search beyond first page, stable sort and no duplicates. Do not load all notes into drawer by default. |
| UX-56 | Two adjacent separators and blank space in unpaid financial drawer | Conditional sections should not leave empty borders/spacing; one section boundary only. Test no history, paid, partial, refund, unknown and missing permission variants. |
| UX-57 | Unpaid quick finance buttons 3+1 misaligned | RTL 2×2 grid when all four actions available: top-right POS, top-left cash; bottom-right card transfer, bottom-left discount. Equal heights/widths; responsive, no blank placeholders for unavailable actions, preserve existing eligibility and action effects. |
| UX-58 | Reception desk visually crowded and inconsistent | Separate major design review after shared dashboard/components. Proposed staged patient identification, service/booking, checkout; search first, new patient form on demand, patient context and compact cart summary, financial inputs only in appropriate stage. Preserve multi-patient/multi-service booking, draft state, conflicts, resources, insurance informational, permissions, partial payment/credit and existing business rules. No independent attendance tracking. Owner approved the proposed staged direction; full reception-specific layout design and implementation are deferred until dashboard/common-component acceptance, with shared fixes applicable now. |

Reference benchmarks: Microsoft Fluent Toast, IBM Carbon notifications, Apple feedback; Jane appointment notes and invoice links; Stripe invoice numbering and dashboard search, QuickBooks transaction numbering, Cliniko outstanding invoices and audit logs; Jira and LinkedIn edit/delete menu patterns; NN/g progressive disclosure and infinite scrolling research, GOV.UK pagination. Product design choices are recommendations, not claims that all vendors implement identical patterns.

Change log H0.2: recorded PO-D02 scoped override approval, compact synthetic dataset correction, UX-48–58 observations and proposed acceptance direction. At H0.2 the suggested details awaited owner review. No changes to application code, PR #10, migration or production.

## 9. Owner approval and consolidated execution boundary — 2026-12-06 (H0.3)

The Product Owner explicitly approves all proposed UX-48 through UX-58 directions from the preceding review, the eight PO-D01..08 decisions, the per-service discount policy override, pragmatic warning/confirmation controls and the compact financial acceptance dataset amendment. The latest request authorizes a consolidated Work handoff, not a claim of completed implementation.

- Implement UX-48..57 and close outstanding UX-22..47 / prior 21-item corrections where still applicable. Keep OPS-01 independent attendance tracking retired. Preserve verified behavior and all historical evidence.
- UX-58: follow the agreed sequencing: complete dashboard/common components and remaining functional work first; perform the separate detailed three-stage reception redesign after dashboard acceptance. Do not interpret this as authorization for unrelated full-panel redesign. Shared improvements and fixes necessary for financial correctness apply to reception now.
- The original 71 operational criteria remain traceable. Eight approved product directions authorize compatible implementation and contract drafting, not silent frozen-spec amendments or invented historical evidence. Formal architecture/migration gates remain separate. Report genuine blockers and any officially deferred items distinctly from verified items.
- Historical charge evidence may include an original signed quote, original checkout record or contemporaneous documented agreement whose provenance and links are verified by an authorized reviewer. No current tariff substitution; no invented receipts.
- The commission scope exception is per affected service/beneficiary contract, not a global policy toggle. Distinguish discount-adjusted share, clinic-funded obligation and actual payout (out of scope). Preserve existing ordinary fixed/percentage formulas, cumulative settlement and linked reversals. Exact new compensation, allocation and entitlement contracts must be source-grounded and reviewed.
- Toast, note editing, navigation return and numbering require shared reusable components; do not treat demo examples as real document numbers or delete immutable history. User explicitly approved the speech-bubble note marker, latest-five drawer approach, 25-item history pagination and 2×2 finance action order. Numbering changes are conditional on authoritative numbering and migration rules.
- The living register is maintained by ChatGPT on this documentation branch; Work reads it as a product input and returns actual verified workflow paths, changed rules, examples and evidence for later updates. Do not create the final handbook yet.

| Date | Revision | Change |
|---|---|---|
| 2026-12-06 | H0.2 | Recorded scoped discount approval, synthetic dataset amendment and UX-48..58 feedback. |
| 2026-12-06 | H0.3 | Recorded explicit approval of the proposed refinements and agreed dashboard-before-reception sequencing; consolidated execution boundary. Documentation only. |
