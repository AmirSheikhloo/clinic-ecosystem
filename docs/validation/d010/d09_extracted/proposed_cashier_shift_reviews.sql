-- Disposable audit trail for investigations. No change to a shift's accounting facts.
CREATE TABLE IF NOT EXISTS public.cashier_shift_reviews (
    tenant_id uuid NOT NULL,
    shift_id uuid NOT NULL,
    revision integer NOT NULL,
    review_status text NOT NULL CHECK (
        (revision = 1 AND review_status = 'REVIEWED') OR
        (revision = 2 AND review_status = 'RESOLVED')
    ),
    reviewer_user_id uuid NOT NULL,
    reviewed_at_utc timestamptz NOT NULL,
    explanation text NOT NULL CHECK (char_length(btrim(explanation)) BETWEEN 1 AND 1000),
    supporting_reference text CHECK (char_length(btrim(supporting_reference)) BETWEEN 1 AND 160),
    PRIMARY KEY (tenant_id, shift_id, revision),
    FOREIGN KEY (tenant_id, shift_id) REFERENCES public.cashier_shifts (tenant_id, id),
    FOREIGN KEY (tenant_id, reviewer_user_id) REFERENCES public.user_accounts (tenant_id, id)
);

ALTER TABLE public.cashier_shift_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashier_shift_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashier_shift_reviews FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.cashier_shift_reviews TO db_app_runtime;
DROP POLICY IF EXISTS cashier_shift_review_runtime ON public.cashier_shift_reviews;
CREATE POLICY cashier_shift_review_runtime ON public.cashier_shift_reviews TO db_app_runtime
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS cashier_shift_review_maintenance ON public.cashier_shift_reviews;
CREATE POLICY cashier_shift_review_maintenance ON public.cashier_shift_reviews TO db_migrator
    USING (true) WITH CHECK (true);
