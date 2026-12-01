-- A return marked for disposal never adds usable stock. Both movements are
-- immutable and have to enter the ledger as a matched pair.
CREATE OR REPLACE FUNCTION public.ops_stock_return_pair_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.movement_kind = 'RETURN' AND NEW.return_disposition = 'WRITE_OFF' THEN
    IF (SELECT count(*) FROM public.stock_movements m
        JOIN public.stock_movements r ON r.tenant_id = m.tenant_id AND r.id = NEW.id
        WHERE m.tenant_id = NEW.tenant_id AND m.item_id = NEW.item_id
          AND m.movement_kind = 'WRITE_OFF' AND m.original_movement_id = NEW.id
          AND m.lot_id = NEW.lot_id AND m.quantity_delta = -NEW.quantity_delta
          AND m.correlation_id = NEW.correlation_id AND m.xmin = r.xmin) <> 1 THEN
      RAISE EXCEPTION 'discarded stock return requires one matching write-off' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS ops_stock_return_pair_guard ON public.stock_movements;
CREATE CONSTRAINT TRIGGER ops_stock_return_pair_guard
  AFTER INSERT ON public.stock_movements DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ops_stock_return_pair_guard();
