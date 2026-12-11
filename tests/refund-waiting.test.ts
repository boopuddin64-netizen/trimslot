import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, setNow, WED } from './helpers';
import { createBooking } from '../src/bookingService';
import { requestRefund, isWaitingForFunds } from '../src/paystack';

/** Paystack answers every refund call with the given message. */
function stubRefund(message: string) {
  const real = globalThis.fetch;
  const realKey = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_dummy_for_refund_tests';   // turns off mock mode so the refund call is made
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: false, message }), { status: 400, headers: { 'content-type': 'application/json' } })) as any;
  return () => {
    globalThis.fetch = real;
    if (realKey === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = realKey;
  };
}

async function queuedRefund() {
  setNow(`${WED}T08:00:00+01:00`);
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount = 'ACCT_test_barber' WHERE id = $1`, [s.barberId]);
  const ss = s as any;
  const b = await createBooking(s.db, ss.customerIds[0], { barber_id: s.barberId, service_id: ss.serviceIds[0], date: WED, time: '10:00', payment_option: 'ONLINE' });
  await s.db.query(`INSERT INTO payments (booking_id, reference, provider, amount_kobo, fee_kobo, status, created_at, barber_id, refund_status, price_kobo, booking_fee_kobo)
    VALUES ($1,'TS-W-1','PAYSTACK',500000,0,'SUCCESS',now(),$2,'NEEDS_REFUND',500000,0)`, [b.id, s.barberId]);
  return s;
}

test('a refund the barber cannot cover waits instead of failing', async () => {
  const s = await queuedRefund();
  const restore = stubRefund('Insufficient balance in subaccount');
  try {
    for (let i = 0; i < 5; i++) await requestRefund(s.db, 'TS-W-1');
  } finally { restore(); }
  const waits = await s.db.one(`SELECT COUNT(*)::int c FROM refund_ledger WHERE reference='TS-W-1' AND note LIKE 'WAITING%'`);
  assert.equal(waits.c, 5, 'every try is recorded as a wait');
  const admin = await s.db.one(`SELECT COUNT(*)::int c FROM admin_notifications WHERE event='REFUND_FAILED'`);
  assert.equal(admin.c, 0, 'no failure alert for a wait');
  const row = await s.db.one(`SELECT refund_status FROM payments WHERE reference='TS-W-1'`);
  assert.equal(row.refund_status, 'NEEDS_REFUND', 'the refund stays queued');
});

test('a refund that fails for another reason still stops after three tries', async () => {
  const s = await queuedRefund();
  const restore = stubRefund('Refund could not be processed');
  try {
    for (let i = 0; i < 4; i++) await requestRefund(s.db, 'TS-W-1');
  } finally { restore(); }
  const admin = await s.db.one(`SELECT COUNT(*)::int c FROM admin_notifications WHERE event='REFUND_FAILED'`);
  assert.ok(admin.c >= 1, 'the admin is alerted');
  const attempts = await s.db.one(`SELECT COUNT(*)::int c FROM refund_ledger WHERE reference='TS-W-1' AND event='FAILED' AND note NOT LIKE 'WAITING%'`);
  assert.equal(attempts.c, 3, 'exactly three real failures are recorded');
});

test('the funds check reads Paystack wording in the error details', () => {
  assert.equal(isWaitingForFunds(Object.assign(new Error('x'), { details: { gateway_message: 'Insufficient balance' } })), true);
  assert.equal(isWaitingForFunds(new Error('Refund could not be processed')), false);
});
