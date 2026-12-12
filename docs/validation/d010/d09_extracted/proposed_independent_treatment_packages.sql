-- Independent single-patient commercial packages in the disposable preview.
-- The clinical course prepaid flag and all original payment/receipt gates stay intact.
DO $$
DECLARE clause text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.invoice_lines'::regclass
                 AND conname='ops_invoice_line_kind') THEN
    FOR clause IN SELECT conname FROM pg_constraint
      WHERE conrelid='public.invoice_lines'::regclass AND contype='c'
        AND pg_get_constraintdef(oid) LIKE '%line_kind%' AND pg_get_constraintdef(oid) LIKE '%SERVICE%'
        AND pg_get_constraintdef(oid) LIKE '%ITEM%'
    LOOP
      EXECUTE format('ALTER TABLE public.invoice_lines DROP CONSTRAINT %I',clause);
    END LOOP;
    ALTER TABLE public.invoice_lines ADD CONSTRAINT ops_invoice_line_kind CHECK (
      (line_kind='SERVICE' AND service_id IS NOT NULL AND billable_item_id IS NULL
        AND (appointment_id IS NOT NULL OR service_record_id IS NOT NULL OR NULLIF(btrim(charge_without_service_reason),'') IS NOT NULL))
      OR (line_kind='ITEM' AND billable_item_id IS NOT NULL AND service_id IS NULL AND service_record_id IS NULL
          AND appointment_id IS NULL AND charge_without_service_reason IS NULL)
      OR (line_kind='PACKAGE' AND billable_item_id IS NULL AND service_id IS NULL AND service_record_id IS NULL
          AND appointment_id IS NULL AND practitioner_mapping_id IS NULL AND charge_without_service_reason IS NULL
          AND quantity_scaled=1 AND quantity_scale=0 AND gross_service_amount=unit_price_irr AND gross_service_amount>0
          AND discount_amount=0 AND subsidy_amount=0 AND rounding_reduction_amount=0 AND rounding_surcharge_amount=0
          AND basic_insurance_expected_share=0 AND supplementary_insurance_expected_share=0
          AND patient_payable_amount=gross_service_amount)
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.treatment_package_agreements (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  department_id uuid,
  course_id uuid,
  invoice_id uuid NOT NULL,
  invoice_line_id uuid NOT NULL,
  agreement_reference text NOT NULL CHECK (length(btrim(agreement_reference)) BETWEEN 1 AND 160),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  agreed_irr bigint NOT NULL CHECK (agreed_irr>0),
  maximum_cancellation_fee_irr bigint NOT NULL CHECK (maximum_cancellation_fee_irr BETWEEN 0 AND agreed_irr),
  units_count integer NOT NULL CHECK (units_count BETWEEN 1 AND 100),
  expires_on_tehran date,
  contract_version text NOT NULL DEFAULT 'preview-v1' CHECK (contract_version='preview-v1'),
  operator_user_id uuid NOT NULL,
  recorded_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,patient_id,agreement_reference),
  UNIQUE (tenant_id,invoice_id),
  UNIQUE (tenant_id,invoice_line_id),
  FOREIGN KEY (tenant_id,invoice_id,patient_id) REFERENCES public.invoice_documents(tenant_id,id,beneficiary_patient_id),
  FOREIGN KEY (tenant_id,invoice_id,invoice_line_id) REFERENCES public.invoice_lines(tenant_id,invoice_id,id),
  FOREIGN KEY (tenant_id,department_id) REFERENCES public.departments(tenant_id,id),
  FOREIGN KEY (tenant_id,course_id) REFERENCES public.treatment_courses(tenant_id,id),
  FOREIGN KEY (tenant_id,operator_user_id) REFERENCES public.user_accounts(tenant_id,id)
);

CREATE TABLE IF NOT EXISTS public.treatment_package_units (
  tenant_id uuid NOT NULL,
  package_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 100),
  service_id uuid NOT NULL,
  weight bigint NOT NULL CHECK (weight>0),
  value_irr bigint NOT NULL CHECK (value_irr>=0),
  PRIMARY KEY (tenant_id,package_id,ordinal),
  FOREIGN KEY (tenant_id,package_id) REFERENCES public.treatment_package_agreements(tenant_id,id),
  FOREIGN KEY (tenant_id,service_id) REFERENCES public.services(tenant_id,id)
);

CREATE TABLE IF NOT EXISTS public.treatment_package_uses (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  package_id uuid NOT NULL,
  unit_ordinal integer NOT NULL,
  service_record_id uuid NOT NULL,
  operator_user_id uuid NOT NULL,
  recorded_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,service_record_id),
  UNIQUE (tenant_id,package_id,unit_ordinal),
  FOREIGN KEY (tenant_id,package_id,unit_ordinal) REFERENCES public.treatment_package_units(tenant_id,package_id,ordinal),
  FOREIGN KEY (tenant_id,service_record_id) REFERENCES public.service_records(tenant_id,id),
  FOREIGN KEY (tenant_id,operator_user_id) REFERENCES public.user_accounts(tenant_id,id)
);

CREATE TABLE IF NOT EXISTS public.treatment_package_cancellations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  package_id uuid NOT NULL,
  used_irr bigint NOT NULL CHECK (used_irr>=0),
  fee_irr bigint NOT NULL CHECK (fee_irr>=0),
  retained_irr bigint NOT NULL CHECK (retained_irr::numeric=used_irr::numeric+fee_irr),
  released_irr bigint NOT NULL CHECK (released_irr>=0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  operator_user_id uuid NOT NULL,
  recorded_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id,package_id),
  FOREIGN KEY (tenant_id,package_id) REFERENCES public.treatment_package_agreements(tenant_id,id),
  FOREIGN KEY (tenant_id,operator_user_id) REFERENCES public.user_accounts(tenant_id,id)
);

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['treatment_package_agreements','treatment_package_units',
      'treatment_package_uses','treatment_package_cancellations']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,db_app_runtime',relation);
    EXECUTE format('GRANT SELECT,INSERT ON public.%I TO db_app_runtime',relation);
    EXECUTE format('DROP POLICY IF EXISTS package_runtime ON public.%I',relation);
    EXECUTE format('CREATE POLICY package_runtime ON public.%I TO db_app_runtime
      USING (tenant_id=nullif(current_setting(''app.current_tenant_id'',true),'''')::uuid)
      WITH CHECK (tenant_id=nullif(current_setting(''app.current_tenant_id'',true),'''')::uuid)',relation);
    EXECUTE format('DROP POLICY IF EXISTS package_maintenance ON public.%I',relation);
    EXECUTE format('CREATE POLICY package_maintenance ON public.%I TO db_migrator
      USING (true) WITH CHECK (true)',relation);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.ops_guard_package_unit_totals() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  package public.treatment_package_agreements%ROWTYPE;
  totals record;
BEGIN
  SELECT * INTO STRICT package FROM public.treatment_package_agreements
    WHERE tenant_id=NEW.tenant_id AND id=CASE WHEN TG_TABLE_NAME='treatment_package_agreements'
      THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'package_id')::uuid END;
  SELECT count(*) AS n,max(ordinal) AS last_ordinal,sum(value_irr) AS amount INTO totals
    FROM public.treatment_package_units WHERE tenant_id=package.tenant_id AND package_id=package.id;
  IF totals.n<>package.units_count OR totals.last_ordinal<>package.units_count OR totals.amount<>package.agreed_irr
    OR NOT EXISTS (SELECT 1 FROM public.invoice_lines l
      WHERE l.tenant_id=package.tenant_id AND l.id=package.invoice_line_id AND l.line_kind='PACKAGE'
        AND l.gross_service_amount=package.agreed_irr AND l.department_id IS NOT DISTINCT FROM package.department_id) THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Package units do not match the frozen charge';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS package_terms_final ON public.treatment_package_agreements;
CREATE CONSTRAINT TRIGGER package_terms_final AFTER INSERT ON public.treatment_package_agreements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_guard_package_unit_totals();
DROP TRIGGER IF EXISTS package_units_final ON public.treatment_package_units;
CREATE CONSTRAINT TRIGGER package_units_final AFTER INSERT ON public.treatment_package_units
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_guard_package_unit_totals();

CREATE OR REPLACE FUNCTION public.ops_guard_independent_service_for_package() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE appointment uuid;
BEGIN
  IF NEW.line_kind<>'SERVICE' THEN RETURN NEW; END IF;
  SELECT coalesce(NEW.appointment_id,s.appointment_id) INTO appointment
    FROM (SELECT 1) seed LEFT JOIN public.service_records s ON s.tenant_id=NEW.tenant_id AND s.id=NEW.service_record_id;
  IF appointment IS NOT NULL THEN
    PERFORM id FROM public.appointments WHERE tenant_id=NEW.tenant_id AND id=appointment FOR UPDATE;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.effective_package_uses u
    JOIN public.service_records s ON s.tenant_id=u.tenant_id AND s.id=u.service_record_id
    WHERE u.tenant_id=NEW.tenant_id AND (s.id=NEW.service_record_id OR s.appointment_id=appointment)
  ) THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Treatment already uses a commercial package'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS package_guard_no_duplicate_service ON public.invoice_lines;
CREATE TRIGGER package_guard_no_duplicate_service BEFORE INSERT OR UPDATE OF appointment_id,service_record_id,line_kind
  ON public.invoice_lines FOR EACH ROW EXECUTE FUNCTION public.ops_guard_independent_service_for_package();

ALTER TABLE public.revenue_share_realization_events ADD COLUMN IF NOT EXISTS package_use_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.revenue_share_realization_events'::regclass
                 AND conname='share_realization_package_use') THEN
    ALTER TABLE public.revenue_share_realization_events ADD CONSTRAINT share_realization_package_use
      FOREIGN KEY (tenant_id,package_use_id) REFERENCES public.treatment_package_uses(tenant_id,id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ops_guard_package_use() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  package public.treatment_package_agreements%ROWTYPE;
  performed public.service_records%ROWTYPE;
  invoice_status text;
  booking_department uuid;
BEGIN
  SELECT * INTO STRICT package FROM public.treatment_package_agreements
    WHERE tenant_id=NEW.tenant_id AND id=NEW.package_id;
  SELECT * INTO STRICT performed FROM public.service_records WHERE tenant_id=NEW.tenant_id AND id=NEW.service_record_id;
  SELECT department_id INTO booking_department FROM public.appointments
    WHERE tenant_id=NEW.tenant_id AND id=performed.appointment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Package use requires a performed appointment'; END IF;
  SELECT status INTO STRICT invoice_status FROM public.invoice_documents
    WHERE tenant_id=NEW.tenant_id AND id=package.invoice_id FOR UPDATE;
  IF invoice_status<>'POSTED' OR performed.record_kind<>'PERFORMED'
    OR performed.patient_id<>package.patient_id OR booking_department IS DISTINCT FROM package.department_id
    OR (booking_department IS NOT NULL AND performed.department_id IS DISTINCT FROM booking_department)
    OR performed.occurred_at_utc>NEW.recorded_at_utc
    OR (package.expires_on_tehran IS NOT NULL AND
        (performed.occurred_at_utc AT TIME ZONE 'Asia/Tehran')::date>package.expires_on_tehran)
    OR EXISTS (SELECT 1 FROM public.treatment_package_cancellations c
               WHERE c.tenant_id=package.tenant_id AND c.package_id=package.id)
    OR NOT EXISTS (SELECT 1 FROM public.treatment_package_units u
                   WHERE u.tenant_id=package.tenant_id AND u.package_id=package.id
                     AND u.ordinal=NEW.unit_ordinal AND u.service_id=performed.service_id)
    OR (package.course_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.treatment_course_sessions s WHERE s.tenant_id=package.tenant_id
        AND s.course_id=package.course_id AND s.service_record_id=performed.id AND s.status='COMPLETED'))
    OR EXISTS (SELECT 1 FROM public.invoice_lines l JOIN public.invoice_documents i
               ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
               WHERE l.tenant_id=NEW.tenant_id AND l.line_kind='SERVICE' AND l.line_status='ACTIVE'
                 AND i.status IN ('DRAFT','POSTED')
                 AND (l.appointment_id=performed.appointment_id OR l.service_record_id=performed.id))
    OR EXISTS (SELECT 1 FROM public.effective_package_uses u
               WHERE u.tenant_id=NEW.tenant_id AND u.package_id=NEW.package_id AND u.unit_ordinal=NEW.unit_ordinal)
    OR EXISTS (SELECT 1 FROM public.effective_package_uses u JOIN public.service_records s
               ON s.tenant_id=u.tenant_id AND s.id=u.service_record_id
               WHERE u.tenant_id=NEW.tenant_id AND u.package_id=NEW.package_id
                 AND (s.occurred_at_utc,s.id)>(performed.occurred_at_utc,performed.id))
  THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Performed treatment is not eligible for this package'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS package_validate_use ON public.treatment_package_uses;
CREATE TRIGGER package_validate_use BEFORE INSERT ON public.treatment_package_uses
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_package_use();

CREATE OR REPLACE FUNCTION public.ops_sync_package_collections(
  tenant uuid, package_id_arg uuid, allocation uuid, actor uuid, shift uuid, correlation uuid, recognition timestamptz,
  correction_review uuid
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  package public.treatment_package_agreements%ROWTYPE;
  unit_use record;
  participant record;
  remaining bigint;
  covered bigint;
  targets bigint[];
  term_ids uuid[];
  target_total numeric;
  distribution bigint[];
  prior bigint;
  idx integer;
BEGIN
  SELECT * INTO STRICT package FROM public.treatment_package_agreements
    WHERE tenant_id=tenant AND id=package_id_arg;
  PERFORM id FROM public.invoice_documents WHERE tenant_id=tenant AND id=package.invoice_id FOR UPDATE;
  SELECT coalesce(sum(CASE WHEN allocation_kind='APPLY' THEN amount_irr ELSE -amount_irr END),0)
    INTO remaining FROM public.receipt_allocations WHERE tenant_id=tenant AND invoice_line_id=package.invoice_line_id;
  IF remaining<0 OR remaining>package.agreed_irr THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Package allocations exceed the contract';
  END IF;
  FOR unit_use IN
    SELECT u.id,u.service_record_id,u.recorded_at_utc,p.value_irr,s.occurred_at_utc
    FROM public.effective_package_uses u
    JOIN public.treatment_package_units p ON p.tenant_id=u.tenant_id
      AND p.package_id=u.package_id AND p.ordinal=u.unit_ordinal
    JOIN public.service_records s ON s.tenant_id=u.tenant_id AND s.id=u.service_record_id
    WHERE u.tenant_id=tenant AND u.package_id=package_id_arg ORDER BY s.occurred_at_utc,s.id
  LOOP
    covered := least(remaining,unit_use.value_irr);
    remaining := remaining-covered;
    IF unit_use.value_irr=0 THEN CONTINUE; END IF;
    SELECT array_agg(t.id ORDER BY t.staff_profile_id),array_agg(x.amount ORDER BY t.staff_profile_id),sum(x.amount)
      INTO term_ids,targets,target_total
      FROM public.revenue_share_performed_terms t JOIN public.practitioner_share_rule_versions r
        ON r.tenant_id=t.tenant_id AND r.id=t.rule_id
      CROSS JOIN LATERAL (SELECT CASE WHEN r.rule_kind='FIXED_IRR' THEN r.rule_value
        ELSE div(2*r.rule_value::numeric*unit_use.value_irr+10000,20000)::bigint END AS amount) x
      WHERE t.tenant_id=tenant AND t.service_record_id=unit_use.service_record_id;
    IF term_ids IS NULL THEN CONTINUE; END IF;
    IF target_total>unit_use.value_irr OR EXISTS (
      SELECT 1 FROM public.revenue_share_performed_terms t WHERE t.tenant_id=tenant AND t.id=ANY(term_ids)
        AND (t.shared_plan_id IS NOT NULL OR t.policy_override_id IS NOT NULL)
    ) THEN
      RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Performed share terms do not fit the frozen package unit';
    END IF;
    distribution := public.ops_allocate_frozen_pool(
      div(2*target_total*covered+unit_use.value_irr,2*unit_use.value_irr::numeric)::bigint,targets
    );
    FOR idx IN 1..cardinality(term_ids) LOOP
      SELECT cumulative_irr,invoice_line_id,package_use_id INTO participant
        FROM public.revenue_share_realization_events WHERE tenant_id=tenant AND terms_id=term_ids[idx]
        ORDER BY position DESC LIMIT 1;
      IF FOUND AND (participant.invoice_line_id<>package.invoice_line_id OR participant.package_use_id IS DISTINCT FROM unit_use.id) THEN
        RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='The treatment was previously recognized under a different charge';
      END IF;
      prior := coalesce(participant.cumulative_irr,0);
      IF (participant.invoice_line_id IS NULL AND allocation IS NULL AND correction_review IS NULL) OR distribution[idx]<>prior THEN
        INSERT INTO public.revenue_share_realization_events
          (id,tenant_id,terms_id,invoice_line_id,source_allocation_id,contractual_irr,collected_irr,
           cumulative_irr,delta_irr,clinic_funded_irr,operator_user_id,shift_id,correlation_id,occurred_at_utc,
           package_use_id,event_kind,performance_review_id)
        VALUES (gen_random_uuid(),tenant,term_ids[idx],package.invoice_line_id,allocation,targets[idx],covered,
          distribution[idx],distribution[idx]-prior,0,actor,shift,correlation,
          greatest(recognition,unit_use.occurred_at_utc,unit_use.recorded_at_utc),unit_use.id,
          CASE WHEN correction_review IS NULL THEN 'ORDINARY' ELSE 'PACKAGE_REBALANCE' END,correction_review);
      END IF;
    END LOOP;
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.ops_sync_package_collections(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz);
REVOKE ALL ON FUNCTION public.ops_sync_package_collections(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ops_sync_package_collections(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,uuid) TO db_app_runtime;

CREATE OR REPLACE FUNCTION public.ops_package_share_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE package uuid;
DECLARE shift uuid;
BEGIN
  IF TG_TABLE_NAME='treatment_package_uses' THEN
    PERFORM public.ops_sync_package_collections(NEW.tenant_id,NEW.package_id,NULL,
      NEW.operator_user_id,NULL,NEW.id,NEW.recorded_at_utc,NULL);
  ELSE
    SELECT id INTO package FROM public.treatment_package_agreements
      WHERE tenant_id=NEW.tenant_id AND invoice_line_id=NEW.invoice_line_id;
    IF package IS NOT NULL THEN
      IF NEW.allocation_kind='APPLY' THEN
        SELECT shift_id INTO shift FROM public.payment_receipts WHERE tenant_id=NEW.tenant_id AND id=NEW.receipt_id;
      END IF;
      PERFORM public.ops_sync_package_collections(NEW.tenant_id,package,NEW.id,
        NEW.operator_user_id,shift,NEW.correlation_id,NEW.occurred_at_utc,NULL);
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS package_shares_after_use ON public.treatment_package_uses;
CREATE TRIGGER package_shares_after_use AFTER INSERT ON public.treatment_package_uses
  FOR EACH ROW EXECUTE FUNCTION public.ops_package_share_trigger();
DROP TRIGGER IF EXISTS package_shares_after_allocation ON public.receipt_allocations;
CREATE TRIGGER package_shares_after_allocation AFTER INSERT ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.ops_package_share_trigger();

CREATE OR REPLACE FUNCTION public.ops_guard_package_cancellation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  package public.treatment_package_agreements%ROWTYPE;
  used bigint;
BEGIN
  SELECT * INTO STRICT package FROM public.treatment_package_agreements
    WHERE tenant_id=NEW.tenant_id AND id=NEW.package_id;
  PERFORM id FROM public.invoice_documents WHERE tenant_id=NEW.tenant_id AND id=package.invoice_id
    AND status='POSTED' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Package requires a posted invoice'; END IF;
  SELECT coalesce(sum(p.value_irr),0) INTO used FROM public.effective_package_uses u
    JOIN public.treatment_package_units p ON p.tenant_id=u.tenant_id AND p.package_id=u.package_id AND p.ordinal=u.unit_ordinal
    WHERE u.tenant_id=NEW.tenant_id AND u.package_id=package.id;
  IF NEW.used_irr<>used OR NEW.fee_irr<>least(package.maximum_cancellation_fee_irr,package.agreed_irr-used)
     OR NEW.retained_irr+NEW.released_irr<>package.agreed_irr THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Package cancellation differs from the frozen agreement';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS package_guard_cancellation ON public.treatment_package_cancellations;
CREATE TRIGGER package_guard_cancellation BEFORE INSERT ON public.treatment_package_cancellations
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_package_cancellation();

CREATE OR REPLACE FUNCTION public.ops_guard_package_adjustment() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  package public.treatment_package_agreements%ROWTYPE;
  used bigint;
  payable bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.invoice_lines WHERE tenant_id=NEW.tenant_id
                 AND id=NEW.invoice_line_id AND line_kind='PACKAGE') THEN RETURN NEW; END IF;
  SELECT * INTO STRICT package FROM public.treatment_package_agreements p
    WHERE p.tenant_id=NEW.tenant_id AND p.invoice_line_id=NEW.invoice_line_id;
  IF NEW.adjustment_kind<>'CHARGE_CANCELLATION' OR NEW.patient_delta_irr>=0
     OR NEW.basic_insurer_delta_irr<>0 OR NEW.supplementary_insurer_delta_irr<>0 THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Invalid package charge release';
  END IF;
  IF NEW.reason_code='PACKAGE_CANCELLATION' AND EXISTS (
    SELECT 1 FROM public.treatment_package_cancellations c
    WHERE c.tenant_id=NEW.tenant_id AND c.package_id=package.id AND c.id=NEW.correlation_id
      AND c.released_irr=-NEW.patient_delta_irr AND c.operator_user_id=NEW.operator_user_id
      AND c.recorded_at_utc=NEW.occurred_at_utc
  ) THEN RETURN NEW; END IF;
  IF NEW.reason_code='PACKAGE_PERFORMANCE_CORRECTION' AND EXISTS (
    SELECT 1 FROM public.appointment_performance_reviews r JOIN public.treatment_package_uses u
      ON u.tenant_id=r.tenant_id AND u.service_record_id=r.source_service_record_id
    JOIN public.treatment_package_cancellations c ON c.tenant_id=u.tenant_id AND c.package_id=u.package_id
    WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.correlation_id AND r.state='APPLIED' AND r.assessment='ERRONEOUS'
      AND u.package_id=package.id AND r.recorded_by_user_id=NEW.operator_user_id
      AND r.recorded_at_utc=NEW.occurred_at_utc AND c.recorded_at_utc<=r.recorded_at_utc
  ) THEN
    PERFORM id FROM public.invoice_documents WHERE tenant_id=NEW.tenant_id AND id=package.invoice_id FOR UPDATE;
    SELECT coalesce(sum(unit.value_irr),0) INTO used FROM public.effective_package_uses u
    JOIN public.treatment_package_units unit
      ON unit.tenant_id=u.tenant_id AND unit.package_id=u.package_id AND unit.ordinal=u.unit_ordinal
    WHERE u.tenant_id=NEW.tenant_id AND u.package_id=package.id;
    SELECT package.agreed_irr+coalesce(sum(a.patient_delta_irr),0) INTO payable
    FROM public.financial_adjustments a WHERE a.tenant_id=NEW.tenant_id AND a.invoice_line_id=NEW.invoice_line_id;
    IF payable+NEW.patient_delta_irr=used+least(package.maximum_cancellation_fee_irr,package.agreed_irr-used) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Package charge release lacks matching cancellation or review';
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS package_cancellation_single_adjustment
  ON public.financial_adjustments(tenant_id,invoice_line_id) WHERE reason_code='PACKAGE_CANCELLATION';
CREATE UNIQUE INDEX IF NOT EXISTS package_performance_correction_single_adjustment
  ON public.financial_adjustments(tenant_id,invoice_line_id,correlation_id) WHERE reason_code='PACKAGE_PERFORMANCE_CORRECTION';
DROP TRIGGER IF EXISTS package_guard_adjustment ON public.financial_adjustments;
CREATE TRIGGER package_guard_adjustment BEFORE INSERT ON public.financial_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_package_adjustment();

CREATE OR REPLACE FUNCTION public.ops_guard_package_cancellation_final() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.released_irr>0 AND NOT EXISTS (
    SELECT 1 FROM public.financial_adjustments a JOIN public.treatment_package_agreements p
      ON p.tenant_id=a.tenant_id AND p.invoice_line_id=a.invoice_line_id
    WHERE a.tenant_id=NEW.tenant_id AND p.id=NEW.package_id AND a.correlation_id=NEW.id
      AND a.reason_code='PACKAGE_CANCELLATION' AND a.patient_delta_irr=-NEW.released_irr
  ) THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='The package cancellation adjustment is missing'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS package_cancellation_final ON public.treatment_package_cancellations;
CREATE CONSTRAINT TRIGGER package_cancellation_final AFTER INSERT ON public.treatment_package_cancellations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_guard_package_cancellation_final();
