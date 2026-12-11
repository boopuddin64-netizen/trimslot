import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers';
import { barberBankSettlements } from '../src/barberSettlements';

/** Stubs Paystack only; records the requested URL. Other URLs pass through. */
function stubPaystack(reply: () => Response) {
  const real = globalThis.fetch;
  const realKey = process.env.PAYSTACK_SECRET_KEY;
  const seen: string[] = [];
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_dummy_for_settlement_tests';
  globalThis.fetch = (async (url: any, init?: any) => {
    if (!String(url).includes('api.paystack.co')) return real(url, init);
    seen.push(String(url));
    return reply();
  }) as any;
  return { seen, restore: () => { globalThis.fetch = real; if (realKey === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = realKey; } };
}

const ok = () => new Response(JSON.stringify({ status: true, data: [
  { id: 555, status: 'success', settlement_date: '2026-12-10', total_amount: 400000, total_fees: 1000, effective_amount: 399000 },
] }), { status: 200, headers: { 'content-type': 'application/json' } });

test('bank payouts are asked for by the barber\'s subaccount and mapped to kobo', async () => {
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount='ACCT_settle_1' WHERE id=$1`, [s.barberId]);
  const stub = stubPaystack(ok);
  try {
    const r = await barberBankSettlements(s.db, s.barberId);
    assert.equal(r.error, null);
    assert.equal(r.settlements.length, 1);
    assert.equal(r.settlements[0].effective_amount_kobo, 399000);
    assert.equal(r.settlements[0].total_fees_kobo, 1000);
    assert.ok(stub.seen[0].includes('/settlement?subaccount=ACCT_settle_1'), stub.seen[0]);
  } finally { stub.restore(); }
});

test('a barber with no subaccount gets an empty list and Paystack is not called', async () => {
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount=NULL WHERE id=$1`, [s.barberId]);
  const stub = stubPaystack(ok);
  try {
    const r = await barberBankSettlements(s.db, s.barberId);
    assert.deepEqual(r, { settlements: [], error: null });
    assert.equal(stub.seen.length, 0);
  } finally { stub.restore(); }
});

test('a Paystack failure shows a message instead of breaking the balance page', async () => {
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount='ACCT_settle_2' WHERE id=$1`, [s.barberId]);
  const stub = stubPaystack(() => new Response('server error', { status: 500 }));
  try {
    const r = await barberBankSettlements(s.db, s.barberId);
    assert.equal(r.settlements.length, 0);
    assert.ok(r.error);
  } finally { stub.restore(); }
});
