import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, setNow, WED } from './helpers';
import type { Db } from '../src/db';
import { createBooking } from '../src/bookingService';
import { applyRefundEvent, handleWebhook, computeSignature } from '../src/paystack';
import { MOCK_SECRET } from '../src/config';

// Paystack's refund lookup, stubbed: the refund we sent, with the status and amount Paystack reports.
function stubRefund(status: string, amount: number) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: true, data: { id: 555, status, amount } }), { status: 200, headers: { 'content-type': 'application/json' } })) as any;
  return () => { globalThis.fetch = real; };
}

async function requested(status = 'REFUND_REQUESTED') {
  const s = await freshDb();
  setNow(`${WED}T08:00:00+01:00`);
  const b = await createBooking(s.db, s.customerIds[0], { barber_id: s.barberId, service_id: s.serviceIds[1], date: WED, time: '10:00', payment_option: 'ONLINE' });
  await s.db.query(`INSERT INTO payments (booking_id, reference, provider, amount_kobo, status, mock_paid, refund_status, paystack_refund_id, refund_sent_kobo)
    VALUES ($2,'TS-REF-1','PAYSTACK',30162,'SUCCESS',FALSE,$1,555,29709)`, [status, b.id]);
  return s;
}
const row = (db: Db) => db.one<any>(`SELECT refund_status, paystack_refund_id, refund_error, refund_confirmed_at FROM payments WHERE reference='TS-REF-1'`);

test('refund.processed with Paystack agreeing on status and amount: the payment becomes REFUNDED', async () => {
  const s = await requested();
  const restore = stubRefund('processed', 29709);
  try {
    assert.equal(await applyRefundEvent(s.db, 'refund.processed', { id: 555 }), 'refund_confirmed');
    const r = await row(s.db);
    assert.equal(r.refund_status, 'REFUNDED');
    assert.ok(r.refund_confirmed_at);
  } finally { restore(); }
});

test('refund.processed whose amount differs from what we sent is NOT confirmed (asks again later)', async () => {
  const s = await requested();
  const restore = stubRefund('processed', 30162);
  try {
    assert.equal(await applyRefundEvent(s.db, 'refund.processed', { id: 555 }), 'refund_unverified');
    assert.equal((await row(s.db)).refund_status, 'REFUND_REQUESTED');
  } finally { restore(); }
});

test('refund.processed that Paystack does not confirm as processed leaves the payment waiting', async () => {
  const s = await requested();
  const restore = stubRefund('pending', 29709);
  try {
    assert.equal(await applyRefundEvent(s.db, 'refund.processed', { id: 555 }), 'refund_unverified');
    assert.equal((await row(s.db)).refund_status, 'REFUND_REQUESTED');
  } finally { restore(); }
});

test('refund.failed sends the payment back to NEEDS_REFUND so the sweeper sends it again', async () => {
  const s = await requested();
  const restore = stubRefund('failed', 29709);
  try {
    assert.equal(await applyRefundEvent(s.db, 'refund.failed', { id: 555 }), 'refund_failed');
    const r = await row(s.db);
    assert.equal(r.refund_status, 'NEEDS_REFUND');
    assert.equal(r.paystack_refund_id, null);
  } finally { restore(); }
});

test('a refund id we do not know changes nothing', async () => {
  const s = await requested();
  assert.equal(await applyRefundEvent(s.db, 'refund.processed', { id: 999 }), 'refund_unknown');
  assert.equal((await row(s.db)).refund_status, 'REFUND_REQUESTED');
});

test('pending and processing refund events are only logged, and an event with no id is ignored', async () => {
  const s = await requested();
  assert.equal(await applyRefundEvent(s.db, 'refund.pending', { id: 555 }), 'refund_noted');
  assert.equal(await applyRefundEvent(s.db, 'refund.processed', {}), 'refund_no_id');
  assert.equal((await row(s.db)).refund_status, 'REFUND_REQUESTED');
});

test('a signed refund webhook goes through the handler and is logged', async () => {
  const s = await requested();
  const restore = stubRefund('processed', 29709);
  try {
    const raw = Buffer.from(JSON.stringify({ event: 'refund.processed', data: { id: 555 } }));
    const res = await handleWebhook(s.db, raw, computeSignature(raw, MOCK_SECRET));
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'refund_confirmed');
    assert.equal((await row(s.db)).refund_status, 'REFUNDED');
  } finally { restore(); }
});
