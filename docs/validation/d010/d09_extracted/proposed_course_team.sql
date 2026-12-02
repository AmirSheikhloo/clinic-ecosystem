-- Versioned course membership and explicitly shared encounter notes for the disposable schema.
CREATE TABLE IF NOT EXISTS public.treatment_course_team_versions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenant_registry(tenant_id),
  course_id uuid NOT NULL,
  practitioner_mapping_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>0),
  is_active boolean NOT NULL,
  can_share_notes boolean NOT NULL CHECK (is_active OR NOT can_share_notes),
  operator_user_id uuid NOT NULL,
  recorded_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id, course_id, practitioner_mapping_id, version),
  FOREIGN KEY (tenant_id, course_id) REFERENCES public.treatment_courses(tenant_id, id),
  FOREIGN KEY (tenant_id, practitioner_mapping_id) REFERENCES public.staff_practitioner_resources(tenant_id, id),
  FOREIGN KEY (tenant_id, operator_user_id) REFERENCES public.user_accounts(tenant_id, id)
);

ALTER TABLE public.treatment_course_team_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.treatment_course_team_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.treatment_course_team_versions FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.treatment_course_team_versions TO db_app_runtime;
DROP POLICY IF EXISTS course_team_runtime ON public.treatment_course_team_versions;
CREATE POLICY course_team_runtime ON public.treatment_course_team_versions TO db_app_runtime
  USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS course_team_maintenance ON public.treatment_course_team_versions;
CREATE POLICY course_team_maintenance ON public.treatment_course_team_versions TO db_migrator
  USING (true) WITH CHECK (true);

CREATE OR REPLACE VIEW public.current_treatment_course_team WITH (security_invoker=true) AS
SELECT DISTINCT ON (tenant_id,course_id,practitioner_mapping_id)
  tenant_id,course_id,practitioner_mapping_id,version,is_active,can_share_notes,recorded_at_utc
FROM public.treatment_course_team_versions
ORDER BY tenant_id,course_id,practitioner_mapping_id,version DESC;
GRANT SELECT ON public.current_treatment_course_team TO db_app_runtime;

ALTER TABLE public.encounter_clinical_notes ADD COLUMN IF NOT EXISTS shared_course_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.encounter_clinical_notes'::regclass
                 AND conname='clinical_note_shared_course_fk') THEN
    ALTER TABLE public.encounter_clinical_notes ADD CONSTRAINT clinical_note_shared_course_fk
      FOREIGN KEY (tenant_id, shared_course_id) REFERENCES public.treatment_courses(tenant_id,id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS clinical_shared_course_notes_idx ON
  public.encounter_clinical_notes(tenant_id, shared_course_id, created_at_utc DESC)
  WHERE shared_course_id IS NOT NULL;
