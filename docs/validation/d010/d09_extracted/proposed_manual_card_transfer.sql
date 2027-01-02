-- Disposable PO candidate, never an official migration.
-- Preserve the existing verified CARD_TO_CARD and ONLINE branches verbatim.
-- Manual transfer is a distinct staff-attested method without bank evidence.
DO $manual_card$
DECLARE
  item record;
  changed integer := 0;
  manual_condition text := 'payment_method = ''MANUAL_CARD_TRANSFER'' AND actor_type = ''STAFF_USER'' AND operator_user_id IS NOT NULL AND shift_id IS NOT NULL AND instrument_id IS NULL AND payment_attempt_id IS NULL AND verified_claim_id IS NULL AND provider_reference IS NULL AND verification_evidence_ref IS NULL AND terminal_state IS NULL AND verified_at_utc IS NULL';
BEGIN
  FOR item IN
    SELECT conname, pg_get_expr(conbin, conrelid) AS expr
    FROM pg_constraint
    WHERE conrelid = 'public.payment_receipts'::regclass
      AND contype = 'c'
      AND pg_get_expr(conbin, conrelid) LIKE '%payment_method%'
      AND pg_get_expr(conbin, conrelid) LIKE '%CARD_TO_CARD%'
  LOOP
    EXECUTE format('ALTER TABLE public.payment_receipts DROP CONSTRAINT %I', item.conname);
    EXECUTE format('ALTER TABLE public.payment_receipts ADD CONSTRAINT %I CHECK ((%s) OR (%s))', item.conname, item.expr, manual_condition);
    changed := changed + 1;
  END LOOP;
  IF changed <> 2 THEN
    RAISE EXCEPTION 'Unexpected payment-method constraint inventory; disposable manual-card candidate refused';
  END IF;
END $manual_card$;

ALTER TABLE public.payment_receipts ALTER COLUMN verified_at_utc DROP NOT NULL;
ALTER TABLE public.payment_receipts ADD CONSTRAINT receipt_manual_card_provenance_check CHECK (
  (payment_method = 'MANUAL_CARD_TRANSFER' AND verified_at_utc IS NULL AND actor_type = 'STAFF_USER'
    AND operator_user_id IS NOT NULL AND shift_id IS NOT NULL AND instrument_id IS NULL
    AND payment_attempt_id IS NULL AND verified_claim_id IS NULL AND provider_reference IS NULL
    AND verification_evidence_ref IS NULL AND terminal_state IS NULL)
  OR (payment_method <> 'MANUAL_CARD_TRANSFER' AND verified_at_utc IS NOT NULL)
);
CREATE TABLE public.ops_manual_card_candidate_marker (label text PRIMARY KEY);
INSERT INTO public.ops_manual_card_candidate_marker VALUES ('manual_card_staff_attested_disposable_v1');
REVOKE ALL ON TABLE public.ops_manual_card_candidate_marker FROM PUBLIC, db_app_runtime;
GRANT SELECT ON TABLE public.ops_manual_card_candidate_marker TO db_app_runtime;
