-- Disposable rule configuration. Earned amounts remain in the existing revenue-share ledger.
CREATE TABLE IF NOT EXISTS public.practitioner_share_rule_versions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant_registry(tenant_id),
  staff_profile_id uuid NOT NULL,
  service_id uuid NULL,
  version integer NOT NULL CHECK (version > 0),
  rule_kind text NOT NULL CHECK (rule_kind IN ('PERCENT_BPS', 'FIXED_IRR')),
  rule_value bigint NOT NULL CHECK (rule_value >= 0),
  is_active boolean NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at_utc timestamptz NOT NULL,
  UNIQUE NULLS NOT DISTINCT (tenant_id, staff_profile_id, service_id, version),
  FOREIGN KEY (tenant_id, staff_profile_id) REFERENCES staff_profiles(tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES services(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by_user_id) REFERENCES user_accounts(tenant_id, id),
  CHECK (rule_kind <> 'PERCENT_BPS' OR rule_value <= 10000)
);

ALTER TABLE public.practitioner_share_rule_versions
  ADD COLUMN IF NOT EXISTS discount_policy text NOT NULL DEFAULT 'AFFECTS_SHARE'
  CHECK (discount_policy IN ('AFFECTS_SHARE', 'CLINIC_FUNDED'));

ALTER TABLE public.practitioner_share_rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.practitioner_share_rule_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.practitioner_share_rule_versions FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON public.practitioner_share_rule_versions TO db_app_runtime;
DROP POLICY IF EXISTS share_rule_tenant ON public.practitioner_share_rule_versions;
CREATE POLICY share_rule_tenant ON public.practitioner_share_rule_versions TO db_app_runtime
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS share_rule_maintenance ON public.practitioner_share_rule_versions;
CREATE POLICY share_rule_maintenance ON public.practitioner_share_rule_versions TO db_migrator
  USING (true) WITH CHECK (true);
