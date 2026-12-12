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

## Stock expiry and appointment correction

Inventory alert counts include active catalog items with positive lot balances. Upcoming expiry includes the current Tehran date and only usable lot states. Expired stock remains visible in the alert after quarantine and leaves the count when disposed. The normal lot directory retains zero-balance history. Users choose a 7, 30, 60 or 90 day window, with 30 days selected initially.

The correction drawer previews accessible linked facts before enabling submit. The same guard runs again with the appointment version and resource locks. Existing service and arrival facts are preserved. Corrections away from a completed outcome require review when a service has a posted financial charge, recorded share, stock consumption, or a completed course session. A prior fact keeps its original recording time. A permitted correction to completed reuses recorded service evidence, and the existing completion path records new evidence once when none exists. Reversal or compensation for completed downstream operations still needs an approved contract.

## Multi-department reception and shared settlement

Each row of a reception group keeps its selected department, service, resources and appointment link. Booking authorizes every row and validates the department links inside the group transaction. Reception-group membership is append-only. A changed department changes the group fingerprint. Synthetic overlap IDs are used only for peer rows; an external appointment beyond the caller's scope is not disclosed.

Shared desk checkout requires all booked lines from one reception group covering multiple departments and a tenant-wide finance grant for every requested operation. The original invoice and receipt ledger stores one shared document and keeps the originating department on each invoice line. Cash/POS uses the existing general cashier shift (the unassigned department scope). Appointment rows lock in ID order, and existing active invoices for the selected group or its lines reject a second checkout. Per-appointment checkouts retain department routing. The central shift records cash once; per-department service and payment allocation remains traceable by invoice line.

## Working hours

Authorized administrators configure a weekly plan and date-specific exceptions for the clinic, a department, or a practitioner resource. A missing weekly plan leaves that scope unrestricted. An explicit weekly plan closes any day without a window. An exception replaces its scope's weekly plan for its Tehran civil date and can close that date. Manual booking, group booking, waitlist conversion, rescheduling and corrections returning to a held time must fit all configured scopes. The booking transaction takes a shared configuration lock; publication takes an exclusive lock and checks the expected version. Existing appointments are untouched. The management workspace pages upcoming appointments affected by the current rules and links to their details.

Exact reception identity lookup accepts a selected department for a principal with a department-level patient-search and scheduling grant. The restricted result contains the active patient's name and profile reference, without a person reference, birth date, masked phone, or identifier details. Broad name search and full profile access keep separate grants. The desk retains the department through patient selection.

## Assigned clinical encounters and effective scopes

Clinical access requires an independently granted permission and an active mapping between the authenticated person and a practitioner resource assigned to that appointment. Appointment department, service, and practitioner filters still apply. The clinical drawer shows only performed evidence from authorized assignments, the clinician's own notes and follow-up suggestions, and counts of related course sessions. A clinician may record an already performed encounter against a course with prior authorized evidence. Affected shared courses never expose other practitioners' notes, patient financial records, or total planned/completed session counters. Clinical notes are append-only and separate from the operational dossier. The first course association is established through the existing course management workflow.

An authorized manager can explicitly enable a custom role's grant across the clinic or configure scoped rows through existing access management. Dimensions in a row apply together; rows are alternatives. A grant without rows remains ineffective. Administration validates the caller's authority, protects system and owner roles, and uses an expected scope revision. Removing a permission removes its scope rows in the same transaction. Account role changes enforce the actor's underlying scopes before delegating the target role.

The manager dashboard shows expiring and expired balances alongside low-stock indicators. The manager and authorized personal dashboards read exact recorded net shares for the Tehran day from the ledger. The dashboard total follows all authorized result groups regardless of report pagination.
