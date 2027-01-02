-- Disposable evidence recorded when an authorized reviewer reconstructs a charge.
CREATE TABLE IF NOT EXISTS public.appointment_charge_evidence (
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    appointment_id uuid NOT NULL,
    source_kind text NOT NULL CHECK (source_kind IN ('SIGNED_QUOTE', 'ORIGINAL_CHECKOUT', 'DOCUMENTED_AGREEMENT')),
    source_reference text NOT NULL CHECK (char_length(btrim(source_reference)) BETWEEN 1 AND 160),
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    agreed_date_tehran date NOT NULL,
    agreed_amount_irr bigint NOT NULL CHECK (agreed_amount_irr BETWEEN 0 AND 9007199254740991),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    reviewed_by_user_id uuid NOT NULL,
    reviewed_at_utc timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, invoice_id),
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoice_documents (tenant_id, id),
    FOREIGN KEY (tenant_id, appointment_id) REFERENCES public.appointments (tenant_id, id),
    FOREIGN KEY (tenant_id, reviewed_by_user_id) REFERENCES public.user_accounts (tenant_id, id)
);

ALTER TABLE public.appointment_charge_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointment_charge_evidence FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointment_charge_evidence FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.appointment_charge_evidence TO db_app_runtime;
DROP POLICY IF EXISTS appointment_charge_evidence_runtime ON public.appointment_charge_evidence;
CREATE POLICY appointment_charge_evidence_runtime ON public.appointment_charge_evidence TO db_app_runtime
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS appointment_charge_evidence_maintenance ON public.appointment_charge_evidence;
CREATE POLICY appointment_charge_evidence_maintenance ON public.appointment_charge_evidence TO db_migrator
    USING (true) WITH CHECK (true);
