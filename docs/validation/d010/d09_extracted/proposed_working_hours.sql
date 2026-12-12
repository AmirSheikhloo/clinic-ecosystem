-- Disposable operations schema. A nullable target denotes the tenant-wide schedule.
CREATE TABLE IF NOT EXISTS public.operational_working_hours (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant_registry(tenant_id),
    department_id uuid,
    practitioner_resource_id uuid,
    weekly jsonb,
    exceptions jsonb NOT NULL DEFAULT '{}'::jsonb,
    version integer NOT NULL CHECK (version > 0),
    updated_at_utc timestamptz NOT NULL,
    UNIQUE NULLS NOT DISTINCT (tenant_id, department_id, practitioner_resource_id),
    FOREIGN KEY (tenant_id, department_id) REFERENCES departments(tenant_id,id),
    FOREIGN KEY (tenant_id, practitioner_resource_id) REFERENCES bookable_resources(tenant_id,id),
    CHECK (department_id IS NULL OR practitioner_resource_id IS NULL),
    CHECK (weekly IS NULL OR jsonb_typeof(weekly)='object'),
    CHECK (jsonb_typeof(exceptions)='object')
);
ALTER TABLE public.operational_working_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_working_hours FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.operational_working_hours FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.operational_working_hours TO db_app_runtime;
DROP POLICY IF EXISTS working_hours_tenant ON public.operational_working_hours;
CREATE POLICY working_hours_tenant ON public.operational_working_hours TO db_app_runtime
USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS working_hours_migrator ON public.operational_working_hours;
CREATE POLICY working_hours_migrator ON public.operational_working_hours TO db_migrator USING (true) WITH CHECK (true);
