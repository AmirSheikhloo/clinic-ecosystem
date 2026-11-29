# Task 35 — Interim Handoff Draft (living document)

**Branch:** `cursor/d010-ops-contracts-validation-95a4`  
**PR:** https://github.com/AmirSheikhloo/clinic-ecosystem/pull/10  
**Baseline:** `06a3cac`  
**Tip at last draft update:** `beeefc5`  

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

## Blockers (unchanged authority)

| ID | Topic |
|----|-------|
| B-D09-10 | Correction → CONFIRMED vs ACR D09-10 forward-only facts |
| B-WAIT-CONVERT | Dedicated waitlist convert API absent |
| B-CASHIER-SHIFT | Shift open/close/reconcile API absent |
| B-MIG | Unapproved schema migrations |

## Local verification (latest known)

- Frontend unit: **116 PASS** (tip around phone/deep-link work)
- Python unit: **206 PASS, 1 SKIP** (no PG required)
- CI: re-run on each push batch; record final run IDs at session end

## Next unfinished workstreams

- WS25 a11y polish (shared components)
- WS28 performance evidence with synthetic profiles
- WS30 screenshots (≥80), working-day scenario matrix, consolidated final handoff


## Visual evidence (interim)

- Artifact dir: `/opt/cursor/artifacts/task35-screenshots` (83 PNGs + index.json)
- Repo index: `docs/engineering/TASK35_SCREENSHOT_INDEX.md`

## Performance (interim)

Warm disposable preview medians (domcontentloaded→main, n=3) on demo dataset: see `TASK35_PERF_PREVIEW_MEDIANS.json`. Not a dense 100k profile.
