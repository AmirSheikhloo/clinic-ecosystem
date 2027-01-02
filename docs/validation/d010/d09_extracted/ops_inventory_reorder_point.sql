-- Disposable operational configuration. NULL means no configured threshold.
ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS low_stock_threshold_scaled BIGINT
  CHECK (low_stock_threshold_scaled BETWEEN 0 AND 9007199254740991);
