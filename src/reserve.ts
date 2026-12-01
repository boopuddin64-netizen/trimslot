/** The payout reserve: an amount TrimSlot keeps in its Paystack balance (for refund shortfalls and barber debt).
 *  Only money above it may be transferred out. Paystack has no reserve setting, so this is enforced by our payout job. */
import { z } from 'zod';
import { Router } from 'express';
import { Db } from './db';
import { badRequest } from './errors';
import { requirePin } from './adminPin';
import { audit } from './helpers';
import { parse } from './validation';

export const DEFAULT_RESERVE_KOBO = 2000000;   // 20,000 naira
export const MAX_RESERVE_KOBO = 100000000;     // 1,000,000 naira: a sanity cap

/** How much may be transferred out of the balance: everything above the reserve, never negative. */
export function transferableKobo(balanceKobo: number, reserveKobo: number): number {
  return Math.max(0, Math.floor(balanceKobo) - Math.max(0, Math.floor(reserveKobo)));
}

export async function getReserveKobo(db: Db): Promise<number> {
  const r = await db.maybeOne<{ payout_reserve_kobo: number }>(`SELECT payout_reserve_kobo FROM platform_settings WHERE id = 1`);
  return r ? Number(r.payout_reserve_kobo) : DEFAULT_RESERVE_KOBO;
}

export function registerReserveRoutes(api: Router, db: Db, guard: any, wrap: (fn: (req: any, res: any) => any) => any) {
  api.get('/admin/payout-reserve', guard, wrap(async (_req: any, res: any) => {
    res.json({ reserve_kobo: await getReserveKobo(db) });
  }));
  // Changing the reserve needs the admin PIN, and is written to the audit log with the old and new amounts.
  api.post('/admin/payout-reserve', guard, wrap(async (req: any, res: any) => {
    const d = parse(z.object({ reserve_kobo: z.number().int().min(0).max(MAX_RESERVE_KOBO), reason: z.string().trim().min(3).max(300) }), req.body);
    await requirePin(db, req);
    const before = await getReserveKobo(db);
    if (d.reserve_kobo === before) throw badRequest('That is already the reserve.');
    await db.tx(async (t) => {
      await t.query(`UPDATE platform_settings SET payout_reserve_kobo = $1 WHERE id = 1`, [d.reserve_kobo]);
      await audit(t, null, { id: null, role: 'admin' }, 'ADMIN_PAYOUT_RESERVE_SET', { before_kobo: before, after_kobo: d.reserve_kobo, reason: d.reason });
    });
    res.json({ reserve_kobo: d.reserve_kobo, previous_kobo: before });
  }));
}
