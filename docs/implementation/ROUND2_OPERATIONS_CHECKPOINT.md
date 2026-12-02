# Round 2 operations checkpoint

Baseline: `131aa96eafa18628ab69449985aaf1c8b051d386`, PR #10. This checkpoint covers the disposable preview database and synthetic test data.

## Practitioner shares

The rule namespace is `(tenant, staff profile, service or default)`. A currently enabled service version overrides the enabled default; an enabled zero override suppresses the default. Disabling a service version restores fallback to the current enabled default. The runtime can append versions but cannot update or delete existing versions. Writes take a transaction lock per rule, enforce an expected version, and audit the actor and effective values. Permissions for configuration, tenant-wide reporting, and own reporting are separate. Own reporting binds the beneficiary to the signed-in person's staff profile inside the query.

The settings form previews exact amounts for one beneficiary after full collection. It stores a percentage in basis points and a fixed amount in whole IRR. It reports when a sample needs an unapproved rounding rule or when the fixed amount exceeds the chosen sample. The report reads the existing posted or voided invoice share facts, with linked adjustments recorded before the end of the selected range. Dates select the allocation's recording time. The report includes the fact, its adjustments through that date, and its net amount. The CSV and print actions apply to the displayed page. No receipt, refund, appointment correction, or authorization grant writes to the share ledger in this checkpoint.

### Open realization contract

Final specification v3.0.1 Section 50, clauses 715–724, requires an explicit policy for the base, rounding, ceiling, multiple beneficiaries, and immutable snapshots. ACR-D0.11 / D09-06 leaves settlement and reversal rules open. Existing allocation rows are writable only while an invoice is `DRAFT`. The new product decision uses money received and allocated to a performed service. Payment and partial refunds can occur after invoice posting. The implementation therefore requires approval of the lifecycle boundary as well as the arithmetic.

- Define a realization identity for each performed service and beneficiary across invoice line, patient credit application, course visit, and grouped settlement. Approve treatment of prepaid credit allocated before service performance and determine when to freeze the rule version.
- Choose fixed-amount accrual on partial collection. Two options are recognition at full payment, or cumulative proportional recognition against discounted payable, capped at the fixed rule. Define the signed delta on each partial or full refund and whether a charge reduction can reopen eligibility after recognition.
- Define the combined beneficiary ceiling, permitted combinations, whole-IRR rounding, and how any remainder is assigned. Approval applies to deductions from the amount available to the clinic as well as amounts earned by practitioners.
- Approve how post-invoice immutable realization and adjustment events integrate with the existing allocation ledger. A proposed write boundary is one transaction with receipt allocation or refund application, keyed by source event and beneficiary. Any rule must link each recorded delta to its original facts and preserve past amounts when a rule is edited.

## Informational insurance

The preview reuses `patient_insurance_coverages` and `clinic_insurers`. Coverage changes are separated from pricing, discount, balances and expected insurance shares; they require tenant-wide profile and update grants and an expected coverage version. Patient directory insurance filtering requires both patient search and the tenant-wide profile grant; the minimal patient search endpoint has no coverage fields or filters. Aggregate counts use active patient profiles and require both tenant-wide profile and finance summary permissions. The existing economic ledger and historical reporting are unchanged. `SRC-10` remains a separate unresolved historical source. Coverage editing uses the existing insurer catalog.

The preview schema extensions are applied by the disposable schema provisioner after their dependencies. Formal tenant-plane migration versions and production data are outside this checkpoint.
