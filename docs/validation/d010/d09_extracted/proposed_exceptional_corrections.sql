-- H0.5: immutable evidence for exceptional outcomes in the disposable preview.
CREATE TABLE IF NOT EXISTS public.appointment_performance_reviews (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  expected_version bigint NOT NULL CHECK (expected_version>0),
  source_service_record_id uuid NOT NULL,
  requested_status text NOT NULL CHECK (requested_status IN ('CANCELLED','NO_SHOW','COMPLETED')),
  assessment text NOT NULL CHECK (assessment IN ('ACTUAL','ERRONEOUS')),
  state text NOT NULL CHECK (state IN ('AWAITING_EFFECTS','APPLIED')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  evidence_reference text NOT NULL CHECK (length(btrim(evidence_reference)) BETWEEN 1 AND 200),
  effects jsonb NOT NULL CHECK (jsonb_typeof(effects)='object'),
  recorded_by_user_id uuid NOT NULL,
  recorded_at_utc timestamptz NOT NULL,
  amendments_review_id uuid,
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,appointment_id) REFERENCES public.appointments(tenant_id,id),
  FOREIGN KEY(tenant_id,source_service_record_id) REFERENCES public.service_records(tenant_id,id),
  FOREIGN KEY(tenant_id,recorded_by_user_id) REFERENCES public.user_accounts(tenant_id,id),
  FOREIGN KEY(tenant_id,amendments_review_id) REFERENCES public.appointment_performance_reviews(tenant_id,id),
  CHECK ((assessment='ACTUAL' AND requested_status='COMPLETED' AND state='APPLIED')
      OR (assessment='ERRONEOUS' AND requested_status IN ('CANCELLED','NO_SHOW')))
);

CREATE UNIQUE INDEX IF NOT EXISTS appointment_performance_review_applied
  ON public.appointment_performance_reviews(tenant_id,source_service_record_id)
  WHERE state='APPLIED' AND assessment='ERRONEOUS';
CREATE UNIQUE INDEX IF NOT EXISTS appointment_performance_review_evidence
  ON public.appointment_performance_reviews(tenant_id,source_service_record_id,assessment,evidence_reference,state);

ALTER TABLE public.appointment_performance_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointment_performance_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointment_performance_reviews FROM PUBLIC,db_app_runtime;
GRANT SELECT,INSERT ON public.appointment_performance_reviews TO db_app_runtime;
DROP POLICY IF EXISTS performance_review_runtime ON public.appointment_performance_reviews;
CREATE POLICY performance_review_runtime ON public.appointment_performance_reviews TO db_app_runtime
  USING (tenant_id=nullif(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS performance_review_maintenance ON public.appointment_performance_reviews;
CREATE POLICY performance_review_maintenance ON public.appointment_performance_reviews TO db_migrator
  USING (true) WITH CHECK (true);

CREATE OR REPLACE VIEW public.effective_service_records WITH (security_invoker=true) AS
  SELECT s.* FROM public.service_records s WHERE NOT EXISTS (
    SELECT 1 FROM public.appointment_performance_reviews r
    WHERE r.tenant_id=s.tenant_id AND r.source_service_record_id=s.id AND r.state='APPLIED' AND r.assessment='ERRONEOUS'
  );
REVOKE ALL ON public.effective_service_records FROM PUBLIC,db_app_runtime;
GRANT SELECT ON public.effective_service_records TO db_app_runtime;

CREATE OR REPLACE FUNCTION public.ops_guard_performance_review() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE current_version bigint;
BEGIN
  SELECT aggregate_version INTO current_version FROM public.appointments
    WHERE tenant_id=NEW.tenant_id AND id=NEW.appointment_id FOR UPDATE;
  IF current_version IS DISTINCT FROM NEW.expected_version OR NOT EXISTS (
    SELECT 1 FROM public.effective_service_records r WHERE r.tenant_id=NEW.tenant_id
      AND r.id=NEW.source_service_record_id AND r.appointment_id=NEW.appointment_id AND r.record_kind='PERFORMED'
  ) THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Exceptional appointment review source changed'; END IF;
  IF NEW.amendments_review_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.appointment_performance_reviews r WHERE r.tenant_id=NEW.tenant_id
      AND r.id=NEW.amendments_review_id AND r.source_service_record_id=NEW.source_service_record_id
      AND r.state='AWAITING_EFFECTS' AND r.assessment='ERRONEOUS' AND r.requested_status=NEW.requested_status
      AND r.evidence_reference=NEW.evidence_reference
  ) THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Exceptional review does not resume the same evidence'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS performance_review_source_guard ON public.appointment_performance_reviews;
CREATE TRIGGER performance_review_source_guard BEFORE INSERT ON public.appointment_performance_reviews
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_performance_review();

CREATE OR REPLACE FUNCTION public.ops_reconcile_cancelled_package_review() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE mismatch boolean;
BEGIN
  IF NEW.state<>'APPLIED' OR NEW.assessment<>'ERRONEOUS' THEN RETURN NEW; END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.treatment_package_uses u
    JOIN public.treatment_package_agreements p ON p.tenant_id=u.tenant_id AND p.id=u.package_id
    JOIN public.treatment_package_cancellations c ON c.tenant_id=p.tenant_id AND c.package_id=p.id
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(unit.value_irr),0) AS total
      FROM public.effective_package_uses active JOIN public.treatment_package_units unit
        ON unit.tenant_id=active.tenant_id AND unit.package_id=active.package_id AND unit.ordinal=active.unit_ordinal
      WHERE active.tenant_id=p.tenant_id AND active.package_id=p.id
    ) usage
    CROSS JOIN LATERAL (
      SELECT p.agreed_irr+coalesce(sum(a.patient_delta_irr),0) AS payable
      FROM public.financial_adjustments a WHERE a.tenant_id=p.tenant_id AND a.invoice_line_id=p.invoice_line_id
    ) balance
    WHERE u.tenant_id=NEW.tenant_id AND u.service_record_id=NEW.source_service_record_id
      AND balance.payable<>usage.total+least(p.maximum_cancellation_fee_irr,p.agreed_irr-usage.total)
  ) INTO mismatch;
  IF mismatch THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Corrected cancelled package does not reconcile';
  END IF;
  RETURN NEW;
END $$;

CREATE INDEX IF NOT EXISTS performed_records_by_appointment
  ON public.service_records(tenant_id,appointment_id) WHERE appointment_id IS NOT NULL AND record_kind='PERFORMED';

CREATE OR REPLACE FUNCTION public.ops_guard_effective_performance() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.appointment_id IS NULL OR NEW.record_kind<>'PERFORMED' THEN RETURN NEW; END IF;
  PERFORM id FROM public.appointments WHERE tenant_id=NEW.tenant_id AND id=NEW.appointment_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.effective_service_records s WHERE s.tenant_id=NEW.tenant_id
           AND s.appointment_id=NEW.appointment_id AND s.record_kind='PERFORMED') THEN
    RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='An effective performed service is already present';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS effective_performed_service_guard ON public.service_records;
CREATE TRIGGER effective_performed_service_guard BEFORE INSERT ON public.service_records
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_effective_performance();
DROP INDEX IF EXISTS public.performed_record_per_appointment_uq;

CREATE OR REPLACE FUNCTION public.ops_validate_effective_outcome() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.status='COMPLETED' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'COMPLETED') AND NOT EXISTS (
    SELECT 1 FROM public.effective_service_records s WHERE s.tenant_id=NEW.tenant_id
      AND s.appointment_id=NEW.id AND s.record_kind='PERFORMED'
  ) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Completion requires effective service performance'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS effective_outcome_guard ON public.appointments;
CREATE CONSTRAINT TRIGGER effective_outcome_guard AFTER INSERT OR UPDATE OF status ON public.appointments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_validate_effective_outcome();

CREATE OR REPLACE VIEW public.effective_package_uses WITH (security_invoker=true) AS
  SELECT u.* FROM public.treatment_package_uses u
  JOIN public.effective_service_records s ON s.tenant_id=u.tenant_id AND s.id=u.service_record_id;
REVOKE ALL ON public.effective_package_uses FROM PUBLIC,db_app_runtime;
GRANT SELECT ON public.effective_package_uses TO db_app_runtime;

DROP TRIGGER IF EXISTS cancelled_package_review_reconcile ON public.appointment_performance_reviews;
CREATE CONSTRAINT TRIGGER cancelled_package_review_reconcile AFTER INSERT ON public.appointment_performance_reviews
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_reconcile_cancelled_package_review();

DO $$
DECLARE old_unique text;
BEGIN
  SELECT conname INTO old_unique FROM pg_constraint
    WHERE conrelid='public.treatment_package_uses'::regclass AND contype='u'
      AND pg_get_constraintdef(oid)='UNIQUE (tenant_id, package_id, unit_ordinal)';
  IF old_unique IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.treatment_package_uses DROP CONSTRAINT %I',old_unique);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS package_use_ordinal_history ON public.treatment_package_uses(tenant_id,package_id,unit_ordinal);

CREATE OR REPLACE FUNCTION public.ops_package_performance_effective() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.effective_service_records
                WHERE tenant_id=NEW.tenant_id AND id=NEW.service_record_id AND record_kind='PERFORMED') THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Package redemption requires effective performance';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS package_validate_effective_use ON public.treatment_package_uses;
DROP TRIGGER IF EXISTS package_verify_effective_use ON public.treatment_package_uses;
CREATE TRIGGER package_verify_effective_use BEFORE INSERT ON public.treatment_package_uses
  FOR EACH ROW EXECUTE FUNCTION public.ops_package_performance_effective();

-- Supersession preserves original completion fields and attaches the review that made the unit reusable.
ALTER TABLE public.treatment_course_sessions ADD COLUMN IF NOT EXISTS exceptional_review_id uuid;
DO $$
DECLARE previous_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.treatment_course_sessions'::regclass
                 AND conname='course_session_original_completion_shape') THEN
    SELECT conname INTO previous_name FROM pg_constraint WHERE conrelid='public.treatment_course_sessions'::regclass
      AND contype='c' AND pg_get_constraintdef(oid) LIKE '%completion_at_utc IS NOT NULL%'
      AND pg_get_constraintdef(oid) LIKE '%completion_at_utc IS NULL%';
    IF previous_name IS NULL THEN
      RAISE EXCEPTION 'Completion-field guard is missing';
    END IF;
    EXECUTE format('ALTER TABLE public.treatment_course_sessions DROP CONSTRAINT %I',previous_name);
    SELECT conname INTO previous_name FROM pg_constraint WHERE conrelid='public.treatment_course_sessions'::regclass
      AND contype='u' AND pg_get_constraintdef(oid) LIKE 'UNIQUE (tenant_id, course_id, session_no, status)%';
    IF previous_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.treatment_course_sessions DROP CONSTRAINT %I',previous_name);
    END IF;
    ALTER TABLE public.treatment_course_sessions ADD CONSTRAINT course_session_original_completion_shape CHECK (
      (status='COMPLETED' AND exceptional_review_id IS NULL AND service_record_id IS NOT NULL
       AND completion_tehran_date IS NOT NULL AND completion_at_utc IS NOT NULL)
      OR (status='SUPERSEDED' AND exceptional_review_id IS NOT NULL AND service_record_id IS NOT NULL
        AND completion_tehran_date IS NOT NULL AND completion_at_utc IS NOT NULL AND void_reason IS NULL)
      OR (status<>'COMPLETED' AND exceptional_review_id IS NULL AND service_record_id IS NULL
        AND completion_tehran_date IS NULL AND completion_at_utc IS NULL)
    ), ADD CONSTRAINT course_session_exceptional_review_fk FOREIGN KEY(tenant_id,exceptional_review_id)
       REFERENCES public.appointment_performance_reviews(tenant_id,id);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS course_session_status_current_uq
  ON public.treatment_course_sessions(tenant_id,course_id,session_no,status) WHERE exceptional_review_id IS NULL;

CREATE OR REPLACE FUNCTION public.ops_guard_course_review_link() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.status='COMPLETED' AND NOT EXISTS (
    SELECT 1 FROM public.effective_service_records s WHERE s.tenant_id=NEW.tenant_id
      AND s.id=NEW.service_record_id AND s.record_kind='PERFORMED'
  ) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Course completion requires effective performance'; END IF;
  IF NEW.exceptional_review_id IS NOT NULL THEN
    IF TG_OP='INSERT' THEN
      RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Only a previously completed unit can be restored';
    END IF;
    IF OLD.status<>'COMPLETED' OR NEW.status<>'SUPERSEDED' OR
      (to_jsonb(NEW)-ARRAY['status','updated_at_utc','exceptional_review_id']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['status','updated_at_utc','exceptional_review_id'])
      OR NOT EXISTS(SELECT 1 FROM public.appointment_performance_reviews r WHERE r.tenant_id=NEW.tenant_id
        AND r.id=NEW.exceptional_review_id AND r.source_service_record_id=NEW.service_record_id
        AND r.assessment='ERRONEOUS' AND r.state='APPLIED')
    THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Course supersession must preserve the original completion and link the applied review'; END IF;
  ELSIF TG_OP='UPDATE' AND OLD.exceptional_review_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Superseded completion history is immutable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS course_session_exceptional_review_guard ON public.treatment_course_sessions;
CREATE TRIGGER course_session_exceptional_review_guard BEFORE INSERT OR UPDATE ON public.treatment_course_sessions
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_course_review_link();

ALTER TABLE public.revenue_share_realization_events ADD COLUMN IF NOT EXISTS performance_review_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.revenue_share_realization_events'::regclass
                 AND conname='share_realization_performance_review_fk') THEN
    ALTER TABLE public.revenue_share_realization_events ADD CONSTRAINT share_realization_performance_review_fk
      FOREIGN KEY (tenant_id,performance_review_id) REFERENCES public.appointment_performance_reviews(tenant_id,id);
  END IF;
END $$;
ALTER TABLE public.revenue_share_realization_events DROP CONSTRAINT IF EXISTS share_realization_funding_shape;
ALTER TABLE public.revenue_share_realization_events ADD CONSTRAINT share_realization_funding_shape CHECK (
  (event_kind='ORDINARY' AND reverses_event_id IS NULL AND funding_reason IS NULL AND evidence_reference IS NULL
    AND performance_review_id IS NULL)
  OR (event_kind='CLINIC_ORIGIN' AND reverses_event_id IS NULL AND source_allocation_id IS NULL
    AND funding_reason IS NULL AND evidence_reference IS NULL AND collected_irr=0 AND contractual_irr>0
    AND delta_irr=contractual_irr AND cumulative_irr=contractual_irr AND clinic_funded_irr=contractual_irr
    AND performance_review_id IS NULL)
  OR (event_kind IN ('CLINIC_REVERSAL','PERFORMANCE_REVERSAL') AND reverses_event_id IS NOT NULL AND source_allocation_id IS NULL
    AND funding_reason IS NOT NULL AND length(btrim(funding_reason)) BETWEEN 1 AND 500
    AND evidence_reference IS NOT NULL AND length(btrim(evidence_reference)) BETWEEN 1 AND 200
    AND collected_irr=0 AND delta_irr<0 AND clinic_funded_irr=cumulative_irr
    AND (event_kind='CLINIC_REVERSAL' OR (performance_review_id IS NOT NULL AND cumulative_irr=0)))
  OR (event_kind='PACKAGE_REBALANCE' AND source_allocation_id IS NULL AND reverses_event_id IS NULL
    AND package_use_id IS NOT NULL AND performance_review_id IS NOT NULL
    AND funding_reason IS NULL AND evidence_reference IS NULL AND delta_irr<>0 AND clinic_funded_irr=0)
);

DROP INDEX IF EXISTS public.share_realization_ordinary_source;
CREATE UNIQUE INDEX share_realization_ordinary_source
  ON public.revenue_share_realization_events(tenant_id,terms_id,source_allocation_id)
  NULLS NOT DISTINCT WHERE event_kind IN ('ORDINARY','CLINIC_ORIGIN');
CREATE UNIQUE INDEX IF NOT EXISTS share_performance_review_once
  ON public.revenue_share_realization_events(tenant_id,terms_id,performance_review_id)
  WHERE performance_review_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ops_guard_performance_share_reversal() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE previous public.revenue_share_realization_events%ROWTYPE;
BEGIN
  IF NEW.performance_review_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.event_kind='PACKAGE_REBALANCE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.appointment_performance_reviews r
      JOIN public.treatment_package_uses invalid ON invalid.tenant_id=r.tenant_id AND invalid.service_record_id=r.source_service_record_id
      JOIN public.effective_package_uses kept ON kept.tenant_id=invalid.tenant_id AND kept.package_id=invalid.package_id
      JOIN public.revenue_share_performed_terms t ON t.tenant_id=kept.tenant_id AND t.service_record_id=kept.service_record_id
      JOIN public.treatment_package_agreements p ON p.tenant_id=kept.tenant_id AND p.id=kept.package_id
      WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.performance_review_id AND kept.id=NEW.package_use_id AND t.id=NEW.terms_id
        AND r.state='APPLIED' AND r.assessment='ERRONEOUS' AND NEW.correlation_id=r.id AND NEW.invoice_line_id=p.invoice_line_id
        AND NEW.operator_user_id=r.recorded_by_user_id AND NEW.occurred_at_utc=r.recorded_at_utc
    ) THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Rebalanced package share requires a valid remaining unit'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.cumulative_irr<>0 OR NOT EXISTS (
       SELECT 1 FROM public.appointment_performance_reviews r JOIN public.revenue_share_performed_terms t
         ON t.tenant_id=r.tenant_id AND t.service_record_id=r.source_service_record_id
       WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.performance_review_id AND t.id=NEW.terms_id
         AND NEW.correlation_id=r.id AND NEW.operator_user_id=r.recorded_by_user_id
         AND NEW.evidence_reference=r.evidence_reference AND NEW.funding_reason=r.reason
         AND NEW.occurred_at_utc=r.recorded_at_utc AND r.state='APPLIED' AND r.assessment='ERRONEOUS'
     ) THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Share reversal must match an applied performance review'; END IF;
  SELECT * INTO STRICT previous FROM public.revenue_share_realization_events p
    WHERE p.tenant_id=NEW.tenant_id AND p.terms_id=NEW.terms_id ORDER BY position DESC LIMIT 1;
  IF NEW.delta_irr<>-previous.cumulative_irr OR NEW.contractual_irr<>previous.contractual_irr
     OR NEW.invoice_line_id<>previous.invoice_line_id
     OR NEW.reverses_event_id<>coalesce(previous.reverses_event_id,previous.id) THEN
    RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Share reversal does not match the remaining recognition';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS share_guard_performance_reversal ON public.revenue_share_realization_events;
CREATE TRIGGER share_guard_performance_reversal BEFORE INSERT ON public.revenue_share_realization_events
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_performance_share_reversal();

CREATE OR REPLACE FUNCTION public.ops_guard_performance_charge_release() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.reason_code<>'PERFORMANCE_CORRECTION' THEN RETURN NEW; END IF;
  IF NEW.adjustment_kind<>'CHARGE_CANCELLATION' OR NEW.basic_insurer_delta_irr<>0
    OR NEW.supplementary_insurer_delta_irr<>0 OR NOT EXISTS (
      SELECT 1 FROM public.appointment_performance_reviews r
      CROSS JOIN LATERAL jsonb_array_elements(r.effects->'facts'->'finance') lines
      JOIN public.invoice_lines l ON l.tenant_id=r.tenant_id AND l.id=(lines->>'id')::uuid
      LEFT JOIN public.service_record_charge_links x
        ON x.tenant_id=l.tenant_id AND x.invoice_line_id=l.id AND x.service_record_id=r.source_service_record_id
      WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.correlation_id AND r.state='APPLIED' AND r.assessment='ERRONEOUS'
        AND r.recorded_by_user_id=NEW.operator_user_id AND r.recorded_at_utc=NEW.occurred_at_utc
        AND r.effects->>'confirmed_financial_release'='true' AND l.id=NEW.invoice_line_id
        AND l.charge_without_service_reason IS NULL AND l.line_kind='SERVICE' AND l.line_status='ACTIVE'
        AND (l.appointment_id=r.appointment_id OR l.service_record_id=r.source_service_record_id OR x.id IS NOT NULL)
        AND NEW.patient_delta_irr=-(lines->>'obligation')::bigint
    ) THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Charge release must match the evidence-backed adjustment'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS performance_charge_release_guard ON public.financial_adjustments;
CREATE TRIGGER performance_charge_release_guard BEFORE INSERT ON public.financial_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.ops_guard_performance_charge_release();
CREATE UNIQUE INDEX IF NOT EXISTS performance_charge_release_once
  ON public.financial_adjustments(tenant_id,invoice_line_id) WHERE reason_code='PERFORMANCE_CORRECTION';

CREATE OR REPLACE FUNCTION public.ops_guard_performance_review_final() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.state<>'APPLIED' OR NEW.assessment<>'ERRONEOUS' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.appointment_id
    AND a.status=NEW.requested_status AND a.aggregate_version=NEW.expected_version+1)
  OR EXISTS (SELECT 1 FROM public.treatment_course_sessions s WHERE s.tenant_id=NEW.tenant_id
     AND s.service_record_id=NEW.source_service_record_id AND s.status='COMPLETED')
  OR EXISTS (SELECT 1 FROM public.revenue_share_performed_terms t JOIN public.revenue_share_realization_events e
       ON e.tenant_id=t.tenant_id AND e.terms_id=t.id
     WHERE t.tenant_id=NEW.tenant_id AND t.service_record_id=NEW.source_service_record_id
     GROUP BY t.id HAVING sum(e.delta_irr)<>0)
  OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.effects->'facts'->'finance') entry
    WHERE entry->>'line_kind'='SERVICE' AND entry->>'line_status'='ACTIVE' AND entry->>'status'='POSTED'
      AND (entry->>'obligation')::bigint>0 AND entry->>'charge_without_service_reason' IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.financial_adjustments a WHERE a.tenant_id=NEW.tenant_id AND a.correlation_id=NEW.id
          AND a.invoice_line_id=(entry->>'id')::uuid AND a.reason_code='PERFORMANCE_CORRECTION'))
  THEN RAISE EXCEPTION USING ERRCODE='CE301',MESSAGE='Applied correction has unreconciled obligations'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS performance_review_reconciliation ON public.appointment_performance_reviews;
CREATE CONSTRAINT TRIGGER performance_review_reconciliation AFTER INSERT ON public.appointment_performance_reviews
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ops_guard_performance_review_final();
