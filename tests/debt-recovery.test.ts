import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers';
import { previewBreakdown, planCheckoutSplit } from '../src/ledger';

test('checkout takes no debt share, even while a refund shortfall is recorded', async () => {
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount='ACCT_debt_test' WHERE id=$1`, [s.barberId]);
  await s.db.query(`INSERT INTO barber_debt_ledger (barber_id, kind, amount_kobo, note) VALUES ($1,'REFUND_SHORTFALL',900000000,'test')`, [s.barberId]);
  const barber = await s.db.one<any>('SELECT id, paystack_subaccount, fee_percent_override, fee_flat_kobo_override FROM barbers WHERE id=$1', [s.barberId]);
  const bd = await previewBreakdown(s.db, barber, 500000);
  const plan = await planCheckoutSplit(s.db, barber, bd);
  assert.equal(plan.netted, 0, 'no commission outstanding in this test');
  assert.equal((plan as any).recovered, undefined, 'no debt share is returned at all');
  assert.equal(plan.charge, bd.total_kobo - bd.payout_kobo);
});
