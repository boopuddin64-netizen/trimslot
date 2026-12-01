/** Barber debt payments. A Paystack link fixed to the exact debt, tagged as a debt payment (not a booking).
 *  Money goes to TrimSlot's main account (no subaccount split), so nothing is paid out to the barber from it.
 *  Confirmed only after Paystack verifies the payment, and recorded once per reference. */
import { Db } from './db';
import { paystackFetch } from './paystack';
import { AppError } from './errors';
import { isoNow } from './time';
import { randomBytes } from 'crypto';

export const DEBT_PURPOSE = 'BARBER_DEBT';

/** What the barber owes TrimSlot now: refund shortfalls and advances, less what has been repaid. */
export async function debtOwedKobo(db: Db, barberId: number): Promise<number> {
  const r = await db.one<{ owed: string }>(`SELECT COALESCE(SUM(CASE WHEN kind IN ('REFUND_SHORTFALL','ADVANCE') THEN amount_kobo ELSE -amount_kobo END), 0)::text AS owed FROM barber_debt_ledger WHERE barber_id = $1`, [barberId]);
  return Math.max(0, Number(r.owed));
}

/** A payment link for exactly what the barber owes. Returns the link and the amount. */
export async function startDebtPayment(db: Db, barberId: number): Promise<{ reference: string; authorization_url: string; amount_kobo: number }> {
  const owed = await debtOwedKobo(db, barberId);
  if (owed <= 0) throw new AppError(409, 'NO_DEBT', 'You do not owe anything right now.');
  const user = await db.one<{ email: string }>(`SELECT u.email FROM barbers b JOIN users u ON u.id = b.user_id WHERE b.id = $1`, [barberId]);
  const reference = `TS-DEBT-${barberId}-${randomBytes(5).toString('hex')}`;
  const json = await paystackFetch('/transaction/initialize', { method: 'POST', body: JSON.stringify({
    email: user.email, amount: owed, reference,
    metadata: { purpose: DEBT_PURPOSE, barber_id: barberId },
  }) });
  await db.query(`INSERT INTO barber_topups (barber_id, reference, amount_kobo) VALUES ($1,$2,$3)`, [barberId, reference, owed]);
  return { reference, authorization_url: json.data.authorization_url, amount_kobo: owed };
}

/** Called from the webhook (and from the sweeper for any link still open). Credits the debt only after Paystack confirms the amount. Idempotent. */
export async function confirmDebtPayment(db: Db, reference: string): Promise<'confirmed' | 'already_confirmed' | 'not_paid' | 'amount_mismatch' | 'unknown_reference'> {
  const t = await db.maybeOne<{ id: number; barber_id: number; amount_kobo: number; verified_at: string | null }>(`SELECT id, barber_id, amount_kobo, verified_at FROM barber_topups WHERE reference = $1`, [reference]);
  if (!t) return 'unknown_reference';
  if (t.verified_at) return 'already_confirmed';
  const v = (await paystackFetch(`/transaction/verify/${encodeURIComponent(reference)}`))?.data;
  if (!v || v.status !== 'success') return 'not_paid';
  if (Number(v.amount) !== t.amount_kobo) return 'amount_mismatch';
  return db.tx(async (c) => {
    const claimed = await c.maybeOne<{ id: number }>(`UPDATE barber_topups SET verified_at = $2 WHERE id = $1 AND verified_at IS NULL RETURNING id`, [t.id, isoNow()]);
    if (!claimed) return 'already_confirmed' as const;
    await c.query(`INSERT INTO barber_debt_ledger (barber_id, kind, amount_kobo, topup_id, note) VALUES ($1,'REPAID_TOPUP',$2,$3,$4)`, [t.barber_id, t.amount_kobo, t.id, 'Paid through a debt link: ' + reference]);
    return 'confirmed' as const;
  });
}
