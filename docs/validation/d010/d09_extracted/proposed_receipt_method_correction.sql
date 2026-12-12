-- Disposable candidate only. No official migration or provider settlement.
DO $manual_refund$
DECLARE
  item record;
  changed integer := 0;
  manual_condition text := 'refund_method = ''MANUAL_CARD_TRANSFER'' AND actor_type = ''STAFF_USER'' AND shift_id IS NOT NULL AND instrument_id IS NULL AND destination_reference IS NULL AND provider_reference IS NULL AND verification_evidence_ref IS NULL';
BEGIN
  FOR item IN SELECT conname, pg_get_expr(conbin,conrelid) AS expr
    FROM pg_constraint WHERE conrelid='public.clinic_payment_refunds'::regclass
    AND contype='c' AND pg_get_expr(conbin,conrelid) LIKE '%refund_method%'
    AND pg_get_expr(conbin,conrelid) LIKE '%CARD_TO_CARD%'
  LOOP
    EXECUTE format('ALTER TABLE public.clinic_payment_refunds DROP CONSTRAINT %I',item.conname);
    EXECUTE format('ALTER TABLE public.clinic_payment_refunds ADD CONSTRAINT %I CHECK ((%s) OR (%s))',item.conname,item.expr,manual_condition);
    changed := changed + 1;
  END LOOP;
  IF changed <> 2 THEN RAISE EXCEPTION 'Unexpected refund constraint inventory'; END IF;
END $manual_refund$;

CREATE TABLE public.receipt_method_corrections (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenant_registry(tenant_id),
  receipt_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  previous_method varchar(24) NOT NULL CHECK (previous_method IN ('CASH','POS','MANUAL_CARD_TRANSFER')),
  new_method varchar(24) NOT NULL CHECK (new_method IN ('CASH','POS','MANUAL_CARD_TRANSFER')),
  reason varchar(500) NOT NULL CHECK (length(btrim(reason)) > 0),
  operator_user_id uuid NOT NULL,
  occurred_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id,receipt_id,revision),
  FOREIGN KEY (tenant_id,receipt_id) REFERENCES public.payment_receipts(tenant_id,id),
  FOREIGN KEY (tenant_id,operator_user_id) REFERENCES public.user_accounts(tenant_id,id),
  CHECK (previous_method <> new_method)
);
ALTER TABLE public.receipt_method_corrections OWNER TO db_migrator;
ALTER TABLE public.receipt_method_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipt_method_corrections FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.receipt_method_corrections FROM PUBLIC,db_app_runtime;
GRANT SELECT,INSERT ON public.receipt_method_corrections TO db_app_runtime;
CREATE POLICY tenant_runtime_base ON public.receipt_method_corrections AS PERMISSIVE FOR ALL TO db_app_runtime USING (true) WITH CHECK (true);
CREATE POLICY tenant_runtime_guard ON public.receipt_method_corrections AS RESTRICTIVE FOR ALL TO db_app_runtime USING (tenant_id = NULLIF(current_setting('app.current_tenant_id',true),'')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
CREATE POLICY tenant_migrator_maintenance ON public.receipt_method_corrections AS PERMISSIVE FOR ALL TO db_migrator USING (true) WITH CHECK (true);

CREATE FUNCTION public.ops_receipt_method_correction_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $guard$
DECLARE
  original_method text;
  original_actor text;
  last_method text;
  last_revision integer;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Receipt method correction is immutable' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.ledger_receipt_guards WHERE tenant_id=NEW.tenant_id AND receipt_id=NEW.receipt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Receipt guard missing' USING ERRCODE='23503'; END IF;
  SELECT payment_method,actor_type INTO original_method,original_actor FROM public.payment_receipts
    WHERE tenant_id=NEW.tenant_id AND id=NEW.receipt_id;
  IF NOT FOUND OR original_actor <> 'STAFF_USER' OR original_method NOT IN ('CASH','POS','MANUAL_CARD_TRANSFER') THEN
    RAISE EXCEPTION 'Unsupported receipt origin' USING ERRCODE='23514';
  END IF;
  SELECT new_method,revision INTO last_method,last_revision FROM public.receipt_method_corrections
    WHERE tenant_id=NEW.tenant_id AND receipt_id=NEW.receipt_id ORDER BY revision DESC LIMIT 1;
  IF NEW.revision <> COALESCE(last_revision,0)+1 OR NEW.previous_method <> COALESCE(last_method,original_method) THEN
    RAISE EXCEPTION 'Stale receipt correction' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER receipt_method_correction_guard BEFORE INSERT OR UPDATE OR DELETE
 ON public.receipt_method_corrections FOR EACH ROW EXECUTE FUNCTION public.ops_receipt_method_correction_guard();
REVOKE ALL ON FUNCTION public.ops_receipt_method_correction_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ops_receipt_method_correction_guard() TO db_app_runtime,db_migrator;

CREATE VIEW public.ops_effective_payment_receipts WITH (security_invoker=true) AS
 SELECT pr.*, COALESCE(c.new_method,pr.payment_method) AS effective_payment_method,
   COALESCE(c.revision,0) AS method_revision
 FROM public.payment_receipts pr
 LEFT JOIN LATERAL (
   SELECT new_method,revision FROM public.receipt_method_corrections
   WHERE tenant_id=pr.tenant_id AND receipt_id=pr.id ORDER BY revision DESC LIMIT 1
 ) c ON true;
REVOKE ALL ON public.ops_effective_payment_receipts FROM PUBLIC,db_app_runtime;
GRANT SELECT ON public.ops_effective_payment_receipts TO db_app_runtime;
