-- Disposable, append-only evidence of agreed collection deadlines.
CREATE TABLE IF NOT EXISTS public.receivable_due_date_versions (
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    due_date date,
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    supporting_reference text NOT NULL CHECK (char_length(btrim(supporting_reference)) BETWEEN 1 AND 160),
    recorded_by_user_id uuid NOT NULL,
    recorded_at_utc timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, invoice_id, revision),
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoice_documents (tenant_id, id),
    FOREIGN KEY (tenant_id, recorded_by_user_id) REFERENCES public.user_accounts (tenant_id, id)
);
ALTER TABLE public.receivable_due_date_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receivable_due_date_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.receivable_due_date_versions FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.receivable_due_date_versions TO db_app_runtime;
DROP POLICY IF EXISTS receivable_due_date_runtime ON public.receivable_due_date_versions;
CREATE POLICY receivable_due_date_runtime ON public.receivable_due_date_versions TO db_app_runtime
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS receivable_due_date_maintenance ON public.receivable_due_date_versions;
CREATE POLICY receivable_due_date_maintenance ON public.receivable_due_date_versions TO db_migrator
    USING (true) WITH CHECK (true);
