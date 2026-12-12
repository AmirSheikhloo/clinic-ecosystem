-- Restricted clinical notes stay separate from the operational reception dossier.
CREATE TABLE IF NOT EXISTS public.encounter_clinical_notes (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant_registry(tenant_id),
    appointment_id uuid NOT NULL,
    author_account_id uuid NOT NULL,
    body varchar(2000),
    follow_up_date date,
    created_at_utc timestamptz NOT NULL,
    FOREIGN KEY (tenant_id,appointment_id) REFERENCES appointments(tenant_id,id),
    FOREIGN KEY (tenant_id,author_account_id) REFERENCES user_accounts(tenant_id,id),
    CHECK (NULLIF(btrim(body),'') IS NOT NULL OR follow_up_date IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS encounter_clinical_notes_author_idx
    ON public.encounter_clinical_notes (tenant_id,author_account_id,appointment_id,created_at_utc DESC,id);
ALTER TABLE public.encounter_clinical_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.encounter_clinical_notes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.encounter_clinical_notes FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.encounter_clinical_notes TO db_app_runtime;
DROP POLICY IF EXISTS clinical_notes_tenant ON public.encounter_clinical_notes;
CREATE POLICY clinical_notes_tenant ON public.encounter_clinical_notes TO db_app_runtime
USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS clinical_notes_migrator ON public.encounter_clinical_notes;
CREATE POLICY clinical_notes_migrator ON public.encounter_clinical_notes TO db_migrator USING (true) WITH CHECK (true);
