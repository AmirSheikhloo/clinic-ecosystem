# Task 35 — Interim Handoff Draft (living document)

**Branch:** `cursor/d010-ops-contracts-validation-95a4`  
**PR:** https://github.com/AmirSheikhloo/clinic-ecosystem/pull/10  
**Baseline:** `06a3cac`  
**Tip at last draft update:** `de67456`

This draft is updated during the marathon. Final handoff replaces it when the session ends.

## Repository status (interim)

- Merge: not requested / not performed
- Deployment: none
- Working branch only; `main` and PR target untouched

## Completed / advanced this sprint (high level)

- Waitlist management UI + desk booking deep-link (convert API still blocked)
- Finance workspace post/receipt/refund/adjust + drawer pay/post
- Dashboard lifecycle fidelity (check-in, cancel panel, review fail-closed)
- Session reload after access mutations
- Appointment channel/pool client filters; terminal rows read-only
- Soft-nav deep links: catalog `q`, appointments `view/date/status/open`, finance `patient`
- Audit operation + target filters
- Phone Persian/Arabic digit normalization (desk + patients directory)
- Day timeline Tehran “now” indicator
- Responsive: `overflow-x: clip` on html/body; expanded overflow e2e paths
- Windows PowerShell preview instructions
- BFF allowlist for `notifications` + `courses`; notification unread/deep_link; courses health `schema_ready` fix
- Working-day workspace smoke 18/18 on disposable preview
- Post-booking `desk-open-list` deep-link; finance drawer invoice numbers; Collapsible region labels

## Blockers (unchanged authority)

| ID | Topic |
|----|-------|
| B-D09-10 | Correction → CONFIRMED vs ACR D09-10 forward-only facts |
| B-WAIT-CONVERT | Dedicated waitlist convert API absent |
| B-CASHIER-SHIFT | Shift open/close/reconcile API absent |
| B-MIG | Unapproved schema migrations |

## Local verification (session update)

- Frontend unit: **120 PASS**
- Python unit: **206 PASS, 1 SKIP** (full `tests/unit` from repo root)
- Playwright focused on disposable preview: notifications **2 PASS**; ops eligibility **1 PASS**; prior deeplinks/ops/lifecycle suites green; working-day journey **18/18**
- Screenshots: **87** under `/opt/cursor/artifacts/task35-screenshots`
- Warm preview medians: `TASK35_PERF_PREVIEW_MEDIANS.json`


## Next unfinished workstreams

- WS25 a11y polish (shared components)
- WS28 performance evidence with synthetic profiles
- WS30 screenshots (≥80), working-day scenario matrix, consolidated final handoff


## Visual evidence (interim)

- Artifact dir: `/opt/cursor/artifacts/task35-screenshots` (87 PNGs + index.json)
- Repo index: `docs/engineering/TASK35_SCREENSHOT_INDEX.md`

## Performance (interim)

Warm disposable preview medians (domcontentloaded→main, n=3) on demo dataset: see `TASK35_PERF_PREVIEW_MEDIANS.json`. Not a dense 100k profile.

- Additional local Playwright on rebuilt preview: ops-admin + ops-authorization **7 PASS**; panel-workspaces + reception **3 PASS**.


### Snapshot

- Tip: `3d3b0af485d05f4da20550442d4b44cdb56e2d2e`
- Commits since `06a3cac`: 61
- PR: https://github.com/AmirSheikhloo/clinic-ecosystem/pull/10
- Merge/deploy: not performed
