-- Synthetic preview extension. Referral source is patient-reported administrative information.
CREATE TABLE IF NOT EXISTS public.patient_referral_source_versions (
    tenant_id uuid NOT NULL,
    patient_profile_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    source_code text CHECK (source_code IN (
        'DIRECT', 'PATIENT_RECOMMENDATION', 'PROFESSIONAL_REFERRAL', 'WEB_SEARCH', 'SOCIAL', 'OTHER'
    )),
    recorded_by_user_id uuid NOT NULL,
    recorded_at_utc timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, patient_profile_id, version),
    FOREIGN KEY (tenant_id, patient_profile_id) REFERENCES public.patient_profiles (tenant_id, id),
    FOREIGN KEY (tenant_id, recorded_by_user_id) REFERENCES public.user_accounts (tenant_id, id)
);
ALTER TABLE public.patient_referral_source_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_referral_source_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.patient_referral_source_versions FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.patient_referral_source_versions TO db_app_runtime;
DROP POLICY IF EXISTS patient_referral_source_runtime ON public.patient_referral_source_versions;
CREATE POLICY patient_referral_source_runtime ON public.patient_referral_source_versions TO db_app_runtime
    USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
    WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS patient_referral_source_maintenance ON public.patient_referral_source_versions;
CREATE POLICY patient_referral_source_maintenance ON public.patient_referral_source_versions TO db_migrator
    USING (true) WITH CHECK (true);
