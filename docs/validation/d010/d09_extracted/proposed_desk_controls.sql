-- Disposable operations schema. Existing sessions retain their original policy.
CREATE TABLE IF NOT EXISTS staff_idle_policy (
 tenant_id uuid PRIMARY KEY REFERENCES tenant_registry(tenant_id),
 minutes integer NOT NULL CHECK (minutes=0 OR minutes BETWEEN 5 AND 120),
 version integer NOT NULL DEFAULT 1
);
ALTER TABLE staff_sessions DROP CONSTRAINT IF EXISTS staff_sessions_idle_seconds_check;
ALTER TABLE staff_sessions ADD CONSTRAINT staff_sessions_idle_seconds_check
 CHECK (idle_seconds BETWEEN 300 AND 7200 OR idle_seconds=43200);
CREATE TABLE IF NOT EXISTS desk_stock_shortfalls (
 tenant_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 invoice_line_id uuid NOT NULL,
 item_id uuid NOT NULL,
 missing_quantity integer NOT NULL CHECK(missing_quantity>0),
 created_at_utc timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,invoice_id,invoice_line_id),
 FOREIGN KEY(tenant_id,invoice_id,invoice_line_id) REFERENCES invoice_lines(tenant_id,invoice_id,id),
 FOREIGN KEY(tenant_id,item_id) REFERENCES inventory_items(tenant_id,id)
);

ALTER TABLE staff_idle_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_idle_policy FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_runtime ON staff_idle_policy;
CREATE POLICY tenant_runtime ON staff_idle_policy FOR ALL TO db_app_runtime
 USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS maintenance ON staff_idle_policy;
CREATE POLICY maintenance ON staff_idle_policy TO db_migrator USING(true) WITH CHECK(true);
REVOKE ALL ON staff_idle_policy FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT, UPDATE ON staff_idle_policy TO db_app_runtime;

ALTER TABLE desk_stock_shortfalls ENABLE ROW LEVEL SECURITY;
ALTER TABLE desk_stock_shortfalls FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_runtime ON desk_stock_shortfalls;
CREATE POLICY tenant_runtime ON desk_stock_shortfalls FOR ALL TO db_app_runtime
 USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS maintenance ON desk_stock_shortfalls;
CREATE POLICY maintenance ON desk_stock_shortfalls TO db_migrator USING(true) WITH CHECK(true);
REVOKE ALL ON desk_stock_shortfalls FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON desk_stock_shortfalls TO db_app_runtime;

CREATE TABLE IF NOT EXISTS patient_display_policy (
 tenant_id uuid PRIMARY KEY REFERENCES tenant_registry(tenant_id),
 masked boolean NOT NULL,
 version integer NOT NULL DEFAULT 1
);
ALTER TABLE patient_display_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_display_policy FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_runtime ON patient_display_policy;
CREATE POLICY tenant_runtime ON patient_display_policy FOR ALL TO db_app_runtime
 USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS maintenance ON patient_display_policy;
CREATE POLICY maintenance ON patient_display_policy TO db_migrator USING(true) WITH CHECK(true);
REVOKE ALL ON patient_display_policy FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT, UPDATE ON patient_display_policy TO db_app_runtime;

-- Tenant-defined printed identity and a transactional, tenant-local invoice counter.
CREATE TABLE IF NOT EXISTS clinic_receipt_settings (
 tenant_id uuid PRIMARY KEY REFERENCES tenant_registry(tenant_id),
 clinic_name varchar(120) NOT NULL CHECK (length(btrim(clinic_name)) > 0),
 show_software_name boolean NOT NULL DEFAULT false,
 version integer NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS clinic_invoice_counter (
 tenant_id uuid PRIMARY KEY REFERENCES tenant_registry(tenant_id),
 last_number bigint NOT NULL CHECK (last_number >= 100000)
);
ALTER TABLE clinic_receipt_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_receipt_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_runtime ON clinic_receipt_settings;
CREATE POLICY tenant_runtime ON clinic_receipt_settings FOR ALL TO db_app_runtime
 USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS maintenance ON clinic_receipt_settings;
CREATE POLICY maintenance ON clinic_receipt_settings TO db_migrator USING(true) WITH CHECK(true);
REVOKE ALL ON clinic_receipt_settings FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT, UPDATE ON clinic_receipt_settings TO db_app_runtime;
ALTER TABLE clinic_invoice_counter ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_invoice_counter FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_runtime ON clinic_invoice_counter;
CREATE POLICY tenant_runtime ON clinic_invoice_counter FOR ALL TO db_app_runtime
 USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS maintenance ON clinic_invoice_counter;
CREATE POLICY maintenance ON clinic_invoice_counter TO db_migrator USING(true) WITH CHECK(true);
REVOKE ALL ON clinic_invoice_counter FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT, UPDATE ON clinic_invoice_counter TO db_app_runtime;
