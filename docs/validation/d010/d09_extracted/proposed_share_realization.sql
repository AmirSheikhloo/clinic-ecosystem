-- Disposable post-performance extension of the existing revenue-share ledger.
-- Existing draft allocations, posted invoices, receipts, and share adjustments remain immutable.
CREATE UNIQUE INDEX IF NOT EXISTS share_rule_tenant_id_uq
  ON public.practitioner_share_rule_versions(tenant_id, id);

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
  UNIQUE NULLS NOT DISTINCT (tenant_id, terms_id, source_allocation_id),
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

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['revenue_share_performed_terms', 'revenue_share_realization_events']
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

CREATE OR REPLACE FUNCTION public.ops_sync_performed_share(
  p_tenant uuid, p_appointment uuid, p_allocation uuid,
  p_actor uuid, p_shift uuid, p_correlation uuid, p_at timestamptz
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  v_record uuid;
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
BEGIN
  -- The appointment lock serializes performance, posting, allocation and reversal for this service.
  PERFORM 1 FROM public.appointments WHERE tenant_id=p_tenant AND id=p_appointment FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT id INTO v_record FROM public.service_records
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
  IF p_allocation IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.receipt_allocations
    WHERE tenant_id=p_tenant AND invoice_line_id=v_line.id AND id=p_allocation
  ) THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Allocation belongs to a different charge';
  END IF;
  IF v_line.gross_service_amount<=0 OR v_line.patient_payable_amount<0
    OR v_line.patient_payable_amount<>v_line.gross_service_amount-v_line.discount_amount
    OR EXISTS (SELECT 1 FROM public.financial_adjustments WHERE tenant_id=p_tenant AND invoice_line_id=v_line.id)
    OR EXISTS (SELECT 1 FROM public.revenue_share_allocations WHERE tenant_id=p_tenant AND invoice_line_id=v_line.id)
  THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Unsupported share basis on the posted service line';
  END IF;

  SELECT COALESCE(sum(CASE WHEN allocation_kind='APPLY' THEN amount_irr ELSE -amount_irr END), 0)
    INTO v_collected FROM public.receipt_allocations
    WHERE tenant_id=p_tenant AND invoice_id=v_line.invoice_id AND invoice_line_id=v_line.id;
  IF v_collected<0 OR v_collected>v_line.patient_payable_amount THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Net collection is outside the frozen share basis';
  END IF;
  FOR v_terms IN
    SELECT t.id, r.rule_kind, r.rule_value, r.discount_policy
    FROM public.revenue_share_performed_terms t JOIN public.practitioner_share_rule_versions r
      ON r.tenant_id=t.tenant_id AND r.id=t.rule_id
    WHERE t.tenant_id=p_tenant AND t.service_record_id=v_record
    ORDER BY t.staff_profile_id
  LOOP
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
    IF v_line.patient_payable_amount=0 THEN
      IF v_contract<>0 THEN
        RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='An unfunded zero-payable share requires approval';
      END IF;
      v_realized := 0;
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
        cumulative_irr,delta_irr,clinic_funded_irr,operator_user_id,shift_id,correlation_id,occurred_at_utc
      ) VALUES (
        gen_random_uuid(),p_tenant,v_terms.id,v_line.id,p_allocation,v_contract,v_collected,
        v_realized,v_realized-COALESCE(v_prior.cumulative_irr,0),greatest(v_realized-v_collected,0),
        p_actor,p_shift,p_correlation,p_at
      );
    END IF;
  END LOOP;
  IF v_sum_contract>v_line.gross_service_amount OR
     (v_count>1 AND (v_sum_contract>v_line.patient_payable_amount OR v_sum_realized>v_collected)) THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Combined beneficiary ceiling requires review';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ops_freeze_performed_share() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.record_kind<>'PERFORMED' OR NEW.appointment_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.revenue_share_performed_terms(id,tenant_id,service_record_id,staff_profile_id,rule_id)
  SELECT gen_random_uuid(), NEW.tenant_id, NEW.id, mapping.staff_profile_id, effective.id
  FROM public.appointment_resource_allocations a
  JOIN public.staff_practitioner_resources mapping
    ON mapping.tenant_id=a.tenant_id AND mapping.bookable_resource_id=a.resource_id AND mapping.is_active
  JOIN LATERAL (
    SELECT id, rule_value FROM (
      SELECT DISTINCT ON (r.service_id) r.id,r.is_active,r.service_id,r.rule_value
      FROM public.practitioner_share_rule_versions r
      WHERE r.tenant_id=NEW.tenant_id AND r.staff_profile_id=mapping.staff_profile_id
        AND (r.service_id IS NULL OR r.service_id=NEW.service_id) AND r.created_at_utc<=NEW.occurred_at_utc
      ORDER BY r.service_id, r.version DESC
    ) latest WHERE is_active ORDER BY service_id NULLS LAST LIMIT 1
  ) effective ON effective.rule_value>0
  WHERE a.tenant_id=NEW.tenant_id AND a.appointment_id=NEW.appointment_id;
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
BEGIN
  SELECT COALESCE(l.appointment_id,s.appointment_id) INTO appointment
  FROM public.invoice_lines l LEFT JOIN public.service_records s
    ON s.tenant_id=l.tenant_id AND s.id=l.service_record_id
  WHERE l.tenant_id=NEW.tenant_id AND l.id=NEW.invoice_line_id;
  IF appointment IS NOT NULL THEN
    PERFORM 1 FROM public.appointments WHERE tenant_id=NEW.tenant_id AND id=appointment FOR UPDATE;
  END IF;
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
