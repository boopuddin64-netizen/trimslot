import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, setNow, WED } from './helpers';
import { createBooking } from '../src/bookingService';
import { refundAmountKobo, requestRefund } from '../src/paystack';

test('refundAmountKobo: the service price, or the agreed balance when one is set; never negative', () => {
  assert.equal(refundAmountKobo(30000, null), 30000);
  assert.equal(refundAmountKobo(30000, undefined), 30000);
  assert.equal(refundAmountKobo(30000, 12000), 12000);
  assert.equal(refundAmountKobo(-5, null), 0);
  assert.equal(refundAmountKobo(NaN, null), 0);
});

test('a refund sends the service price only: no booking fee and no Paystack fee are taken off', async () => {
  const s = await freshDb();
  setNow(`${WED}T08:00:00+01:00`);
  const b = await createBooking(s.db, s.customerIds[0], { barber_id: s.barberId, service_id: s.serviceIds[1], date: WED, time: '10:00', payment_option: 'ONLINE' });
  // Payment 55 shape: service 300.00, booking fee 1.62, paid 301.62, Paystack fee 4.53
  await s.db.query(`INSERT INTO payments (booking_id, reference, provider, amount_kobo, price_kobo, booking_fee_kobo, status, mock_paid, refund_status, ps_fee_actual_kobo)
    VALUES ($1,'TS-SVC-1','PAYSTACK',30162,30000,162,'SUCCESS',FALSE,'NEEDS_REFUND',453)`, [b.id]);
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: true, data: { id: 901 } }), { status: 200, headers: { 'content-type': 'application/json' } })) as any;
  try {
    assert.equal(await requestRefund(s.db, 'TS-SVC-1'), 'requested');
  } finally { globalThis.fetch = real; }
  const sent = await s.db.one<any>(`SELECT amount_kobo, gross_kobo FROM refund_ledger WHERE reference='TS-SVC-1' AND event='SENT'`);
  assert.equal(sent.amount_kobo, 30000);
  assert.equal(sent.gross_kobo, 30000);
});
