# Task 35 — reception print stabilization continuation

Status: SOURCE CHANGES / REGRESSION TESTS ADDED / CI AND PO ACCEPTANCE PENDING.

Baseline: PR #10 at 4059b0065ae98b966f96d659f1059eded067af23. Previous BETA run 46501552626: 341 Python passed, 1 skipped; 120/122 browser passed. Failure 1: correction button foreground differed from explicitly approved white. Failure 2: simulated receipt displayed a local-only result rather than server confirmation; prior logs did not contain the underlying HTTP failure code.

## Changes

- Restore PO-frozen correction orange #F97316, white foreground, hover #EA580C. Known contrast exception remains (white on vivid orange is below normal-text WCAG AA).
- Require authoritative server print snapshot by default; no silent fallback to draft amounts on failure. Explicit local fixtures may opt out. Match snapshot identity.
- Keep print action single-flight, release busy on all failure paths, show explicit server-persistence warning, preserve local vs server and simulated vs hardware distinctions.
- Separate test-print enrollment from invoice receipt reprint identity. A failed operation does not replace the last successful receipt. Reprints use the retained snapshot; batch preflight checks all receipts and reports actual persisted count.
- Use the common custom select for roll width and invoice-history selection; printer identity/width changes require successful test again.
- Manual click is not an auto-print intent. The underlying automatic dedupe remains, but no auto-dispatch on checkout is implemented here; preference is labeled accordingly. No physical printer claim.
- Persist complete display snapshot metadata, reject overlong rendered text instead of silently truncating, validate returned server job ID.
- Add unit regressions for enrollment invalidation, snapshot independence, reprint eligibility, batch preflight and recovery attempts; strengthen real browser regression with explicit print POST response status/code and simulated-only/no-finance assertions.

## Limitations

The earlier server-persistence failure's precise root cause remains unconfirmed until the new browser run captures the actual response. No permission relaxation, SQL changes, migration execution, provider evidence, deployment or merge. Local Windows preview, browser geometry, real thermal hardware and all prior contract blockers remain unverified. Reprint history after reload does not restore a local snapshot into the UI; server-backed historical reprint is a separate contract/UI task. This checkpoint does not close the whole operations package.

