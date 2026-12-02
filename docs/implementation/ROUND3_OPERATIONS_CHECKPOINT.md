# Round 3 internal operations checkpoint

Baseline `810c12ce6c97cb62b78a0f851f43c1b499e985da`, PR #10. The executable schema in this round is restricted to the disposable tenant-plane preview after TP0007. Formal migration identifiers still require approval.

## Practitioner share contract

Section 50, clauses 715–724, and the Round 3 product decisions govern this feature. For an eligible performed service, freeze the effective, latest version of the service-specific practitioner rule, or its default if no enabled service rule exists. A zero service rule overrides the default. Rule validity starts when the version is recorded. Legacy unversioned financial entries retain their original facts.

Take gross price G, eligible discount D and patient payable P from the linked service line. For ordinary lines with G and P positive and P = G - D:

| Rule | Discount affects the practitioner | Clinic funds the discount |
| --- | --- | --- |
| Percentage in basis points B | round((G - D) × B / 10000) | round(G × B / 10000) |
| Fixed whole-IRR amount F | round(F × (G - D) / G) | F |

Use integer IRR and exact intermediates. Each nonnegative round is to the nearest IRR, with halves up. The full contractual amount E is computed first. At any source event, C is net allocation to the service line, including prepayments allocated to that line and subtracting relevant reversals. The cumulative recognized share is round(E × min(max(C, 0), P) / P). Append only the difference from the previous recognized amount. There is no separate per-installment rounding. The clinic-funded excess over payable must be explicitly distinguishable from collections. The ordinary ceiling for a single rule is the original eligible gross.

Initial scope is unambiguous performed service lines with a recognized practitioner, same tenant and service, ordinary discounts, and a single canonical active charge for the performed service. Do not silently recalculate earlier untracked performance. Explicitly document and reject an unsupported calculation where a configured share would otherwise be misleading. Multi-beneficiary ceilings, zero-payable service, non-discount price components, and retroactive changes to a posted base require authoritative treatment. The accounting record must trace the source allocation, refund, or completion without changing historical invoice or receipt rows.

## Delivery state

The first change adds the versioned discount policy and the exact full-collection preview for percentage and fixed rules. Existing configuration versions use `AFFECTS_SHARE` on upgrade, which has no effect on existing posted ledger entries. The API records each policy edit as a separate version. PostgreSQL 15 tested persistence, active rule precedence and historical versions. Frontend and Chromium tested both policies. Automatic realization and the remaining clinical, notes, dashboard and stabilization work are pending at this checkpoint.
