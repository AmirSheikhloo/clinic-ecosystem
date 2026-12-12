-- Version zero is the intact original appointment_operational_notes row.
CREATE TABLE IF NOT EXISTS public.appointment_note_revisions (
    tenant_id uuid NOT NULL,
    appointment_id uuid NOT NULL,
    note_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    body varchar(2000) NOT NULL CHECK (char_length(btrim(body)) > 0),
    reason varchar(200) NOT NULL CHECK (char_length(btrim(reason)) > 0),
    edited_by_user_id uuid NOT NULL,
    edited_at_utc timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, appointment_id, note_id, version),
    FOREIGN KEY (tenant_id, appointment_id, note_id)
        REFERENCES public.appointment_operational_notes (tenant_id, appointment_id, id),
    FOREIGN KEY (tenant_id, edited_by_user_id) REFERENCES public.user_accounts (tenant_id, id)
);
ALTER TABLE public.appointment_note_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointment_note_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointment_note_revisions FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.appointment_note_revisions TO db_app_runtime;
DROP POLICY IF EXISTS appointment_note_revision_runtime ON public.appointment_note_revisions;
CREATE POLICY appointment_note_revision_runtime ON public.appointment_note_revisions TO db_app_runtime
    USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
    WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS appointment_note_revision_maintenance ON public.appointment_note_revisions;
CREATE POLICY appointment_note_revision_maintenance ON public.appointment_note_revisions TO db_migrator
    USING (true) WITH CHECK (true);
