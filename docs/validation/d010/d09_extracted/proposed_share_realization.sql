-- Disposable post-performance extension of the existing revenue-share ledger.
-- Existing draft allocations, posted invoices, receipts, and share adjustments remain immutable.
CREATE UNIQUE INDEX IF NOT EXISTS share_rule_tenant_id_uq
  ON public.practitioner_share_rule_versions(tenant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS share_rule_staff_id_uq
  ON public.practitioner_share_rule_versions(tenant_id, staff_profile_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS draft_discount_line_action_uq
  ON public.draft_discount_actions(tenant_id, invoice_line_id, id);

CREATE TABLE IF NOT EXISTS public.invoice_line_share_policies (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  invoice_line_id uuid NOT NULL,
  staff_profile_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  discount_action_id uuid NOT NULL,
  selected_policy text NOT NULL CHECK (selected_policy IN ('INHERIT','AFFECTS_SHARE','CLINIC_FUNDED')),
  default_policy text NOT NULL CHECK (default_policy IN ('AFFECTS_SHARE','CLINIC_FUNDED')),
  authorization_reference text,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  actor_id uuid NOT NULL,
  recorded_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id,id,staff_profile_id,rule_id),
  UNIQUE (tenant_id,discount_action_id,staff_profile_id),
  FOREIGN KEY (tenant_id,invoice_line_id,discount_action_id)
    REFERENCES public.draft_discount_actions(tenant_id,invoice_line_id,id),
  FOREIGN KEY (tenant_id,staff_profile_id,rule_id)
    REFERENCES public.practitioner_share_rule_versions(tenant_id,staff_profile_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id),
  CHECK (selected_policy<>'AFFECTS_SHARE' OR default_policy<>'CLINIC_FUNDED'
         OR (authorization_reference IS NOT NULL AND length(btrim(authorization_reference)) BETWEEN 1 AND 200))
);
CREATE INDEX IF NOT EXISTS invoice_line_share_policy_latest
  ON public.invoice_line_share_policies(tenant_id,invoice_line_id,staff_profile_id,recorded_at_utc DESC,id DESC);

CREATE TABLE IF NOT EXISTS public.invoice_shared_share_plans (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  invoice_line_id uuid NOT NULL,
  gross_irr bigint NOT NULL CHECK (gross_irr>0),
  payable_irr bigint NOT NULL CHECK (payable_irr BETWEEN 0 AND gross_irr),
  clinic_limit_irr bigint NOT NULL CHECK (clinic_limit_irr BETWEEN 0 AND gross_irr
    AND (payable_irr=0 OR clinic_limit_irr=0)),
  member_count integer NOT NULL CHECK (member_count BETWEEN 2 AND 16),
  provider_resources uuid[] NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  actor_id uuid NOT NULL,
  recorded_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,invoice_line_id),
  FOREIGN KEY (tenant_id,invoice_line_id) REFERENCES public.invoice_lines(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.user_accounts(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS public.invoice_shared_share_members (
  tenant_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 16),
  staff_profile_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  policy_override_id uuid,
  weight bigint NOT NULL CHECK (weight>0),
  gross_basis_irr bigint NOT NULL CHECK (gross_basis_irr>=0),
  payable_basis_irr bigint NOT NULL CHECK (payable_basis_irr BETWEEN 0 AND gross_basis_irr),
  contractual_irr bigint NOT NULL CHECK (contractual_irr BETWEEN 0 AND gross_basis_irr),
  PRIMARY KEY (tenant_id,plan_id,ordinal),
  UNIQUE (tenant_id,plan_id,staff_profile_id),
  FOREIGN KEY (tenant_id,plan_id) REFERENCES public.invoice_shared_share_plans(tenant_id,id),
  FOREIGN KEY (tenant_id,resource_id) REFERENCES public.bookable_resources(tenant_id,id),
  FOREIGN KEY (tenant_id,staff_profile_id,rule_id) REFERENCES public.practitioner_share_rule_versions(tenant_id,staff_profile_id,id),
  FOREIGN KEY (tenant_id,policy_override_id,staff_profile_id,rule_id)
    REFERENCES public.invoice_line_share_policies(tenant_id,id,staff_profile_id,rule_id)
);
CREATE OR REPLACE FUNCTION public.ops_check_shared_share_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  plan public.invoice_shared_share_plans%ROWTYPE;
  totals record;
BEGIN
  SELECT * INTO STRICT plan FROM public.invoice_shared_share_plans
    WHERE tenant_id=NEW.tenant_id AND id=CASE WHEN TG_TABLE_NAME='invoice_shared_share_plans'
      THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'plan_id')::uuid END;
  SELECT count(*) AS n,max(ordinal) AS last_ordinal,sum(gross_basis_irr) AS gross,
    sum(payable_basis_irr) AS payable,sum(contractual_irr) AS share,
    bool_and(resource_id=ANY(plan.provider_resources)) AS resources_match
  INTO totals FROM public.invoice_shared_share_members WHERE tenant_id=plan.tenant_id AND plan_id=plan.id;
  IF totals.n<>plan.member_count OR totals.last_ordinal<>plan.member_count
     OR totals.gross<>plan.gross_irr OR totals.payable<>plan.payable_irr OR NOT totals.resources_match
     OR totals.share>plan.gross_irr
     OR (plan.payable_irr>0 AND totals.share>plan.payable_irr)
     OR (plan.payable_irr=0 AND totals.share<>plan.clinic_limit_irr) THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Shared share plan does not reconcile';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS check_shared_plan_final ON public.invoice_shared_share_plans;
CREATE CONSTRAINT TRIGGER check_shared_plan_final AFTER INSERT ON public.invoice_shared_share_plans
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_check_shared_share_plan();
DROP TRIGGER IF EXISTS check_shared_member_final ON public.invoice_shared_share_members;
CREATE CONSTRAINT TRIGGER check_shared_member_final AFTER INSERT ON public.invoice_shared_share_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_check_shared_share_plan();

CREATE TABLE IF NOT EXISTS public.revenue_share_performed_terms (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenant_registry(tenant_id),
  service_record_id uuid NOT NULL,
  staff_profile_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, service_record_id, staff_profile_id),
  FOREIGN KEY (tenant_id, service_record_id) REFERENCES public.service_records(tenant_id, id),
  FOREIGN KEY (tenant_id, staff_profile_id) REFERENCES public.staff_profiles(tenant_id, id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES public.practitioner_share_rule_versions(tenant_id, id)
);
ALTER TABLE public.revenue_share_performed_terms ADD COLUMN IF NOT EXISTS policy_override_id uuid;
ALTER TABLE public.revenue_share_performed_terms ADD COLUMN IF NOT EXISTS shared_plan_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.revenue_share_performed_terms'::regclass
                 AND conname='share_terms_policy_override_fk') THEN
    ALTER TABLE public.revenue_share_performed_terms ADD CONSTRAINT share_terms_policy_override_fk
      FOREIGN KEY (tenant_id,policy_override_id,staff_profile_id,rule_id)
      REFERENCES public.invoice_line_share_policies(tenant_id,id,staff_profile_id,rule_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.revenue_share_performed_terms'::regclass
                 AND conname='share_terms_shared_member_fk') THEN
    ALTER TABLE public.revenue_share_performed_terms ADD CONSTRAINT share_terms_shared_member_fk
      FOREIGN KEY (tenant_id,shared_plan_id,staff_profile_id)
      REFERENCES public.invoice_shared_share_members(tenant_id,plan_id,staff_profile_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.revenue_share_realization_events (
  id uuid PRIMARY KEY,
  position bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES public.tenant_registry(tenant_id),
  terms_id uuid NOT NULL,
  invoice_line_id uuid NOT NULL,
  source_allocation_id uuid NULL,
  contractual_irr bigint NOT NULL CHECK (contractual_irr >= 0),
  collected_irr bigint NOT NULL CHECK (collected_irr >= 0),
  cumulative_irr bigint NOT NULL CHECK (cumulative_irr BETWEEN 0 AND contractual_irr),
  delta_irr bigint NOT NULL,
  clinic_funded_irr bigint NOT NULL CHECK (clinic_funded_irr >= 0),
  operator_user_id uuid NOT NULL,
  shift_id uuid NULL,
  correlation_id uuid NOT NULL,
  occurred_at_utc timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, terms_id) REFERENCES public.revenue_share_performed_terms(tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_line_id) REFERENCES public.invoice_lines(tenant_id, id),
  FOREIGN KEY (tenant_id, source_allocation_id) REFERENCES public.receipt_allocations(tenant_id, id),
  FOREIGN KEY (tenant_id, operator_user_id) REFERENCES public.user_accounts(tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES public.cashier_shifts(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS share_realization_latest_idx
  ON public.revenue_share_realization_events(tenant_id, terms_id, position DESC);
CREATE INDEX IF NOT EXISTS share_realization_report_idx
  ON public.revenue_share_realization_events(tenant_id, occurred_at_utc);
CREATE INDEX IF NOT EXISTS share_realization_line_idx
  ON public.revenue_share_realization_events(tenant_id, invoice_line_id);

ALTER TABLE public.revenue_share_realization_events
  ADD COLUMN IF NOT EXISTS event_kind text NOT NULL DEFAULT 'ORDINARY',
  ADD COLUMN IF NOT EXISTS reverses_event_id uuid,
  ADD COLUMN IF NOT EXISTS funding_reason text,
  ADD COLUMN IF NOT EXISTS evidence_reference text;

CREATE UNIQUE INDEX IF NOT EXISTS share_realization_origin_identity
  ON public.revenue_share_realization_events(tenant_id, terms_id, invoice_line_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS share_realization_ordinary_source
  ON public.revenue_share_realization_events(tenant_id, terms_id, source_allocation_id)
  NULLS NOT DISTINCT WHERE event_kind <> 'CLINIC_REVERSAL';
CREATE UNIQUE INDEX IF NOT EXISTS share_realization_correction_evidence
  ON public.revenue_share_realization_events(tenant_id, reverses_event_id, evidence_reference)
  WHERE event_kind = 'CLINIC_REVERSAL';

DO $$
DECLARE legacy_name text;
BEGIN
  SELECT conname INTO legacy_name FROM pg_constraint
  WHERE conrelid='public.revenue_share_realization_events'::regclass AND contype='u'
    AND pg_get_constraintdef(oid)='UNIQUE NULLS NOT DISTINCT (tenant_id, terms_id, source_allocation_id)';
  IF legacy_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.revenue_share_realization_events DROP CONSTRAINT %I', legacy_name);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.revenue_share_realization_events'::regclass
                 AND conname='share_realization_funding_shape') THEN
    ALTER TABLE public.revenue_share_realization_events
      ADD CONSTRAINT share_realization_funding_shape CHECK (
        (event_kind='ORDINARY' AND reverses_event_id IS NULL AND funding_reason IS NULL AND evidence_reference IS NULL)
        OR (event_kind='CLINIC_ORIGIN' AND reverses_event_id IS NULL AND source_allocation_id IS NULL
            AND funding_reason IS NULL AND evidence_reference IS NULL AND collected_irr=0 AND contractual_irr>0
            AND delta_irr=contractual_irr AND cumulative_irr=contractual_irr AND clinic_funded_irr=contractual_irr)
        OR (event_kind='CLINIC_REVERSAL' AND reverses_event_id IS NOT NULL AND source_allocation_id IS NULL
            AND funding_reason IS NOT NULL AND length(btrim(funding_reason)) BETWEEN 1 AND 500
            AND evidence_reference IS NOT NULL AND length(btrim(evidence_reference)) BETWEEN 1 AND 200
            AND collected_irr=0 AND delta_irr<0 AND clinic_funded_irr=cumulative_irr)
      ),
      ADD CONSTRAINT share_realization_linked_origin
      FOREIGN KEY (tenant_id,terms_id,invoice_line_id,reverses_event_id)
      REFERENCES public.revenue_share_realization_events(tenant_id,terms_id,invoice_line_id,id);
  END IF;
END $$;

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['revenue_share_performed_terms', 'revenue_share_realization_events',
    'invoice_line_share_policies','invoice_shared_share_plans','invoice_shared_share_members']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, db_app_runtime', relation);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO db_app_runtime', relation);
    EXECUTE format('DROP POLICY IF EXISTS share_tenant ON public.%I', relation);
    EXECUTE format(
      'CREATE POLICY share_tenant ON public.%I TO db_app_runtime USING
       (tenant_id=NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK
       (tenant_id=NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', relation
    );
    EXECUTE format('DROP POLICY IF EXISTS share_maintenance ON public.%I', relation);
    EXECUTE format(
      'CREATE POLICY share_maintenance ON public.%I TO db_migrator USING (true) WITH CHECK (true)', relation
    );
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.ops_effective_share_rule(p_tenant uuid,p_staff uuid,p_service uuid,p_at timestamptz)
RETURNS SETOF public.practitioner_share_rule_versions
LANGUAGE sql SECURITY INVOKER STABLE SET search_path=pg_catalog,public AS $$
  SELECT latest.* FROM (
    SELECT DISTINCT ON (r.service_id) r.*
    FROM public.practitioner_share_rule_versions r
    WHERE r.tenant_id=p_tenant AND r.staff_profile_id=p_staff
      AND (r.service_id IS NULL OR r.service_id=p_service) AND r.created_at_utc<=p_at
    ORDER BY r.service_id,r.version DESC
  ) latest WHERE latest.is_active ORDER BY latest.service_id NULLS LAST LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.ops_effective_share_rule(uuid,uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ops_effective_share_rule(uuid,uuid,uuid,timestamptz) TO db_app_runtime;

CREATE OR REPLACE FUNCTION public.ops_sync_performed_share(
  p_tenant uuid, p_appointment uuid, p_allocation uuid,
  p_actor uuid, p_shift uuid, p_correlation uuid, p_at timestamptz
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  v_record uuid;
  v_performed_at timestamptz;
  v_posted_at timestamptz;
  v_line public.invoice_lines%ROWTYPE;
  v_line_count integer;
  v_terms record;
  v_prior public.revenue_share_realization_events%ROWTYPE;
  v_basis numeric;
  v_denominator numeric;
  v_collected numeric;
  v_contract numeric;
  v_realized numeric;
  v_sum_contract numeric := 0;
  v_sum_realized numeric := 0;
  v_count integer := 0;
  v_event_kind text;
  v_plan public.invoice_shared_share_plans%ROWTYPE;
  v_targets bigint[];
  v_distribution bigint[];
  v_target_total numeric;
BEGIN
  -- The appointment lock serializes performance, posting, allocation and reversal for this service.
  PERFORM 1 FROM public.appointments WHERE tenant_id=p_tenant AND id=p_appointment FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT id, occurred_at_utc INTO v_record, v_performed_at FROM public.effective_service_records
  WHERE tenant_id=p_tenant AND appointment_id=p_appointment AND record_kind='PERFORMED';
  IF NOT EXISTS (SELECT 1 FROM public.revenue_share_performed_terms
                 WHERE tenant_id=p_tenant AND service_record_id=v_record) THEN RETURN; END IF;

  SELECT count(*) INTO v_line_count FROM public.invoice_lines l
  JOIN public.invoice_documents d ON d.tenant_id=l.tenant_id AND d.id=l.invoice_id
  WHERE l.tenant_id=p_tenant AND l.line_status='ACTIVE' AND l.line_kind='SERVICE'
    AND (l.appointment_id=p_appointment OR l.service_record_id=v_record) AND d.status='POSTED';
  IF v_line_count=0 THEN RETURN; END IF;
  IF v_line_count<>1 THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Multiple posted charges for the performed service';
  END IF;
  SELECT l.* INTO STRICT v_line FROM public.invoice_lines l
  JOIN public.invoice_documents d ON d.tenant_id=l.tenant_id AND d.id=l.invoice_id
  WHERE l.tenant_id=p_tenant AND l.line_status='ACTIVE' AND l.line_kind='SERVICE'
    AND (l.appointment_id=p_appointment OR l.service_record_id=v_record) AND d.status='POSTED';
  SELECT posted_at_utc INTO STRICT v_posted_at FROM public.invoice_documents
    WHERE tenant_id=p_tenant AND id=v_line.invoice_id;
  IF p_allocation IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.receipt_allocations
    WHERE tenant_id=p_tenant AND invoice_line_id=v_line.id AND id=p_allocation
  ) THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Allocation belongs to a different charge';
  END IF;
  IF v_line.gross_service_amount<0 OR v_line.patient_payable_amount<0
    OR v_line.patient_payable_amount<>v_line.gross_service_amount-v_line.discount_amount
    OR EXISTS (SELECT 1 FROM public.financial_adjustments WHERE tenant_id=p_tenant AND invoice_line_id=v_line.id)
    OR EXISTS (SELECT 1 FROM public.revenue_share_allocations WHERE tenant_id=p_tenant AND invoice_line_id=v_line.id)
  THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Unsupported share basis on the posted service line';
  END IF;
  -- Genuine zero-gross service does not establish a positive share or a divisor.
  IF v_line.gross_service_amount=0 THEN RETURN; END IF;

  SELECT COALESCE(sum(CASE WHEN allocation_kind='APPLY' THEN amount_irr ELSE -amount_irr END), 0)
    INTO v_collected FROM public.receipt_allocations
    WHERE tenant_id=p_tenant AND invoice_id=v_line.invoice_id AND invoice_line_id=v_line.id;
  IF v_collected<0 OR v_collected>v_line.patient_payable_amount THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Net collection is outside the frozen share basis';
  END IF;
  SELECT p.* INTO v_plan FROM public.invoice_shared_share_plans p
    WHERE p.tenant_id=p_tenant AND p.invoice_line_id=v_line.id
      AND EXISTS (SELECT 1 FROM public.revenue_share_performed_terms t
                  WHERE t.tenant_id=p_tenant AND t.service_record_id=v_record AND t.shared_plan_id=p.id);
  IF v_plan.id IS NOT NULL THEN
    IF (v_plan.gross_irr,v_plan.payable_irr)<>(v_line.gross_service_amount,v_line.patient_payable_amount) THEN
      RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Posted amounts differ from the frozen shared plan';
    END IF;
    SELECT array_agg(m.contractual_irr ORDER BY m.ordinal),sum(m.contractual_irr)
      INTO v_targets,v_target_total FROM public.invoice_shared_share_members m
      WHERE m.tenant_id=p_tenant AND m.plan_id=v_plan.id;
    IF v_plan.payable_irr > 0 THEN
      v_distribution := public.ops_allocate_frozen_pool(
        div(2*v_target_total*v_collected+v_plan.payable_irr,2*v_plan.payable_irr::numeric)::bigint,v_targets
      );
    END IF;
  END IF;
  FOR v_terms IN
    SELECT t.id, r.rule_kind, r.rule_value, coalesce(p.selected_policy,r.discount_policy) AS discount_policy,
      p.invoice_line_id AS policy_line,t.shared_plan_id,m.ordinal,m.contractual_irr AS shared_contract
    FROM public.revenue_share_performed_terms t JOIN public.practitioner_share_rule_versions r
      ON r.tenant_id=t.tenant_id AND r.id=t.rule_id
    LEFT JOIN public.invoice_line_share_policies p ON p.tenant_id=t.tenant_id AND p.id=t.policy_override_id
    LEFT JOIN public.invoice_shared_share_members m ON m.tenant_id=t.tenant_id
      AND m.plan_id=t.shared_plan_id AND m.staff_profile_id=t.staff_profile_id
    WHERE t.tenant_id=p_tenant AND t.service_record_id=v_record
    ORDER BY t.staff_profile_id
  LOOP
    IF v_terms.policy_line IS NOT NULL AND v_terms.policy_line<>v_line.id THEN
      RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Frozen discount terms belong to a different charge';
    END IF;
    IF v_terms.shared_plan_id IS DISTINCT FROM v_plan.id THEN
      RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Frozen shared plan belongs to a different charge';
    END IF;
    IF v_plan.id IS NOT NULL THEN
      v_contract := v_terms.shared_contract;
    ELSE
      IF v_terms.rule_kind='FIXED_IRR' AND v_terms.rule_value>v_line.gross_service_amount THEN
      RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Fixed share exceeds the gross tariff';
      END IF;
      v_basis := CASE WHEN v_terms.discount_policy='AFFECTS_SHARE' THEN v_line.patient_payable_amount
                    ELSE v_line.gross_service_amount END;
      v_denominator := CASE WHEN v_terms.rule_kind='FIXED_IRR' THEN v_line.gross_service_amount ELSE 10000 END;
      v_contract := CASE
        WHEN v_terms.rule_kind='FIXED_IRR' AND v_terms.discount_policy='CLINIC_FUNDED'
        THEN v_terms.rule_value
        ELSE div(2*v_terms.rule_value::numeric*v_basis+v_denominator, 2*v_denominator)
      END;
    END IF;
    v_event_kind := 'ORDINARY';
    IF v_line.patient_payable_amount=0 THEN
      v_realized := v_contract;
      IF v_contract>0 THEN
        IF p_allocation IS NOT NULL THEN
          RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Zero-payable funding has no patient allocation';
        END IF;
        v_event_kind := 'CLINIC_ORIGIN';
      END IF;
    ELSIF v_plan.id IS NOT NULL THEN
      v_realized := v_distribution[v_terms.ordinal];
    ELSE
      v_realized := div(2*v_contract*v_collected+v_line.patient_payable_amount,
                        2*v_line.patient_payable_amount::numeric);
    END IF;
    v_sum_contract := v_sum_contract + v_contract;
    v_sum_realized := v_sum_realized + v_realized;
    v_count := v_count + 1;
    SELECT * INTO v_prior FROM public.revenue_share_realization_events
    WHERE tenant_id=p_tenant AND terms_id=v_terms.id ORDER BY position DESC LIMIT 1;
    IF FOUND AND v_prior.invoice_line_id<>v_line.id THEN
      RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='The performed service already has a frozen charge';
    END IF;
    IF v_prior.id IS NULL OR p_allocation IS NOT NULL THEN
      INSERT INTO public.revenue_share_realization_events (
        id,tenant_id,terms_id,invoice_line_id,source_allocation_id,contractual_irr,collected_irr,
        cumulative_irr,delta_irr,clinic_funded_irr,operator_user_id,shift_id,correlation_id,occurred_at_utc,event_kind
      ) VALUES (
        gen_random_uuid(),p_tenant,v_terms.id,v_line.id,p_allocation,v_contract,v_collected,
        v_realized,v_realized-COALESCE(v_prior.cumulative_irr,0),greatest(v_realized-v_collected,0),
        p_actor,p_shift,p_correlation,
        CASE WHEN v_event_kind='CLINIC_ORIGIN' THEN greatest(p_at,v_performed_at,v_posted_at) ELSE p_at END,
        v_event_kind
      );
    END IF;
  END LOOP;
  IF v_sum_contract>v_line.gross_service_amount OR
     (v_count>1 AND v_line.patient_payable_amount=0 AND v_sum_contract>coalesce(v_plan.clinic_limit_irr,0)) OR
     (v_count>1 AND v_line.patient_payable_amount>0
      AND (v_sum_contract>v_line.patient_payable_amount OR v_sum_realized>v_collected)) THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Combined beneficiary ceiling requires review';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ops_guard_share_funding_reversal() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  origin public.revenue_share_realization_events%ROWTYPE;
  remaining numeric;
BEGIN
  IF NEW.event_kind <> 'CLINIC_REVERSAL' THEN RETURN NEW; END IF;
  SELECT e.* INTO origin
  FROM public.revenue_share_realization_events e
  JOIN public.revenue_share_performed_terms t ON t.tenant_id=e.tenant_id AND t.id=e.terms_id
  JOIN public.service_records s ON s.tenant_id=t.tenant_id AND s.id=t.service_record_id
  JOIN public.appointments a ON a.tenant_id=s.tenant_id AND a.id=s.appointment_id
  WHERE e.tenant_id=NEW.tenant_id AND e.id=NEW.reverses_event_id AND e.event_kind='CLINIC_ORIGIN'
  FOR UPDATE OF a;
  IF NOT FOUND OR NEW.contractual_irr<>origin.contractual_irr OR NEW.occurred_at_utc<origin.occurred_at_utc THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='No valid clinic funding origin for reversal';
  END IF;
  SELECT origin.delta_irr+coalesce(sum(e.delta_irr),0) INTO remaining
    FROM public.revenue_share_realization_events e
    WHERE e.tenant_id=NEW.tenant_id AND e.reverses_event_id=origin.id;
  IF NEW.delta_irr>=0 OR remaining+NEW.delta_irr<0 OR NEW.cumulative_irr<>remaining+NEW.delta_irr THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Clinic funding reversal exceeds current obligation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS share_guard_funding_reversal ON public.revenue_share_realization_events;
CREATE TRIGGER share_guard_funding_reversal BEFORE INSERT ON public.revenue_share_realization_events
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_share_funding_reversal();

CREATE OR REPLACE FUNCTION public.ops_freeze_performed_share() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  plan uuid;
  expected_resources uuid[];
  plan_count integer;
BEGIN
  IF NEW.record_kind<>'PERFORMED' OR NEW.appointment_id IS NULL THEN RETURN NEW; END IF;
  SELECT (array_agg(p.id))[1],count(*) INTO plan,plan_count FROM public.invoice_shared_share_plans p
    JOIN public.invoice_lines l ON l.tenant_id=p.tenant_id AND l.id=p.invoice_line_id AND l.line_status='ACTIVE'
    JOIN public.invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id AND i.status IN ('DRAFT','POSTED')
    WHERE p.tenant_id=NEW.tenant_id AND l.appointment_id=NEW.appointment_id;
  IF plan_count>1 THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Only one shared plan is allowed per performed service';
  END IF;
  IF plan IS NOT NULL THEN
    SELECT p.provider_resources INTO STRICT expected_resources FROM public.invoice_shared_share_plans p
      WHERE p.tenant_id=NEW.tenant_id AND p.id=plan;
    IF expected_resources IS DISTINCT FROM ARRAY(
      SELECT a.resource_id FROM public.appointment_resource_allocations a
      JOIN public.bookable_resources r ON r.tenant_id=a.tenant_id AND r.id=a.resource_id
      WHERE a.tenant_id=NEW.tenant_id AND a.appointment_id=NEW.appointment_id AND r.resource_type='PRACTITIONER'
      ORDER BY a.resource_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Performed participants differ from frozen shared plan';
    END IF;
    INSERT INTO public.revenue_share_performed_terms
      (id,tenant_id,service_record_id,staff_profile_id,rule_id,policy_override_id,shared_plan_id)
    SELECT gen_random_uuid(),m.tenant_id,NEW.id,m.staff_profile_id,m.rule_id,m.policy_override_id,plan
      FROM public.invoice_shared_share_members m WHERE m.tenant_id=NEW.tenant_id AND m.plan_id=plan;
  ELSE
  INSERT INTO public.revenue_share_performed_terms(id,tenant_id,service_record_id,staff_profile_id,rule_id,policy_override_id)
  SELECT gen_random_uuid(),NEW.tenant_id,NEW.id,mapping.staff_profile_id,
    coalesce(election.rule_id,effective.id),election.id
  FROM public.appointment_resource_allocations a
  JOIN public.staff_practitioner_resources mapping
    ON mapping.tenant_id=a.tenant_id AND mapping.bookable_resource_id=a.resource_id
  LEFT JOIN LATERAL public.ops_effective_share_rule(NEW.tenant_id,mapping.staff_profile_id,NEW.service_id,NEW.occurred_at_utc)
    effective ON true
  LEFT JOIN LATERAL (
    SELECT latest.id,latest.rule_id FROM (
      SELECT e.id,e.rule_id,e.selected_policy
      FROM public.invoice_line_share_policies e
      JOIN public.invoice_lines l ON l.tenant_id=e.tenant_id AND l.id=e.invoice_line_id
      JOIN public.invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
      WHERE e.tenant_id=NEW.tenant_id AND e.staff_profile_id=mapping.staff_profile_id
        AND l.appointment_id=NEW.appointment_id AND l.line_status='ACTIVE' AND i.status IN ('DRAFT','POSTED')
        AND e.recorded_at_utc<=NEW.occurred_at_utc
      ORDER BY e.recorded_at_utc DESC,e.id DESC LIMIT 1
    ) latest WHERE latest.selected_policy<>'INHERIT'
  ) election ON true
  WHERE a.tenant_id=NEW.tenant_id AND a.appointment_id=NEW.appointment_id
    AND (election.id IS NOT NULL OR (mapping.is_active AND effective.rule_value>0));
  END IF;
  PERFORM public.ops_sync_performed_share(NEW.tenant_id,NEW.appointment_id,NULL,
    NEW.operator_user_id,NULL,NEW.id,NEW.occurred_at_utc);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.ops_share_after_posting() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE appointment uuid;
BEGIN
  FOR appointment IN
    SELECT DISTINCT COALESCE(l.appointment_id,s.appointment_id) AS appointment_id
    FROM public.invoice_lines l LEFT JOIN public.service_records s
      ON s.tenant_id=l.tenant_id AND s.id=l.service_record_id
    WHERE l.tenant_id=NEW.tenant_id AND l.invoice_id=NEW.id AND l.line_status='ACTIVE'
    ORDER BY appointment_id
  LOOP
    IF appointment IS NOT NULL THEN
      PERFORM public.ops_sync_performed_share(NEW.tenant_id,appointment,NULL,
        NEW.posted_by_user_id,NULL,NEW.id,NEW.posted_at_utc);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.ops_share_after_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE appointment uuid;
DECLARE source_shift uuid;
BEGIN
  SELECT COALESCE(l.appointment_id,s.appointment_id),
         CASE WHEN NEW.allocation_kind='APPLY' THEN r.shift_id END INTO appointment,source_shift
  FROM public.invoice_lines l LEFT JOIN public.service_records s
    ON s.tenant_id=l.tenant_id AND s.id=l.service_record_id
  JOIN public.payment_receipts r ON r.tenant_id=l.tenant_id AND r.id=NEW.receipt_id
  WHERE l.tenant_id=NEW.tenant_id AND l.id=NEW.invoice_line_id;
  IF appointment IS NOT NULL THEN
    PERFORM public.ops_sync_performed_share(NEW.tenant_id,appointment,NEW.id,
      NEW.operator_user_id,source_shift,NEW.correlation_id,NEW.occurred_at_utc);
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.ops_guard_frozen_share_price() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE appointment uuid;
DECLARE line_kind text;
BEGIN
  SELECT COALESCE(l.appointment_id,s.appointment_id),l.line_kind INTO appointment,line_kind
  FROM public.invoice_lines l LEFT JOIN public.service_records s
    ON s.tenant_id=l.tenant_id AND s.id=l.service_record_id
  WHERE l.tenant_id=NEW.tenant_id AND l.id=NEW.invoice_line_id;
  IF appointment IS NOT NULL THEN
    PERFORM 1 FROM public.appointments WHERE tenant_id=NEW.tenant_id AND id=appointment FOR UPDATE;
  END IF;
  -- The separately guarded typed package cancellation reconciles through allocation reversals.
  IF line_kind='PACKAGE' OR NEW.reason_code='PERFORMANCE_CORRECTION' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.revenue_share_realization_events
             WHERE tenant_id=NEW.tenant_id AND invoice_line_id=NEW.invoice_line_id) THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='A frozen share requires an approved posted price correction';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS share_terms_on_performance ON public.service_records;
CREATE TRIGGER share_terms_on_performance AFTER INSERT ON public.service_records
  FOR EACH ROW EXECUTE FUNCTION public.ops_freeze_performed_share();
DROP TRIGGER IF EXISTS share_terms_on_posting ON public.invoice_documents;
CREATE TRIGGER share_terms_on_posting AFTER UPDATE OF status ON public.invoice_documents
  FOR EACH ROW WHEN (OLD.status='DRAFT' AND NEW.status='POSTED')
  EXECUTE FUNCTION public.ops_share_after_posting();
DROP TRIGGER IF EXISTS share_realization_on_allocation ON public.receipt_allocations;
CREATE TRIGGER share_realization_on_allocation AFTER INSERT ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.ops_share_after_allocation();
DROP TRIGGER IF EXISTS share_guard_on_price_adjustment ON public.financial_adjustments;
CREATE TRIGGER share_guard_on_price_adjustment BEFORE INSERT ON public.financial_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_frozen_share_price();

REVOKE ALL ON FUNCTION public.ops_sync_performed_share(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ops_sync_performed_share(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz) TO db_app_runtime;
