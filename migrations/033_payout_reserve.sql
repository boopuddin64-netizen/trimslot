-- 033 (DRAFT, not applied): the amount TrimSlot keeps in its Paystack balance. Money above it can be transferred out; money at or below it stays.
-- Default 20,000 naira. Changed only by an admin with the admin PIN. Additive only.
ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS payout_reserve_kobo INTEGER NOT NULL DEFAULT 2000000 CHECK (payout_reserve_kobo >= 0);
