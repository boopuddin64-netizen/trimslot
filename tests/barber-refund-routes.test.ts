import test from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'net';
import { freshDb, setNow, WED } from './helpers';
import { createApp } from '../src/app';
import { createBooking } from '../src/bookingService';

const NOW = `${WED}T08:00:00+01:00`;

/** The barber (Mike, the demo login) with one refund of N5,000 waiting for money in their account. */
async function boot() {
  setNow(NOW);
  const s = await freshDb();
  await s.db.query(`UPDATE barbers SET paystack_subaccount = 'ACCT_test_barber' WHERE id = $1`, [s.barberId]);
  const ss = s as any;
  const b = await createBooking(s.db, ss.customerIds[0], { barber_id: s.barberId, service_id: ss.serviceIds[0], date: WED, time: '10:00', payment_option: 'ONLINE' });
  await s.db.query(`INSERT INTO payments (booking_id, reference, provider, amount_kobo, fee_kobo, status, created_at, barber_id, refund_status, price_kobo, booking_fee_kobo)
    VALUES ($1,'TS-R-1','PAYSTACK',500000,0,'SUCCESS',now(),$2,'NEEDS_REFUND',500000,0)`, [b.id, s.barberId]);
  const server = createApp(s.db).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'mike@trimslot.demo', password: 'Barber123!' }) })).headers.get('set-cookie')!.split(';')[0];
  return { ...s, server, base, cookie };
}

function stubInitialize() {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    if (!String(url).includes('api.paystack.co')) return real(url, init);   // the test's own calls to the local server go through
    return new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.test/topup', reference: 'x' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as any;
  return () => { globalThis.fetch = real; };
}

test('the barber sees the refunds waiting for their money', async () => {
  const s = await boot();
  const r = await fetch(`${s.base}/api/barber/refund-queue`, { headers: { Cookie: s.cookie } });
  const body: any = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.queued_kobo, 500000);
  assert.equal(body.refunds.length, 1);
  assert.equal(body.refunds[0].reference, 'TS-R-1');
  s.server.close();
});

test('the barber gets a Paystack link to pay the refunds waiting', async () => {
  const s = await boot();
  const restore = stubInitialize();
  try {
    const r = await fetch(`${s.base}/api/barber/top-up`, { method: 'POST', headers: { Cookie: s.cookie, 'Content-Type': 'application/json' }, body: '{}' });
    const body: any = await r.json();
    assert.equal(r.status, 200);
    assert.ok(body.authorization_url.startsWith('https://'));
    assert.ok(body.amount_kobo > 500000, 'the link includes Paystack\'s fee');
    assert.equal(body.queued_kobo, 500000);
  } finally { restore(); s.server.close(); }
});

test('no top-up link when nothing is waiting', async () => {
  const s = await boot();
  await s.db.query(`UPDATE payments SET refund_status='REFUNDED' WHERE reference='TS-R-1'`);
  const restore = stubInitialize();
  try {
    const r = await fetch(`${s.base}/api/barber/top-up`, { method: 'POST', headers: { Cookie: s.cookie, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 409);
  } finally { restore(); s.server.close(); }
});

test('the refund routes need a barber login', async () => {
  const s = await boot();
  assert.equal((await fetch(`${s.base}/api/barber/refund-queue`)).status, 401);
  assert.equal((await fetch(`${s.base}/api/barber/top-up`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  s.server.close();
});
