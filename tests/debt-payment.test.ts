import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, setNow, WED } from './helpers';
import { createBooking } from '../src/bookingService';
import { queuedRefundsKobo, startTopUp, confirmDebtPayment, topUpChargeKobo } from '../src/debtPayments';
import { handleWebhook, computeSignature } from '../src/paystack';
import { MOCK_SECRET } from '../src/config';
import { getSettings } from '../src/plans';
import { feeSettingsOf, processorFeeKobo } from '../src/fees';

function stub(verify: { status: string; amount: number } | null) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: any) => {
    const body = String(url).includes('/transaction/initialize')
      ? { status: true, data: { authorization_url: 'https://checkout.paystack.test/x' } }
      : { status: true, data: verify };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as any;
  return () => { globalThis.fetch = real; };
}

/** A barber with a payout account and two refunds waiting for money (service prices 5,000 and 3,000 naira). */
async function withQueuedRefunds() {
  setNow(`${WED}T08:00:00+01:00`);
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount = 'ACCT_test_barber' WHERE id = $1`, [s.barberId]);
  const ss = s as any;
  for (const [i, ref, kobo, time] of [[1, 'TS-Q-1', 500000, '10:00'], [2, 'TS-Q-2', 300000, '11:00']] as const) {
    const b = await createBooking(s.db, ss.customerIds[0], { barber_id: s.barberId, service_id: ss.serviceIds[i], date: WED, time, payment_option: 'ONLINE' });
    await s.db.query(`INSERT INTO payments (booking_id, reference, provider, amount_kobo, fee_kobo, status, created_at, barber_id, refund_status, price_kobo, booking_fee_kobo)
      VALUES ($1,$2,'PAYSTACK',$3,0,'SUCCESS',now(),$4,'NEEDS_REFUND',$3,0)`, [b.id, ref, kobo, s.barberId]);
  }
  return s;
}

test('the queue total is the sum of refunds waiting for this barber', async () => {
  const s = await withQueuedRefunds();
  assert.equal(await queuedRefundsKobo(s.db, s.barberId), 800000);
});

test('the top-up is grossed up so the subaccount receives exactly the queued total', async () => {
  const s = await withQueuedRefunds();
  const amount = await topUpChargeKobo(s.db, 800000);
  const fees = feeSettingsOf(await getSettings(s.db));
  assert.ok(amount > 800000, 'the barber pays more than the queued total');
  assert.ok(amount - processorFeeKobo(amount, fees) >= 800000, 'after the fee, the subaccount still has the full total');
});

test('a top-up link is created for the queued total, into the barber subaccount', async () => {
  const s = await withQueuedRefunds();
  const restore = stub(null);
  try {
    const link = await startTopUp(s.db, s.barberId);
    assert.equal(link.queued_kobo, 800000);
    assert.match(link.reference, /^TS-TOPUP-/);
    const row = await s.db.one<any>(`SELECT amount_kobo, verified_at FROM barber_topups WHERE reference=$1`, [link.reference]);
    assert.equal(row.amount_kobo, link.amount_kobo);
    assert.equal(row.verified_at, null);
  } finally { restore(); }
});

test('no top-up when no refunds are waiting', async () => {
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount = 'ACCT_test_barber' WHERE id = $1`, [s.barberId]);
  await assert.rejects(startTopUp(s.db, s.barberId), /No refunds are waiting/);
});

test('a verified top-up of the exact amount is confirmed once', async () => {
  const s = await withQueuedRefunds();
  const restore = stub(null);
  let link: any;
  try { link = await startTopUp(s.db, s.barberId); } finally { restore(); }
  const restore2 = stub({ status: 'success', amount: link.amount_kobo });
  try {
    assert.equal(await confirmDebtPayment(s.db, link.reference), 'confirmed');
    assert.equal(await confirmDebtPayment(s.db, link.reference), 'already_confirmed');
    const row = await s.db.one<any>(`SELECT verified_at FROM barber_topups WHERE reference=$1`, [link.reference]);
    assert.ok(row.verified_at);
  } finally { restore2(); }
});

test('a top-up whose amount differs from the link is not confirmed', async () => {
  const s = await withQueuedRefunds();
  const restore = stub(null);
  let link: any;
  try { link = await startTopUp(s.db, s.barberId); } finally { restore(); }
  const restore2 = stub({ status: 'success', amount: 100 });
  try {
    assert.equal(await confirmDebtPayment(s.db, link.reference), 'amount_mismatch');
  } finally { restore2(); }
});

test('a signed top-up webhook is routed to the top-up, not the booking flow', async () => {
  const s = await withQueuedRefunds();
  const restore = stub(null);
  let link: any;
  try { link = await startTopUp(s.db, s.barberId); } finally { restore(); }
  const restore2 = stub({ status: 'success', amount: link.amount_kobo });
  try {
    const raw = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: link.reference, metadata: { purpose: 'BARBER_DEBT', barber_id: s.barberId } } }));
    const res = await handleWebhook(s.db, raw, computeSignature(raw, MOCK_SECRET));
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'debt_confirmed');
  } finally { restore2(); }
});
