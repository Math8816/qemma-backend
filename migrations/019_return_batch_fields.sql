-- Pharmacy free returns carry batch details so stock and batch ledgers stay aligned.
ALTER TABLE public.return_items
  ADD COLUMN IF NOT EXISTS batch_number text,
  ADD COLUMN IF NOT EXISTS expiry_date date;

CREATE INDEX IF NOT EXISTS return_items_batch_idx
  ON public.return_items (tenant_id, product_id, batch_number)
  WHERE batch_number IS NOT NULL;
