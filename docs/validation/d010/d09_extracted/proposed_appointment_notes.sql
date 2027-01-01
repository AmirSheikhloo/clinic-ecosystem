CREATE TABLE IF NOT EXISTS public.appointment_operational_notes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenant_registry(tenant_id),
  appointment_id uuid NOT NULL,
  note_kind text NOT NULL CHECK (note_kind IN ('GENERAL','DELAY','REQUEST','FOLLOW_UP','RETRACTION')),
  body varchar(2000) NOT NULL CHECK (length(btrim(body))>0),
  show_in_report boolean NOT NULL DEFAULT false,
  retracts_note_id uuid,
  author_user_id uuid NOT NULL,
  created_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id,appointment_id,id),
  UNIQUE (tenant_id,retracts_note_id),
  FOREIGN KEY (tenant_id,appointment_id) REFERENCES public.appointments(tenant_id,id),
  FOREIGN KEY (tenant_id,appointment_id,retracts_note_id)
    REFERENCES public.appointment_operational_notes(tenant_id,appointment_id,id),
  FOREIGN KEY (tenant_id,author_user_id) REFERENCES public.user_accounts(tenant_id,id),
  CHECK (retracts_note_id IS DISTINCT FROM id),
  CHECK ((note_kind='RETRACTION')=(retracts_note_id IS NOT NULL)),
  CHECK (note_kind<>'RETRACTION' OR NOT show_in_report)
);
-- A report note is never implicitly printable. Link only explicit checkout notes.
ALTER TABLE public.appointment_operational_notes ADD COLUMN IF NOT EXISTS receipt_invoice_id uuid;
CREATE INDEX IF NOT EXISTS appointment_notes_print_idx ON
  public.appointment_operational_notes(tenant_id,receipt_invoice_id)
  WHERE receipt_invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS appointment_notes_recent_idx ON
  public.appointment_operational_notes(tenant_id,appointment_id,created_at_utc DESC,id);

ALTER TABLE public.appointment_operational_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointment_operational_notes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointment_operational_notes FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.appointment_operational_notes TO db_app_runtime;
DROP POLICY IF EXISTS appointment_notes_runtime ON public.appointment_operational_notes;
CREATE POLICY appointment_notes_runtime ON public.appointment_operational_notes TO db_app_runtime
  USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS appointment_notes_maintenance ON public.appointment_operational_notes;
CREATE POLICY appointment_notes_maintenance ON public.appointment_operational_notes TO db_migrator
  USING (true) WITH CHECK (true);
