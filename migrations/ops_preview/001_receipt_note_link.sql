-- Disposable operations schema only, after invoice_documents and appointment_operational_notes.
-- Run in a transaction. No historic note is opted in by this upgrade.
ALTER TABLE public.appointment_operational_notes
  ADD COLUMN IF NOT EXISTS receipt_invoice_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.appointment_operational_notes'::regclass
      AND conname='appointment_note_invoice_tenant_fk'
  ) THEN
    ALTER TABLE public.appointment_operational_notes
      ADD CONSTRAINT appointment_note_invoice_tenant_fk
      FOREIGN KEY (tenant_id,receipt_invoice_id)
      REFERENCES public.invoice_documents(tenant_id,id) NOT VALID;
  END IF;
END $$;
ALTER TABLE public.appointment_operational_notes
  VALIDATE CONSTRAINT appointment_note_invoice_tenant_fk;
CREATE INDEX IF NOT EXISTS appointment_notes_print_idx ON
  public.appointment_operational_notes(tenant_id,receipt_invoice_id)
  WHERE receipt_invoice_id IS NOT NULL;
