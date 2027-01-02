-- Applies only after the disposable dashboard coverage table exists.
ALTER TABLE public.patient_insurance_coverages ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE public.patient_insurance_coverages ADD COLUMN IF NOT EXISTS updated_at_utc timestamptz;
ALTER TABLE public.patient_insurance_coverages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_insurance_coverages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.patient_insurance_coverages FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.patient_insurance_coverages TO db_app_runtime;
DROP POLICY IF EXISTS informational_coverage_tenant ON public.patient_insurance_coverages;
CREATE POLICY informational_coverage_tenant ON public.patient_insurance_coverages TO db_app_runtime
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS informational_coverage_maintenance ON public.patient_insurance_coverages;
CREATE POLICY informational_coverage_maintenance ON public.patient_insurance_coverages TO db_migrator
  USING (true) WITH CHECK (true);
DO $coverage$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.patient_insurance_coverages'::regclass
                 AND conname='informational_coverage_status') THEN
    ALTER TABLE public.patient_insurance_coverages ADD CONSTRAINT informational_coverage_status
      CHECK (version > 0 AND coverage_status IN ('RECORDED','UNINSURED','UNKNOWN')
             AND ((coverage_status='RECORDED') = (insurer_id IS NOT NULL))) NOT VALID;
  END IF;
  -- The older dashboard marker recovery path could create the table without its foreign keys.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.patient_insurance_coverages'::regclass
                 AND confrelid='public.patient_profiles'::regclass) THEN
    ALTER TABLE public.patient_insurance_coverages ADD CONSTRAINT informational_coverage_patient
      FOREIGN KEY (tenant_id, patient_profile_id) REFERENCES public.patient_profiles(tenant_id,id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.patient_insurance_coverages'::regclass
                 AND confrelid='public.clinic_insurers'::regclass) THEN
    ALTER TABLE public.patient_insurance_coverages ADD CONSTRAINT informational_coverage_insurer
      FOREIGN KEY (tenant_id, insurer_id) REFERENCES public.clinic_insurers(tenant_id,id) NOT VALID;
  END IF;
END $coverage$;

ALTER TABLE public.patient_insurance_coverages ADD COLUMN IF NOT EXISTS supplementary_id uuid;
DO $coverage$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.patient_insurance_coverages'::regclass
                AND conname='supplementary_insurer_tenant') THEN
   ALTER TABLE public.patient_insurance_coverages ADD CONSTRAINT supplementary_insurer_tenant
     FOREIGN KEY (tenant_id,supplementary_id) REFERENCES public.clinic_insurers(tenant_id,id);
 END IF;
END $coverage$;
