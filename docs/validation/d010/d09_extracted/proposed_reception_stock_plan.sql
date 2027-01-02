-- Disposable preview only. NULL preserves legacy recipe-at-completion behavior.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reception_stock_plan JSONB
    CHECK (reception_stock_plan IS NULL OR jsonb_typeof(reception_stock_plan) = 'object');
