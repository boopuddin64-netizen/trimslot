/** Barber top-up payments. A Paystack link for the total of the barber's queued refunds, plus Paystack's fee.
 *  The money goes 100% into the barber's own subaccount, so the queued refunds can be paid from it.
 *  Confirmed only after Paystack verifies the payment, recorded once per reference, and then the queue is retried. */
import { Db } from './db';
import { paystackFetch, requestRefund } from './paystack';
import { AppError } from './errors';
import { isoNow } from './time';
import { randomBytes } from 'crypto';
import { feeSettingsOf, processorFeeKobo } from './fees';
import { getSettings } from './plans';

export const DEBT_PURPOSE = 'BARBER_DEBT';

/** Total of the barber's refunds that are waiting for money in their subaccount. */
export async function queuedRefundsKobo(db: Db, barberId: number): Promise<number> {
  const r = await db.one<{ total: string }>(`SELECT COALESCE(SUM(CASE WHEN refund_amount_kobo IS NOT NULL THEN refund_amount_kobo
      ELSE COALESCE(price_kobo, amount_kobo - COALESCE(booking_fee_kobo, 0)) END), 0)::text AS total
    FROM payments WHERE barber_id = $1 AND refund_status = 'NEEDS_REFUND' AND COALESCE(refund_reason,'') <> 'Amount mismatch'`, [barberId]);
  return Number(r.total);
}

/** The amount the barber must pay so that, after Paystack's fee is taken from the subaccount's share, the subaccount receives exactly `totalKobo`. */
export async function topUpChargeKobo(db: Db, totalKobo: number): Promise<number> {
  const s = feeSettingsOf(await getSettings(db));
  let x = totalKobo;
  for (let i = 0; i < 5; i++) x = totalKobo + processorFeeKobo(x, s);   // fee depends on the amount, so iterate to a fixed point
  return x;
}

/** A payment link for the queued refunds. Returns the link and the amount the barber pays. */
export async function startTopUp(db: Db, barberId: number): Promise<{ reference: string; authorization_url: string; amount_kobo: number; queued_kobo: number }> {
  const queued = await queuedRefundsKobo(db, barberId);
  if (queued <= 0) throw new AppError(409, 'NO_QUEUED_REFUNDS', 'No refunds are waiting right now.');
  const barber = await db.one<{ email: string; paystack_subaccount: string | null }>(`SELECT u.email, b.paystack_subaccount FROM barbers b JOIN users u ON u.id = b.user_id WHERE b.id = $1`, [barberId]);
  if (!barber.paystack_subaccount) throw new AppError(409, 'NO_SUBACCOUNT', 'This barber has no payout account yet.');
  const amount = await topUpChargeKobo(db, queued);
  const reference = `TS-TOPUP-${barberId}-${randomBytes(5).toString('hex')}`;
  // bearer 'subaccount': the Paystack fee comes out of the subaccount's share, which the gross-up above already covers.
  const json = await paystackFetch('/transaction/initialize', { method: 'POST', body: JSON.stringify({
    email: barber.email, amount, reference, subaccount: barber.paystack_subaccount, bearer: 'subaccount',
    metadata: { purpose: DEBT_PURPOSE, barber_id: barberId, queued_kobo: queued },
  }) });
  await db.query(`INSERT INTO barber_topups (barber_id, reference, amount_kobo) VALUES ($1,$2,$3)`, [barberId, reference, amount]);
  return { reference, authorization_url: json.data.authorization_url, amount_kobo: amount, queued_kobo: queued };
}

/** Called from the webhook. Confirms the payment with Paystack, then retries the barber's queued refunds, oldest first. Idempotent. */
export async function confirmDebtPayment(db: Db, reference: string): Promise<'confirmed' | 'already_confirmed' | 'not_paid' | 'amount_mismatch' | 'unknown_reference'> {
  const t = await db.maybeOne<{ id: number; barber_id: number; amount_kobo: number; verified_at: string | null }>(`SELECT id, barber_id, amount_kobo, verified_at FROM barber_topups WHERE reference = $1`, [reference]);
  if (!t) return 'unknown_reference';
  if (t.verified_at) return 'already_confirmed';
  const v = (await paystackFetch(`/transaction/verify/${encodeURIComponent(reference)}`))?.data;
  if (!v || v.status !== 'success') return 'not_paid';
  if (Number(v.amount) !== t.amount_kobo) return 'amount_mismatch';
  const claimed = await db.maybeOne<{ id: number }>(`UPDATE barber_topups SET verified_at = $2 WHERE id = $1 AND verified_at IS NULL RETURNING id`, [t.id, isoNow()]);
  if (!claimed) return 'already_confirmed';
  await retryQueuedRefunds(db, t.barber_id);
  return 'confirmed';
}

/** Retry each refund waiting for this barber, oldest first. Each one is claimed by requestRefund, so none is sent twice. */
export async function retryQueuedRefunds(db: Db, barberId: number): Promise<number> {
  const waiting = await db.many<{ reference: string }>(`SELECT reference FROM payments WHERE barber_id = $1 AND refund_status = 'NEEDS_REFUND' AND COALESCE(refund_reason,'') <> 'Amount mismatch' ORDER BY id`, [barberId]);
  let sent = 0;
  for (const w of waiting) {
    if ((await requestRefund(db, w.reference)) === 'requested') sent++;
  }
  return sent;
}
