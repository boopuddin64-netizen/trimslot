-- 031: Our own refund ledger, next to Paystack's. Append-only: one row when we send a refund, one when Paystack confirms or fails it.
-- Also two read-only views for reconciliation: refund_reconciliation (our sent vs Paystack's amount and deductions) and fee_variance (estimated vs actual Paystack fee).
-- RLS on with no policies, same as admin_sessions: only the server's own connection reads or writes this. Additive only.
CREATE TABLE IF NOT EXISTS refund_ledger (
  id BIGSERIAL PRIMARY KEY,
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  reference TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('SENT', 'CONFIRMED', 'FAILED')),
  paystack_refund_id BIGINT,
  gross_kobo INTEGER,
  ps_fee_kobo INTEGER,
  amount_kobo INTEGER,
  paystack_amount_kobo INTEGER,
  paystack_deducted_kobo INTEGER,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_refund_ledger_payment ON refund_ledger (payment_id, id);
ALTER TABLE refund_ledger ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE VIEW refund_reconciliation AS
SELECT p.id AS payment_id, p.reference, p.refund_status, p.paystack_refund_id, p.refund_confirmed_at,
  s.amount_kobo AS sent_kobo, s.gross_kobo, s.ps_fee_kobo AS ps_fee_kobo_at_send,
  c.paystack_amount_kobo, c.paystack_deducted_kobo,
  (c.paystack_amount_kobo IS NOT NULL AND c.paystack_amount_kobo IS DISTINCT FROM s.amount_kobo) AS amount_mismatch,
  (p.refund_status = 'REFUNDED' AND c.id IS NULL) AS refunded_without_paystack_confirmation
FROM payments p
LEFT JOIN LATERAL (SELECT * FROM refund_ledger l WHERE l.payment_id = p.id AND l.event = 'SENT' ORDER BY l.id DESC LIMIT 1) s ON TRUE
LEFT JOIN LATERAL (SELECT * FROM refund_ledger l WHERE l.payment_id = p.id AND l.event = 'CONFIRMED' ORDER BY l.id DESC LIMIT 1) c ON TRUE
WHERE p.refund_status IS NOT NULL;

CREATE OR REPLACE VIEW fee_variance AS
SELECT p.id AS payment_id, p.reference, p.created_at, p.amount_kobo, p.ps_fee_est_kobo, p.ps_fee_actual_kobo,
  (p.ps_fee_est_kobo - p.ps_fee_actual_kobo) AS variance_kobo
FROM payments p
WHERE p.ps_fee_actual_kobo IS NOT NULL AND p.ps_fee_est_kobo IS NOT NULL;
