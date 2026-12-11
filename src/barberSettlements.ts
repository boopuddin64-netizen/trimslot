import { Db } from './db';
import { paystackFetch } from './paystack';
import { logger } from './logger';

/**
 * Bank payouts for one barber, read from Paystack's settlement list (GET /settlement, filtered by the barber's subaccount).
 * Read-only. Paystack's docs do not show a subaccount field on each settlement, so the filter is trusted until a live
 * check confirms it. Amounts are in kobo, as in the rest of the app.
 */
export type BankSettlement = {
  id: number; status: string; settlement_date: string | null;
  total_amount_kobo: number; total_fees_kobo: number; effective_amount_kobo: number;
};

export async function barberBankSettlements(db: Db, barberId: number): Promise<{ settlements: BankSettlement[]; error: string | null }> {
  const b = await db.maybeOne<{ paystack_subaccount: string | null }>('SELECT paystack_subaccount FROM barbers WHERE id=$1', [barberId]);
  if (!b?.paystack_subaccount) return { settlements: [], error: null };
  try {
    const json: any = await paystackFetch(`/settlement?subaccount=${encodeURIComponent(b.paystack_subaccount)}&perPage=50`);
    const items: any[] = Array.isArray(json?.data) ? json.data : [];
    const settlements: BankSettlement[] = items.map((s) => ({
      id: Number(s.id), status: String(s.status || ''), settlement_date: s.settlement_date ?? null,
      total_amount_kobo: Number(s.total_amount) || 0, total_fees_kobo: Number(s.total_fees) || 0, effective_amount_kobo: Number(s.effective_amount) || 0,
    }));
    return { settlements, error: null };
  } catch (e: any) {
    logger.warn('barber_settlements_failed', { barberId, err: String(e?.message).slice(0, 120) });
    return { settlements: [], error: 'We could not load your bank payouts right now. Try again in a few minutes.' };
  }
}
