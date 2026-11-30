-- 030: Confirm a refund from Paystack's refund webhook instead of marking it done when Paystack accepts the request.
-- paystack_refund_id: Paystack's refund id (matches refund.processed / refund.failed events).
-- refund_sent_kobo: the net amount sent to Paystack, so the confirmation can be checked against it.
-- refund_confirmed_at: when Paystack reported the refund processed. Additive only.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS paystack_refund_id BIGINT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_sent_kobo INTEGER;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_confirmed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_payments_paystack_refund_id ON payments (paystack_refund_id) WHERE paystack_refund_id IS NOT NULL;
