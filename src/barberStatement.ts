import { Db } from './db';

/**
 * The barber's own statement: every movement of money into and out of their Paystack account, in order,
 * with the Paystack reference and the reason. The running balance is "in the account so far", before Paystack
 * pays it out to the bank. Settlements to the bank are NOT in this statement (Paystack records them).
 */
export type StatementLine = {
  at: string;
  kind: 'PAYMENT' | 'REFUND' | 'TOPUP' | 'COMMISSION';
  description: string;
  reference: string | null;
  in_kobo: number;
  out_kobo: number;
  balance_kobo: number | null;      // null for lines that do not move money (commission owed)
  status: string;
  details?: { price_kobo?: number; paystack_fee_kobo?: number; trimslot_charge_kobo?: number; commission_taken_kobo?: number; commission_owed_kobo?: number };
};

export async function barberStatement(db: Db, barberId: number, limit = 200): Promise<{ lines: StatementLine[]; balance_kobo: number; settlement_note: string }> {
  const payments = await db.many<any>(`
    SELECT p.id, p.reference, p.booking_id, p.plan_purchase_id, p.payout_kobo, p.debt_netted_kobo, p.barber_fee_kobo, p.refund_status,
           COALESCE(p.price_kobo, p.amount_kobo - COALESCE(p.booking_fee_kobo, 0)) AS price_kobo, COALESCE(p.verified_at, p.created_at) AS at,
           b.service_name, b.platform_charge_kobo AS booking_charge_kobo, pp.platform_charge_kobo AS plan_charge_kobo
    FROM payments p
    LEFT JOIN bookings b ON b.id = p.booking_id
    LEFT JOIN plan_purchases pp ON pp.id = p.plan_purchase_id
    WHERE p.barber_id = $1 AND p.status = 'SUCCESS'`, [barberId]);
  const refunds = await db.many<any>(`
    SELECT l.reference, l.amount_kobo, l.created_at AS at, l.note, p.refund_status, p.booking_id, b.service_name
    FROM refund_ledger l JOIN payments p ON p.id = l.payment_id LEFT JOIN bookings b ON b.id = p.booking_id
    WHERE p.barber_id = $1 AND l.event = 'SENT'`, [barberId]);
  const topups = await db.many<any>(`SELECT reference, amount_kobo, verified_at AS at FROM barber_topups WHERE barber_id = $1 AND verified_at IS NOT NULL`, [barberId]);
  const commissions = await db.many<any>(`SELECT id, booking_id, amount_kobo, status, created_at AS at FROM commission_ledger WHERE barber_id = $1 AND kind = 'COMMISSION'`, [barberId]);

  const lines: Omit<StatementLine, 'balance_kobo'>[] = [];
  for (const p of payments) {
    const charge = p.booking_charge_kobo ?? p.plan_charge_kobo ?? null;
    const what = p.service_name ? `${p.service_name} (booking #${p.booking_id})` : `Plan sale`;
    lines.push({
      at: new Date(p.at).toISOString(), kind: 'PAYMENT', description: `Customer paid: ${what}`, reference: p.reference,
      in_kobo: Number(p.payout_kobo) || 0, out_kobo: 0,
      status: p.refund_status === 'REFUNDED' ? 'Refunded (see refund line)' : 'Received',
      details: {
        price_kobo: Number(p.price_kobo) || 0, paystack_fee_kobo: Number(p.barber_fee_kobo) || 0,
        trimslot_charge_kobo: charge == null ? undefined : Number(charge), commission_taken_kobo: Number(p.debt_netted_kobo) || 0,
      },
    });
  }
  for (const r of refunds) {
    // Money leaves the account only while the refund stands. A refund that Paystack later failed went back to waiting.
    if (!['REFUNDED', 'REFUND_REQUESTED'].includes(r.refund_status)) continue;
    lines.push({
      at: new Date(r.at).toISOString(), kind: 'REFUND', description: `Refund to customer: ${r.service_name ?? 'booking'}${r.booking_id ? ` (booking #${r.booking_id})` : ''}`,
      reference: r.reference, in_kobo: 0, out_kobo: Number(r.amount_kobo) || 0,
      status: r.refund_status === 'REFUNDED' ? 'Paid out' : 'Sent to Paystack, waiting to be confirmed',
    });
  }
  for (const t of topups) {
    lines.push({ at: new Date(t.at).toISOString(), kind: 'TOPUP', description: 'Top-up to pay waiting refunds (includes Paystack fee)', reference: t.reference,
      in_kobo: Number(t.amount_kobo) || 0, out_kobo: 0, status: 'Received' });
  }
  for (const c of commissions) {
    lines.push({ at: new Date(c.at).toISOString(), kind: 'COMMISSION', description: `Commission owed${c.booking_id ? ` · booking #${c.booking_id}` : ''}`, reference: null,
      in_kobo: 0, out_kobo: 0, status: c.status === 'SETTLED' ? 'Settled from your payments' : c.status === 'WAIVED' ? 'Waived' : 'Owed, taken from your next online payments',
      details: { commission_owed_kobo: Number(c.amount_kobo) || 0 } });
  }

  lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  let balance = 0;
  const withBalance: StatementLine[] = lines.map((l) => {
    const moves = l.kind === 'COMMISSION' ? false : true;
    if (moves) balance += l.in_kobo - l.out_kobo;
    return { ...l, balance_kobo: moves ? balance : null };
  });
  return {
    lines: withBalance.reverse().slice(0, limit),
    balance_kobo: balance,
    settlement_note: 'This is what is in your Paystack account so far. Paystack then pays it out to your bank account on its own schedule. Those bank payouts are shown in your Paystack records, not here.',
  };
}
