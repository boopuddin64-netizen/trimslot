import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, setNow, WED } from './helpers';
import { createBooking } from '../src/bookingService';
import { barberStatement } from '../src/barberStatement';

async function fixture() {
  setNow(`${WED}T08:00:00+01:00`);
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount = 'ACCT_test_barber' WHERE id = $1`, [s.barberId]);
  const ss = s as any;
  const b = await createBooking(s.db, ss.customerIds[0], { barber_id: s.barberId, service_id: ss.serviceIds[0], date: WED, time: '10:00', payment_option: 'ONLINE' });
  // Paid N5,000. Paystack fee share N100, TrimSlot charge N400, N500 commission taken at checkout: N4,000 reaches the account.
  await s.db.query(`UPDATE bookings SET price_kobo=500000, platform_charge_kobo=40000, barber_fee_kobo=10000, payout_kobo=450000 WHERE id=$1`, [b.id]);
  await s.db.query(`INSERT INTO payments (booking_id, reference, provider, amount_kobo, fee_kobo, status, created_at, verified_at, barber_id, refund_status, price_kobo, booking_fee_kobo, barber_fee_kobo, payout_kobo, debt_netted_kobo)
    VALUES ($1,'TS-ST-1','PAYSTACK',500000,0,'SUCCESS',now(),now(),$2,NULL,500000,0,10000,400000,50000)`, [b.id, s.barberId]);
  return s;
}

test('the statement shows the payment as what reached the account, with the fee, charge and commission', async () => {
  const s = await fixture();
  const st = await barberStatement(s.db, s.barberId);
  const pay = st.lines.find((l) => l.kind === 'PAYMENT')!;
  assert.equal(pay.in_kobo, 400000, 'after commission was taken');
  assert.equal(pay.details!.price_kobo, 500000);
  assert.equal(pay.details!.paystack_fee_kobo, 10000);
  assert.equal(pay.details!.commission_taken_kobo, 50000);
  assert.equal(pay.details!.trimslot_charge_kobo, 40000);
  assert.equal(pay.reference, 'TS-ST-1');
  assert.equal(st.balance_kobo, 400000);
});

test('a refund that stands is money out of the account', async () => {
  const s = await fixture();
  await s.db.query(`UPDATE payments SET refund_status='REFUNDED' WHERE reference='TS-ST-1'`);
  await s.db.query(`INSERT INTO refund_ledger (payment_id, reference, event, amount_kobo, note) SELECT id, reference, 'SENT', 400000, NULL FROM payments WHERE reference='TS-ST-1'`);
  const st = await barberStatement(s.db, s.barberId);
  const refund = st.lines.find((l) => l.kind === 'REFUND')!;
  assert.equal(refund.out_kobo, 400000);
  assert.equal(st.balance_kobo, 0, 'money in less money out');
});

test('a refund that was sent but failed later does not show as money out', async () => {
  const s = await fixture();
  await s.db.query(`UPDATE payments SET refund_status='NEEDS_REFUND' WHERE reference='TS-ST-1'`);
  await s.db.query(`INSERT INTO refund_ledger (payment_id, reference, event, amount_kobo, note) SELECT id, reference, 'SENT', 400000, NULL FROM payments WHERE reference='TS-ST-1'`);
  const st = await barberStatement(s.db, s.barberId);
  assert.equal(st.lines.filter((l) => l.kind === 'REFUND').length, 0);
  assert.equal(st.balance_kobo, 400000);
});

test('confirmed top-ups come in; unconfirmed ones do not', async () => {
  const s = await fixture();
  await s.db.query(`INSERT INTO barber_topups (barber_id, reference, amount_kobo, verified_at) VALUES ($1,'TU-1',250000,now()), ($1,'TU-2',90000,NULL)`, [s.barberId]);
  const st = await barberStatement(s.db, s.barberId);
  assert.equal(st.lines.filter((l) => l.kind === 'TOPUP').length, 1);
  assert.equal(st.balance_kobo, 650000);
});

import { AddressInfo } from 'net';
import { createApp } from '../src/app';

test('the barber booking list shows what Paystack paid, after commission is taken', async () => {
  const s = await fixture();
  await s.db.query(`UPDATE bookings SET status='CONFIRMED', payment_status='PAID', paid_at=now() WHERE payment_option='ONLINE'`);
  const server = createApp(s.db).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const cookie = (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'mike@trimslot.demo', password: 'Barber123!' }) })).headers.get('set-cookie')!.split(';')[0];
    const r: any = await (await fetch(`${base}/api/barber/bookings?date=${WED}`, { headers: { Cookie: cookie } })).json();
    const mine = r.bookings.find((b: any) => b.money && b.money.mode === 'ONLINE');
    assert.ok(mine, 'the online booking is listed');
    assert.equal(mine.money.commission_taken_kobo, 50000);
    assert.equal(mine.money.payout_kobo, 400000, 'You receive = what Paystack paid');
  } finally { server.close(); }
});
