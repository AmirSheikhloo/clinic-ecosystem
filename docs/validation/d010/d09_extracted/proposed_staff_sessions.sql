-- Disposable tenant-plane candidate for human staff sessions. No Alembic allocation.
CREATE TABLE IF NOT EXISTS staff_sessions (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    started_at timestamptz NOT NULL,
    absolute_expires_at timestamptz NOT NULL,
    idle_expires_at timestamptz NOT NULL,
    idle_seconds integer NOT NULL CHECK (idle_seconds IN (900, 1800)),
    revoked_at timestamptz,
    revoked_reason text CHECK (revoked_reason IN ('logout', 'credential_reuse', 'account_changed', 'administrative')),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, account_id) REFERENCES user_accounts (tenant_id, id),
    CHECK (started_at < absolute_expires_at AND idle_expires_at <= absolute_expires_at),
    CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS ix_staff_sessions_active_account
    ON staff_sessions (tenant_id, account_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS staff_session_credentials (
    tenant_id uuid NOT NULL,
    session_id uuid NOT NULL,
    digest bytea NOT NULL CHECK (octet_length(digest)=32),
    issued_at timestamptz NOT NULL,
    consumed_at timestamptz,
    PRIMARY KEY (tenant_id, digest),
    FOREIGN KEY (tenant_id, session_id) REFERENCES staff_sessions (tenant_id, id),
    CHECK (consumed_at IS NULL OR consumed_at >= issued_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_session_current_credential
    ON staff_session_credentials (tenant_id, session_id) WHERE consumed_at IS NULL;

ALTER TABLE staff_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE staff_session_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_session_credentials FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS staff_sessions_tenant ON staff_sessions;
CREATE POLICY staff_sessions_tenant ON staff_sessions TO db_app_runtime
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
DROP POLICY IF EXISTS staff_session_credentials_tenant ON staff_session_credentials;
CREATE POLICY staff_session_credentials_tenant ON staff_session_credentials TO db_app_runtime
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS staff_sessions_maintenance ON staff_sessions;
CREATE POLICY staff_sessions_maintenance ON staff_sessions TO db_migrator USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS staff_session_credentials_maintenance ON staff_session_credentials;
CREATE POLICY staff_session_credentials_maintenance ON staff_session_credentials TO db_migrator USING (true) WITH CHECK (true);

REVOKE ALL ON staff_sessions, staff_session_credentials FROM PUBLIC, db_app_runtime;
GRANT SELECT, INSERT ON staff_sessions, staff_session_credentials TO db_app_runtime;
GRANT UPDATE (idle_expires_at, revoked_at, revoked_reason) ON staff_sessions TO db_app_runtime;
GRANT UPDATE (consumed_at) ON staff_session_credentials TO db_app_runtime;

CREATE OR REPLACE FUNCTION revoke_changed_staff_account_sessions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $staff_session_trigger$
BEGIN
    IF (OLD.is_active AND NOT NEW.is_active) OR OLD.password_hash_argon2id IS DISTINCT FROM NEW.password_hash_argon2id THEN
        UPDATE public.staff_sessions SET revoked_at=clock_timestamp(), revoked_reason='account_changed'
        WHERE tenant_id=NEW.tenant_id AND account_id=NEW.id AND revoked_at IS NULL;
    END IF;
    RETURN NEW;
END;
$staff_session_trigger$;

DROP TRIGGER IF EXISTS revoke_changed_staff_account_sessions ON user_accounts;
CREATE TRIGGER revoke_changed_staff_account_sessions
    AFTER UPDATE OF is_active, password_hash_argon2id ON user_accounts
    FOR EACH ROW EXECUTE FUNCTION revoke_changed_staff_account_sessions();
