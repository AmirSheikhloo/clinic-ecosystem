# Internal financial fact extensions — review packet

**Status:** PROPOSED. References are Clinic Ecosystem v3.0.1 FINAL, the owner-approved H0.3 directions at `e683e0f961534e4d322e503c706c035f7d4e9635`, and the current PR #10 source. This packet records design and acceptance conditions for outstanding ledger extensions. It grants no migration, deployment or payroll authority.

| Direction | Source constraint | Smallest approval or evidence needed |
| --- | --- | --- |
| D02 and service discount override | Clauses 716, 718 and 720–721 require stable attributed links, frozen terms and a linked reversal. `revenue_share_realization_events` permits one null-allocation event per term and has no typed reversal source. | Approve recognition-period treatment when the qualifying invoice posts after performance and the proposed evidence-backed fee-obligation correction authority. |
| D03 | Clauses 715–718 require a specified basis and ceiling. `ops_sync_performed_share` rejects ordinary multi-beneficiary aggregate commitments above patient payable and cumulative recognition above net patient allocation. | Approve a separately frozen clinic-funding bound and the basis of a shared charge. Previously promised amounts need authorized adjustments. |
| D04 | Clauses 706, 708–712, 716, 718 and 726 require distinct receipts, allocations, price and performance. Existing invoice lines are `SERVICE` or `ITEM`. Existing service-charge links assume genuine service revenue. | Approve the independent package invoice-line identity and a versioned commercial term defining settlement priority, cancellation eligibility and retained value. |
| D05 | Clauses 711–714, 720–721 and 726 protect original movements and service facts. The current correction gate is based on source-fact presence. | Approve the effective-outcome projection and the allowable independent evidence for service invalidation or compensation. A mistaken performance entry and later cancellation of an actually performed service are different facts. |
| D07 historical report | Clauses 724, 731, 737–739 and 792 retain authoritative legacy report semantics. | Provide original examples with columns, filters, status and date basis, or explicitly approve the first internal preview scope disposition with the frozen requirement and original checklist denominator retained. |

## D02 — Typed clinic funding and line-level policy

For positive eligible gross `G`, discount `D` and patient payable `P=G-D`, preserve the current percentage calculation on gross or payable depending on the policy. A fixed share uses `F` if clinic-funded or exact whole-IRR rounding of `F*P/G` if discount affects share. An eligible positive-gross service at `P=0` has independent clinic-funded obligation equal to the frozen clinic-borne contractual share. With the affected-share policy the amount is zero. Handle genuinely zero gross separately.

1. Identify a term by tenant, performed service and beneficiary. The posted charge links the same patient, appointment and service. A line override captures the beneficiary, default and effective policy versions, reason, applicable documented request or consent, operator and time. Freeze the applied policy with the term. Each beneficiary requires its own explicit selection. Reuse effective draft/discount permissions and applicable appointment scope. Finalized terms require authorized amendments.
2. A positive zero-payable origin has a typed `PERFORMANCE` cause and a unique tenant/term key. It identifies the service, qualifying invoice line, beneficiary, gross, payable, exact amount and actual performance time. It contains no synthetic receipt, allocation, patient debt or payout. The existing allocation event keys and rows remain intact.
3. Establish eligibility when performance and a compatible posted price are both authoritative. Retain `performed_at` for the performance cohort, and the later transaction's `recognized_at` for the posting ledger. Later posting would enter its current recognition period, retaining the original performance cohort. Approval of the reporting rule must precede any event that could change a historical-period result.
4. A reversal links one origin, one authorized invalidation or adjustment, actor, reason, applicable department and shift, time and correlation. The cumulative reversal amount is bounded by the original obligation. An ordinary cancellation or receipt allocation alone is insufficient. The action requires `FINANCE_ADJUSTMENT` with object scope and, for service error, the separate applicable clinical/appointment evidence.
5. Lock the appointment before validating the scope, posted price and event facts. Write the event, audit and idempotency result atomically. Apply composite tenant links and forced RLS. Report default and effective policy, base share, discount impact, patient-funded recognition, clinic-funding obligation, signed adjustment and net. The allocation-based cumulative ordinary algorithm stays in place. Use «سهم تأمین‌شده توسط کلینیک».

Acceptance requires a 10,000,000 IRR eligible service at 100% clinic-funded discount and 10% share to produce exactly one obligation of 1,000,000 IRR at qualifying performance, with zero receipts and allocations. Documented practitioner-sponsored service with the affected-share policy yields zero. A fixed 300,000 IRR at gross 1,000,000 IRR and payable 800,000 IRR yields 240,000 IRR when discount affects share. Parallel origins and reversals settle once. Historical/cohort/report date separation and authorized reversal must reconcile.

## D03 — Shared service basis and exact whole IRR

Keep independently priced services on separate terms. One genuinely shared line needs a frozen beneficiary list, ordering, positive weights and terms. Reject incompatible promises before use. Retain the stricter ordinary limits. A separate clinic-funded bound may apply only to the approved, frozen funding components. Resolve whether it is set at line level or by a versioned clinic policy. The total contractual amounts never exceed eligible gross.

For a shared pool, divide using exact numeric whole-IRR arithmetic. Sort remaining fractional numerators descending and stable frozen beneficiary order ascending. Apply the split to the cumulative shared pool after each qualifying payment/refund and append differences from the previous distribution. Round distinct contractual expressions only as required by their own rule. Never count the gross of the shared line once per beneficiary in aggregate reports.

The read-only PostgreSQL example below checks the 100,000 IRR arithmetic. It installs nothing and supplies no policy cap.

```sql
WITH weights(ordinal, weight) AS (VALUES (1, 1::numeric), (2, 1), (3, 1)),
bases AS (
  SELECT ordinal, 100000 * weight AS numerator, sum(weight) OVER () AS denominator FROM weights
), parts AS (
  SELECT ordinal, div(numerator, denominator) AS whole, mod(numerator, denominator) AS remainder FROM bases
)
SELECT ordinal, whole + CASE WHEN
  row_number() OVER (ORDER BY remainder DESC, ordinal) <= 100000 - sum(whole) OVER ()
  THEN 1 ELSE 0 END AS share_irr
FROM parts ORDER BY ordinal;
```

Acceptance includes 33,334 plus 33,333 plus 33,333 IRR, a 60/40 shared gross split with 30/40% rates (1,800,000 and 1,600,000 IRR at 10,000,000 gross), percentages and fixed combinations, subsidy at zero payable, cumulative installments and multiple refunds, full reversal, concurrency, idempotency and historical rates. Assert source reconciliation through the report and CSV.

## D04 — Independent commercial package

Use one stable package agreement and one active invoice identity with separately immutable versions and uses. The package line is explicitly typed, so a sale before booking creates no fictitious service, visit or retail stock item. Preserve the existing invoice, receipt, credit and allocation flow. A separate clinical course link may be recorded with the proper scope.

Freeze patient, department, eligible service units, price, expiry, allocation weights and cancellation terms. The unit allocation must sum to the original whole-IRR price. Only actual performed service consumes a unit. Uniqueness on package/unit and eligible service use prevents duplicate charge or redemption. The sale by itself proves no receipt or practitioner entitlement. Actual installments post ordinary receipts. Recognize shares only for qualifying performed units and eligible settlement. Existing per-session billing remains valid.

Expose unused contractual value, applicable cancellation charge, actually collectable credit and refundable cash independently. Trace cash returns to eligible receipts. Lock package and source financial facts in a deterministic order across redemption, cancellation and refund. Verify applicable grants, and atomically write derived facts, audit and the idempotency result. Test purchase before booking, separate price and appointment snapshots, multiple installments, concurrent single-unit use, shared providers, no double collection/revenue, cancellation, refund and restore.

A ten-session 40,000,000 IRR package has 4,000,000 IRR per equal unit. Three actual uses allocate 12,000,000 IRR and seven remaining units represent 28,000,000 IRR. Refundable cash still depends on recorded payment, the frozen cancellation term, applicable adjustments and prior returns.

## D05 — Effective operational outcome and source-linked compensation

Read the appointment version and each source fact. Identify required effects and independently effective permissions. Bind a correction plan to exact source versions. Ordinary corrections retain the focused modal. Use current server permissions, explicit reason and focused confirmation without per-action manager approval.

- Preserve actual performed service and time. For a mistaken recorded service, append an attributable invalidation attached to that exact record. Retain the original clinical notes and their established disclosure controls.
- Restore one course unit only with the erroneous or independently reversed original use. Retain the true treatment facts.
- Append an inventory return when the goods were returned, or an independently authorized stock correction for a documented movement error. Retain the lot ID and original quantity and check the outstanding reversible bound.
- Use posted amendments or an actual eligible refund linked to the original receipt. Verifying a cancellation alone authorizes no money movement.
- Use an existing linked ledger reversal or the typed D02 obligation reversal. Keep the original rate and net adjustments visible.

Each effect records tenant, source, evidence, actor, timestamp and correlation. A status can change after necessary corrections, current permissions and capacity are revalidated. An effect that actually occurred outside the transaction retains its independent immutable evidence. A retry resumes from proven facts. Test unauthorized writes, stale plan rejection, capacity failure, duplicate/concurrent attempts, multiple partial facts, projection dates, restricted scopes, ledger parity and restore. The presence-only terminal guard needs a compatible effective-fact amendment. Deactivation or deletion of history does not satisfy the acceptance gate.

## D07 — Historical scope disposition

Proposed first internal preview disposition: accept independently tested ordinary internal appointment and financial reporting under their documented semantics. Retain the legacy ad-hoc appointment report (clauses 724/739 and SRC-10) as BLOCKED pending authoritative specimens, mappings and fixtures. The original requirement and acceptance denominator remain. This packet does not record final approval of the disposition. Informational referral categories, insurance and existing source-backed historical reference views retain their separate purposes.
