-- An agreed tariff is neither a posted charge nor evidence of a receipt.
CREATE TABLE IF NOT EXISTS public.appointment_agreed_charges (
    tenant_id uuid NOT NULL,
    appointment_id uuid NOT NULL,
    service_id uuid NOT NULL,
    patient_id uuid NOT NULL,
    agreed_amount_irr bigint NOT NULL CHECK (agreed_amount_irr BETWEEN 0 AND 9007199254740991),
    agreed_at_utc timestamptz NOT NULL,
    recorded_by_user_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, appointment_id),
    FOREIGN KEY (tenant_id, appointment_id) REFERENCES public.appointments (tenant_id, id),
    FOREIGN KEY (tenant_id, service_id) REFERENCES public.services (tenant_id, id),
    FOREIGN KEY (tenant_id, patient_id) REFERENCES public.patient_profiles (tenant_id, id),
    FOREIGN KEY (tenant_id, recorded_by_user_id) REFERENCES public.user_accounts (tenant_id, id)
);
ALTER TABLE public.appointment_agreed_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointment_agreed_charges FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointment_agreed_charges FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.appointment_agreed_charges TO db_app_runtime;
DROP POLICY IF EXISTS appointment_agreement_runtime ON public.appointment_agreed_charges;
CREATE POLICY appointment_agreement_runtime ON public.appointment_agreed_charges TO db_app_runtime
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS appointment_agreement_maintenance ON public.appointment_agreed_charges;
CREATE POLICY appointment_agreement_maintenance ON public.appointment_agreed_charges TO db_migrator
    USING (true) WITH CHECK (true);
