-- Row locks require UPDATE privileges on PostgreSQL. Serialize note actions
-- while keeping the note ledger append-only for the runtime role.
CREATE OR REPLACE FUNCTION public.ops_note_action_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM 1 FROM public.patient_operational_notes
    WHERE tenant_id = NEW.tenant_id AND id = NEW.note_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'operational note is unavailable' USING ERRCODE = '23503';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'ops.note-action:' || NEW.tenant_id::text || ':' || NEW.note_id::text, 0
  ));
  IF EXISTS (
    SELECT 1 FROM public.patient_note_actions
      WHERE tenant_id = NEW.tenant_id AND note_id = NEW.note_id AND action_kind = 'RETRACT'
  ) THEN
    RAISE EXCEPTION 'retracted operational note cannot receive further actions' USING ERRCODE = '23514', CONSTRAINT = 'patient_note_actions_terminal';
  END IF;
  RETURN NEW;
END $$;
