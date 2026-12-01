-- 032 (DRAFT, not applied): barber debt to TrimSlot, advances and top-ups.
-- barber_virtual_accounts: the Paystack dedicated account each barber tops up into (one per barber).
-- barber_debt_ledger: append-only. Every change to what a barber owes: refund shortfall, advance paid out, repayment from a top-up or a payout.
-- barber_topups: each credit received on the dedicated account, once per Paystack reference (idempotent).
-- RLS on with no policies, same as refund_ledger. Additive only.
CREATE TABLE IF NOT EXISTS barber_virtual_accounts (
  id BIGSERIAL PRIMARY KEY,
  barber_id INTEGER NOT NULL UNIQUE REFERENCES barbers(id),
  customer_code TEXT NOT NULL,
  account_number TEXT NOT NULL UNIQUE,
  bank_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE barber_virtual_accounts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS barber_debt_ledger (
  id BIGSERIAL PRIMARY KEY,
  barber_id INTEGER NOT NULL REFERENCES barbers(id),
  kind TEXT NOT NULL CHECK (kind IN ('REFUND_SHORTFALL', 'ADVANCE', 'REPAID_TOPUP', 'REPAID_PAYOUT')),
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  payment_id INTEGER REFERENCES payments(id),
  topup_id BIGINT,
  payout_ref TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_barber_debt_ledger_barber ON barber_debt_ledger (barber_id, id);
ALTER TABLE barber_debt_ledger ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS barber_topups (
  id BIGSERIAL PRIMARY KEY,
  barber_id INTEGER NOT NULL REFERENCES barbers(id),
  reference TEXT NOT NULL UNIQUE,
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE barber_topups ENABLE ROW LEVEL SECURITY;
