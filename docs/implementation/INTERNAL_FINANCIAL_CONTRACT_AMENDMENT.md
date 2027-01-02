# Internal financial fact extensions — review packet

**Status:** H0.5 owner policies adopted for isolated preview contract work; implementation evidence is recorded per extension. References are Clinic Ecosystem v3.0.1 FINAL, the owner-approved H0.3 directions at `e683e0f961534e4d322e503c706c035f7d4e9635`, and the current PR #10 source. H0.5 authority: handbook commit `f5a220dc3f5db4d5965e887b0c20bd12e721287b`. Earlier proposal language below is retained for historical traceability and superseded by the dated adopted rules where applicable. It grants no migration, deployment or payroll authority.

## Baseline findings before H0.5 approval

| Direction | Original source constraint | Approval or evidence requested at baseline |
| --- | --- | --- |
| D02 and service discount override | Clauses 716, 718 and 720–721 require stable attributed links, frozen terms and a linked reversal. `revenue_share_realization_events` permits one null-allocation event per term and has no typed reversal source. | Approve recognition-period treatment when the qualifying invoice posts after performance and the proposed evidence-backed fee-obligation correction authority. |
| D03 | Clauses 715–718 require a specified basis and ceiling. `ops_sync_performed_share` rejects ordinary multi-beneficiary aggregate commitments above patient payable and cumulative recognition above net patient allocation. | Approve a separately frozen clinic-funding bound and the basis of a shared charge. Previously promised amounts need authorized adjustments. |
| D04 | Clauses 706, 708–712, 716, 718 and 726 require distinct receipts, allocations, price and performance. Existing invoice lines are `SERVICE` or `ITEM`. Existing service-charge links assume genuine service revenue. | Approve the independent package invoice-line identity and a versioned commercial term defining settlement priority, cancellation eligibility and retained value. |
| D05 | Clauses 711–714, 720–721 and 726 protect original movements and service facts. The current correction gate is based on source-fact presence. | Approve the effective-outcome projection and the allowable independent evidence for service invalidation or compensation. A mistaken performance entry and later cancellation of an actually performed service are different facts. |
| D07 historical report | Clauses 724, 731, 737–739 and 792 retain authoritative legacy report semantics. | Provide original examples with columns, filters, status and date basis, or explicitly approve the first internal preview scope disposition with the frozen requirement and original checklist denominator retained. |

## Historical engineering proposal

### D02 — Typed clinic funding and line-level policy

For positive eligible gross `G`, discount `D` and patient payable `P=G-D`, preserve the current percentage calculation on gross or payable depending on the policy. A fixed share uses `F` if clinic-funded or exact whole-IRR rounding of `F*P/G` if discount affects share. An eligible positive-gross service at `P=0` has independent clinic-funded obligation equal to the frozen clinic-borne contractual share. With the affected-share policy the amount is zero. Handle genuinely zero gross separately.

1. Identify a term by tenant, performed service and beneficiary. The posted charge links the same patient, appointment and service. A line override captures the beneficiary, default and effective policy versions, reason, applicable documented request or consent, operator and time. Freeze the applied policy with the term. Each beneficiary requires its own explicit selection. Reuse effective draft/discount permissions and applicable appointment scope. Finalized terms require authorized amendments.
2. A positive zero-payable origin has a typed `PERFORMANCE` cause and a unique tenant/term key. It identifies the service, qualifying invoice line, beneficiary, gross, payable, exact amount and actual performance time. It contains no synthetic receipt, allocation, patient debt or payout. The existing allocation event keys and rows remain intact.
3. Establish eligibility when performance and a compatible posted price are both authoritative. Retain `performed_at` for the performance cohort, and the later transaction's `recognized_at` for the posting ledger. Later posting would enter its current recognition period, retaining the original performance cohort. Approval of the reporting rule must precede any event that could change a historical-period result.
4. A reversal links one origin, one authorized invalidation or adjustment, actor, reason, applicable department and shift, time and correlation. The cumulative reversal amount is bounded by the original obligation. An ordinary cancellation or receipt allocation alone is insufficient. The action requires `FINANCE_ADJUSTMENT` with object scope and, for service error, the separate applicable clinical/appointment evidence.
5. Lock the appointment before validating the scope, posted price and event facts. Write the event, audit and idempotency result atomically. Apply composite tenant links and forced RLS. Report default and effective policy, base share, discount impact, patient-funded recognition, clinic-funding obligation, signed adjustment and net. The allocation-based cumulative ordinary algorithm stays in place. Use «سهم تأمین‌شده توسط کلینیک».

Acceptance requires a 10,000,000 IRR eligible service at 100% clinic-funded discount and 10% share to produce exactly one obligation of 1,000,000 IRR at qualifying performance, with zero receipts and allocations. Documented practitioner-sponsored service with the affected-share policy yields zero. A fixed 300,000 IRR at gross 1,000,000 IRR and payable 800,000 IRR yields 240,000 IRR when discount affects share. Parallel origins and reversals settle once. Historical/cohort/report date separation and authorized reversal must reconcile.

### D03 — Shared service basis and exact whole IRR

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

### D04 — Independent commercial package

Use one stable package agreement and one active invoice identity with separately immutable versions and uses. The package line is explicitly typed, so a sale before booking creates no fictitious service, visit or retail stock item. Preserve the existing invoice, receipt, credit and allocation flow. A separate clinical course link may be recorded with the proper scope.

Freeze patient, department, eligible service units, price, expiry, allocation weights and cancellation terms. The unit allocation must sum to the original whole-IRR price. Only actual performed service consumes a unit. Uniqueness on package/unit and eligible service use prevents duplicate charge or redemption. The sale by itself proves no receipt or practitioner entitlement. Actual installments post ordinary receipts. Recognize shares only for qualifying performed units and eligible settlement. Existing per-session billing remains valid.

Expose unused contractual value, applicable cancellation charge, actually collectable credit and refundable cash independently. Trace cash returns to eligible receipts. Lock package and source financial facts in a deterministic order across redemption, cancellation and refund. Verify applicable grants, and atomically write derived facts, audit and the idempotency result. Test purchase before booking, separate price and appointment snapshots, multiple installments, concurrent single-unit use, shared providers, no double collection/revenue, cancellation, refund and restore.

A ten-session 40,000,000 IRR package has 4,000,000 IRR per equal unit. Three actual uses allocate 12,000,000 IRR and seven remaining units represent 28,000,000 IRR. Refundable cash still depends on recorded payment, the frozen cancellation term, applicable adjustments and prior returns.

### D05 — Effective operational outcome and source-linked compensation

Read the appointment version and each source fact. Identify required effects and independently effective permissions. Bind a correction plan to exact source versions. Ordinary corrections retain the focused modal. Use current server permissions, explicit reason and focused confirmation without per-action manager approval.

- Preserve actual performed service and time. For a mistaken recorded service, append an attributable invalidation attached to that exact record. Retain the original clinical notes and their established disclosure controls.
- Restore one course unit only with the erroneous or independently reversed original use. Retain the true treatment facts.
- Append an inventory return when the goods were returned, or an independently authorized stock correction for a documented movement error. Retain the lot ID and original quantity and check the outstanding reversible bound.
- Use posted amendments or an actual eligible refund linked to the original receipt. Verifying a cancellation alone authorizes no money movement.
- Use an existing linked ledger reversal or the typed D02 obligation reversal. Keep the original rate and net adjustments visible.

Each effect records tenant, source, evidence, actor, timestamp and correlation. A status can change after necessary corrections, current permissions and capacity are revalidated. An effect that actually occurred outside the transaction retains its independent immutable evidence. A retry resumes from proven facts. Test unauthorized writes, stale plan rejection, capacity failure, duplicate/concurrent attempts, multiple partial facts, projection dates, restricted scopes, ledger parity and restore. The presence-only terminal guard needs a compatible effective-fact amendment. Deactivation or deletion of history does not satisfy the acceptance gate.

### D07 — Historical scope disposition

Proposed first internal preview disposition: accept independently tested ordinary internal appointment and financial reporting under their documented semantics. Retain the legacy ad-hoc appointment report (clauses 724/739 and SRC-10) as BLOCKED pending authoritative specimens, mappings and fixtures. The original requirement and acceptance denominator remain. This packet does not record final approval of the disposition. Informational referral categories, insurance and existing source-backed historical reference views retain their separate purposes.


## H0.5 adopted preview contract, 2026-12-07

### D02: zero-payable positive obligation

Under clauses 703, 706, 715–721 and 723, eligibility requires an actual immutable PERFORMED record, its frozen beneficiary rule, and exactly one compatible posted service line with positive gross, full discount and zero patient payable. The ledger's existing amount columns represent a typed `CLINIC_ORIGIN` entry or `CLINIC_REVERSAL` entry; ordinary allocation and recognition rows remain `ORDINARY`. A positive origin is limited to the contractual share, and the aggregate origin is limited to eligible gross. Genuine zero gross establishes no positive obligation. Both the performer-time cohort and later financial recognition period are queryable. The origin is linked to the later qualifying event via correlation ID and uses its effective recorded time. Existing pre-batch history is left intact; there is no automatic retroactive backfill.

The existing posting and performance triggers share the tenant/appointment row lock. A source line has a stable tenant, service and appointment. One non-reversal row with no allocation per frozen term, and the existing one-per-allocation uniqueness, prevent duplicate recognition. Positive origin creation for a line with multiple frozen beneficiaries requires the separately staged D03 configuration. A reversal references the exact original tenant/term/line event, a documented correction basis, actor and reason, with a unique evidence reference per origin. Scoped invoice read and adjustment authority are validated, including the originating beneficiary's resource when a grant is resource-scoped. The reversal acquires the appointment before the invoice, consistent with posting and performance correction. Compare the operator's expected outstanding obligation, check the reversible cap, and append the signed reversal and audit/idempotency claim in the same transaction. A reversal affects only the share ledger. It neither records refund/payment nor invalidates performance. It uses the current recorded financial event time and preserves the original performance cohort.

The repeatable disposable DDL keeps original amounts and times. Historical rows acquire the default ordinary type. No official migration is allocated. The API and report continue to derive totals from signed entries, and each funding adjustment is attributable to the original obligation. Required PG15 assertions cover both event orders, zero cash, no new receipt/allocation, zero contractual share under affected-share policy, exact negative delta, duplicate evidence, stale outstanding balance and denied scope.

### D07: preview scope disposition

Under H0.5 owner authorization, the legacy ad-hoc appointment report described in clauses 724 and 739 is **APPROVED DEFERRED** for the first internal synthetic preview only. Clause 792, the original acceptance denominator, SRC-10 and the original production requirement remain intact. Production verification still requires original legacy report specimens with appointment columns, filters, meanings and date basis, plus corresponding fixture tests from the Appointment domain. Referral-source analytics stay informational. Monetary referral compensation requires verified lawful and contractual authority. This disposition records the approved preview boundary; independent review and production approval remain separate.

### D02: beneficiary-specific discount election

A draft LINE discount can append one election for an assigned in-scope provider at a time. It requires scoped invoice read and discount grants, a reason, current invoice version and exact currently offered rule ID. Changing an ordinarily clinic-borne discount to practitioner-affected requires the reference of the provider's request or documented consent. INHERIT is an explicit reset of that provider's earlier draft election. The scope is never a clinic-wide setting or another service line. Acquisition order starts with the linked appointment rows, in identifier order, followed by the invoice. The discount action, election, invoice version increment, audit and idempotency result commit together. Scope and effective rule identity are checked again in the write path.

For an election authorized before actual service performance, the selected rule version and policy become frozen for that line and beneficiary, either through an existing draft or qualifying posted invoice. After performance an election cannot be created or edited. A later default/rate change does not rewrite the election. A different final posted line cannot implicitly inherit it. The normal rules still apply for beneficiaries or lines without an election. The appointment finance drawer previews payable, contractual share and funding for the selected draft beneficiary, and the recognition report/CSV records the effective and original policy.

### D03: explicitly shared service basis

A shared line can be frozen before performance by authorized staff using current invoice and rule versions. The plan retains actual assigned resources, the ordered beneficiaries, weights, the original and effective policy, and the exact gross and payable distribution. The gross and payable pools assign indivisible rials by largest remainder with stable ties at freeze time. The cumulative funding path uses the frozen integer targets and a deterministic recursive split. Every increment is monotone for each beneficiary, never exceeds a frozen target, and conserves the source amount. Refunds reverse the change between the same two cumulative points, giving an exact zero after an exact full refund. No algorithm runs once per rial.

The original single-beneficiary path remains available. A shared plan cannot be reused with a different resource assignment or a later price. Before service posting or recognition, the backend checks payment and clinic-funding caps separately. For example, a discounted gross basis of IRR 10,000,000 split 60:40 at rates of 30% and 40% yields distinct clinic-funded obligations of IRR 1,800,000 and IRR 1,600,000 with zero patient allocation. A payable IRR 9 line with targets 5:3:1 distributes cumulative allocated IRR 4, 5 and 9 as 2:1:1, 2:2:1 and 5:3:1. These behaviors enact the H0.5 shared-distribution decision subject to the frozen-specification bounds in clauses 716–720.

### D04: independent commercial package

A package agreement creates one draft invoice containing the typed PACKAGE line and an immutable patient-, department-, and contract-scoped agreement. It may be purchased before treatment is scheduled. Posting and each installment use the ordinary invoice, receipt, credit, allocation, and shift controls. It creates no appointment, clinical session, service record, receipt, or share merely by freezing the agreement. A unique patient and agreement reference prevents duplicate commercial charges. Optional linkage to a clinical course does not turn its clinical progress into a payment record.

Each unit has an immutable service identity, weight, ordinal and integer value. A redemption requires a matching, genuinely performed record for the same patient, department and, when elected, completed course session. Either that record or its appointment may be charged once. The invoice lock precedes the appointment lock. The first eligible ordinal for the service is consumed, then posted money funds consumed units in actual performed order with an immutable record-ID tie break. Staff enter same-package redemptions in that order. A user selects a source record returned by the scoped eligibility query. A booking, package entry or future session never creates a performed record.

An eligible performed share uses the rule version frozen with the service. Its funding is bounded by the actual collection covering that unit. It uses a stable cumulative distribution across applicable beneficiaries. The realization ledger links the real affected allocation and package use. Recognition and performed dates stay distinct. Package gross amount is recorded once in the invoice ledger. The share report shows the value of the individual unit.

Cancellation preserves the value of used units. An explicitly agreed cancellation fee, zero by default, is bounded by unused contractual value. The cancellation and charge adjustment are linked and atomic. Only excess eligible allocation is released, and the actual money-out operation remains a separate existing refund. The example IRR 40,000,000 ten-unit package retains IRR 12,000,000 after three completed redemptions, leaving a candidate IRR 28,000,000 cash refund when fully paid. At IRR 10,000,000 paid it instead leaves IRR 2,000,000 debt. Expiry prohibits new uses after the agreed date without forfeiting contractual value. No official migration is allocated by this preview.

### D05: exceptional appointment review

The ordinary correction remains separate. The exceptional workspace takes a current appointment version and a deterministic server snapshot of effective performance, invoice line charges, signed allocations, cash-out, inventory movement/returns, course revisions and recognized share events. The write path locks posted invoices in UUID order, the appointment, affected courses and lots, then checks the exact snapshot and each effect's effective grants again. It records the review, reason, evidence source, and signed consequences transactionally.

Replaying the same correction key does not write a second review. The current operator needs the applicable original financial, treatment, stock and share grants even when the source performance is now invalidated. PostgreSQL verifies denial after revocation and exact replay after regranting the finance adjustment permission in the same signed session.

Confirmed actual treatment retains its performed record and completed status. A mistaken record is explicitly invalidated by a linked append-only review. The PostgreSQL 15 security-invoker projection excludes the ineffective performance without deleting its source. Course restoration preserves the original completion time and link, supersedes the prior completion and reminder schedule, and frees the original session slot for eligible real performance. Posted charges confirmed as based on the erroneous performance are released with the existing allocation machinery. Receipts and refunds are untouched by release. Remaining refund eligibility is shown separately and stays subject to actual, independently authorized money-out. Shares reverse against the attributed realized event or original clinic-funded obligation.

A pending evidence decision keeps the case open without invalidating performance. An operator can resume the same case after an authorized, actual stock return or attest documented actual consumption, with the same inventory permission. An active commercial package restores the invalid unit, retains the original redemption, and recomputes coverage using unchanged actual allocations and the remaining genuine uses. A separately signed PACKAGE_REBALANCE refers to the actual remaining unit, review, and original package charge. A commercially cancelled package remains cancelled. Its current payable is recomputed from the remaining effective units and the frozen bounded fee. When a release is necessary, a source-linked PACKAGE_PERFORMANCE_CORRECTION and any resulting allocation reversals reconcile it at commit. Original cancellation, receipts and actual refunds remain unchanged.

With explicit confirmation and effective adjustment scope, an unposted charge based on the erroneous service is marked REMOVED. Its amounts and review references remain available. A draft with no remaining active lines is voided and a mixed draft keeps its other lines. Legacy shares without a compatible immutable recognition or reversal source remain awaiting effects. Their net ledger and original rows remain intact. Genuine clinical notes remain available to their originally authorized readers. The preview does not allocate an official migration.

### Implemented sources and runtime evidence

| Behavior | Principal sources | Reproducible evidence |
| --- | --- | --- |
| D02 eligibility, attribution and review | `proposed_share_realization.sql`, `finance.py`, `LineSettlementForm.tsx`, `InvoiceShareFunding.tsx` | `test_round3_share_realization_pg.py` and `round3-share-realization.spec.ts` |
| D03 freeze, bounds and monotonicity | `proposed_shared_share_basis.sql`, `proposed_share_realization.sql`, `SharedShareBasis.tsx` | PostgreSQL arithmetic, payment/refund reconciliations and Chromium shared freeze in the same suites |
| D04 typed purchase, scope and payment | `proposed_independent_treatment_packages.sql`, `treatment_packages.py`, `finance_ops.py`, `TreatmentPackages.tsx` | Package ledger, concurrent redemption, partial and full allocations, unequal unit values, exact cancellation and scoped revocation |
| D04 service and share reports | `performed_finance.py`, `practitioner_shares.py`, `PerformedPerformanceReport.tsx` | Package unit funding at period cutoff. Raw package receipts and refunds are retained on the whole invoice. The cohort report presents only the attributed net allocation and unit value. |
| D05 signed correction and resumption | `proposed_exceptional_corrections.sql`, `exceptional_corrections.py`, `ExceptionalCorrectionView.tsx` | Actual review, stale and same-key outcomes, draft evidence case, authorized release, original course completion preserved, restored active package, compensating share and real Chromium flow |
| D06 current scoped grant enforcement | `permission_scopes` routes, `schedule_validation.py`, `treatment_packages.py`, and existing object-scope functions | Scoped read/draft split, department eligibility, combined sections and revocation within one signed session in `test_round2_role_scopes_pg.py`. Full historical role and operation matrix remains subject to its original acceptance scope. |
| Preview repeat apply and recovery | `infrastructure/ops_schema/apply.py`, disposable extracted SQL, current preview scripts | Populated baseline from `85a057ec7ad7c67a360c05756915fbcc111d1e35`, two repeated applies, and separate PG15 backup/restore comparisons |

The adopted sections govern this implementation. The historical proposal describes alternatives considered before H0.5 approval. Production SQL placement remains subject to the original migration governance.
