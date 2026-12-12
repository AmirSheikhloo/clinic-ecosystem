CREATE TABLE IF NOT EXISTS public.invoice_operational_notes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenant_registry(tenant_id),
  invoice_id uuid NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('TERMS','DISCOUNT','REFUND','ALLOCATION','ADJUSTMENT','SHARE')),
  source_id uuid,
  body varchar(2000) NOT NULL CHECK (length(btrim(body))>0),
  show_in_report boolean NOT NULL DEFAULT false,
  retracts_note_id uuid,
  author_user_id uuid NOT NULL,
  created_at_utc timestamptz NOT NULL,
  UNIQUE (tenant_id, invoice_id, id),
  UNIQUE (tenant_id, retracts_note_id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoice_documents(tenant_id,id),
  FOREIGN KEY (tenant_id, invoice_id, retracts_note_id)
    REFERENCES public.invoice_operational_notes(tenant_id,invoice_id,id),
  FOREIGN KEY (tenant_id, author_user_id) REFERENCES public.user_accounts(tenant_id,id),
  CHECK (retracts_note_id IS DISTINCT FROM id),
  CHECK ((source_kind='TERMS')=(source_id IS NULL)),
  CHECK (retracts_note_id IS NULL OR NOT show_in_report)
);
CREATE INDEX IF NOT EXISTS invoice_notes_recent_idx ON
  public.invoice_operational_notes(tenant_id,invoice_id,created_at_utc DESC,id);

ALTER TABLE public.invoice_operational_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_operational_notes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.invoice_operational_notes FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.invoice_operational_notes TO db_app_runtime;
DROP POLICY IF EXISTS invoice_notes_runtime ON public.invoice_operational_notes;
CREATE POLICY invoice_notes_runtime ON public.invoice_operational_notes TO db_app_runtime
  USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS invoice_notes_maintenance ON public.invoice_operational_notes;
CREATE POLICY invoice_notes_maintenance ON public.invoice_operational_notes TO db_migrator
  USING (true) WITH CHECK (true);
