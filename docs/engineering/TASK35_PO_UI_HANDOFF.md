# Task 35 — Product Owner UI handoff (ChatGPT)

Status: INTEGRATED INTO PR #10 WORKING BRANCH; RUNTIME VERIFICATION PENDING.
Baseline PR #10 at snapshot: `23fd8a5edf374adea3036daa0a5c77db080a1f73`.
Isolated branch: `chatgpt/task35-po-ui-polish`.
Source changes: `107ccd3da66530fc76acf2b8e33eb5ae162a11c3`, `17520e43bc7ee4dffc54bf5b8a2da691c112af9f`, and the follow-up handoff/test commit.

## PO UI freeze additions (2026-11-29)

- Bell and metric count chips centered; keep compact badges, Latin digits and overflow for 99+.
- Dashboard search placeholder exactly «نام، تماس یا کد ملی»; full accessible label retained.
- Dashboard toolbar has equal breathing room above and below when filters closed; filter animation retained; no redundant grid gap.
- Terminal operational badges remain without an ordinary dropdown. Detail info icon INSIDE badge, not detached; detail access remains permission-aware.
- Appointment details must use the SAME OperationalStatusBadge and due-state helper as dashboard. CHECKED_IN is an internal status, not a visible green «حضور ثبت‌شده» badge. Never reintroduce that label as an appointment badge. Real check-in action/facts are not removed.
- Replace four timestamps in the primary detail card with one clearly scheduled «زمان نوبت»; never imply scheduled values are actual service start/end.
- Practitioner name visible; use «درمانگر» not «ارائه‌دهنده» in drawer; display only real allocated/projection names.
- PO-approved revised palette 2 (supersedes earlier colors): financial management teal #0E7490, completion emerald #047857 (darker than the #059669 mockup for white-text contrast), cancellation red #DC2626, exceptional correction vivid orange #F97316 with WHITE text/icon #FFFFFF (hover #EA580C, text/icon remains white). All four actions use white text. This is the PO's explicit final visual choice, superseding prior dark-orange and dark-text revisions. Accessibility caveat: white on #F97316 has approximately 2.8:1 contrast, below WCAG AA for normal text; do not claim contrast compliance. Do not silently change this approved palette; flag for PO review if needed. Correction cancel remains red/white. Hover darkens each respective color; do not make finance and completion the same color. Scoped to drawer actions. Existing command semantics unchanged.
- Historical late entry is separate from exceptional correction; collapsed, explained; existing validated capability retained for now.
- SelectMenu selection is persistent, hover is transient, keyboard focus distinct. Do not restore an is-active filled background on pointer movement.
- Preserve all prior approved UI decisions.

## Integration protocol (historical instructions; reconciled by ChatGPT)

Cursor must finish a coherent checkpoint and push it before integration. Fetch the isolated branch, reconcile all UI branch commits through its latest tip in order (including the follow-up palette revision) (cherry-pick is preferred; do not overwrite whole files). Resolve conflicts preserving both latest functional work and the above PO UI requirements. Record resulting commit(s) in Task35 tracker. Run typecheck, FE unit, targeted Playwright (dashboard-roles, appointment-lifecycle, relevant finance and responsive suites), full CI on integrated PR tip. Capture actual desktop/mobile UI screenshots. Do not report unexecuted tests as passed. If a regression requires adapting a protected UI requirement, document why and preserve its intent.

## Finance handoff — separate functional scope

PO requests manual CARD_TO_CARD registration (no bank confirmation), payment method correction (not a second payment), correct cancellation/unpaid status, final-state financial drawer/refund visibility and nonblank states. Check authoritative finance contract, schema, permission, idempotency, append-only facts, allocations and effective receipt methods before implementing. Never simply UPDATE a posted receipt or fabricate a new payment/refund; if a safe correction or payment method is not supported by the approved contract, report the exact blocker and proposal. Cancelled with proven no recorded payment/financial liability: «بدون پرداخت»; unknown/unavailable data stays explicitly unknown; posted debt must not disappear merely because appointment cancelled. Refund enabled only for actual authorized refundable balance. Keep separate operational status. No unapproved migrations, merge, deploy, real data or provider integrations. Known B-D09-10 remains unresolved.

## Integration checkpoint

Reconciled against PR #10 head `68b5cea0ec07298132a84ae29660ef4580844c5c` with all six isolated UI commits through `1be976e2c2abebe4a136498c3e976f1059d5cd69`. Preserved Cursor online-review busy/toast/reviewed-chip behavior in TodaySchedule and unknown-status fallback in status.ts. All other modified files were checked for overlap via commit comparison. No migration or financial contract change in this checkpoint. CI and local preview not yet verified.
