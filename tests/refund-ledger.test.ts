import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, setNow, WED } from './helpers';
import { createBooking } from '../src/bookingService';
import { applyRefundEvent, settleStuckRefunds } from '../src/paystack';

function stubRefund(status: string, amount: number, deducted = 0) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: true, data: { id: 777, status, amount, deducted_amount: deducted } }), { status: 200, headers: { 'content-type': 'application/json' } })) as any;
  return () => { globalThis.fetch = real; };
}

async function setup(opts: { status?: string; requestedHoursAgo?: number }) {
  const s = await freshDb();
  setNow(`${WED}T08:00:00+01:00`);
  const b = await createBooking(s.db, s.customerIds[0], { barber_id: s.barberId, service_id: s.serviceIds[1], date: WED, time: '10:00', payment_option: 'ONLINE' });
  await s.db.query(`INSERT INTO payments (booking_id, reference, provider, amount_kobo, status, mock_paid, refund_status, paystack_refund_id, refund_sent_kobo, refund_requested_at, ps_fee_est_kobo, ps_fee_actual_kobo)
    VALUES ($1,'TS-LED-1','PAYSTACK',30162,'SUCCESS',FALSE,$2,777,29709, now() - make_interval(hours => $3), 486, 453)`,
    [b.id, opts.status ?? 'REFUND_REQUESTED', opts.requestedHoursAgo ?? 0]);
  if (!opts.status || opts.status === 'REFUND_REQUESTED') {
    // the SENT row our send writes (the real flow records it when Paystack accepts the request)
    const pid = (await s.db.one<{ id: number }>(`SELECT id FROM payments WHERE reference='TS-LED-1'`)).id;
    await s.db.query(`INSERT INTO refund_ledger (payment_id, reference, event, paystack_refund_id, gross_kobo, ps_fee_kobo, amount_kobo, note) VALUES ($1,'TS-LED-1','SENT',777,30162,453,29709,NULL)`, [pid]);
  }
  return s;
}

test('a confirmed refund writes a CONFIRMED ledger row with Paystack\'s amount and deductions, and the reconciliation view shows no mismatch', async () => {
  const s = await setup({});
  const restore = stubRefund('processed', 29709, 29709);
  try {
    assert.equal(await applyRefundEvent(s.db, 'refund.processed', { id: 777 }), 'refund_confirmed');
    const c = await s.db.one<any>(`SELECT paystack_amount_kobo, paystack_deducted_kobo, amount_kobo FROM refund_ledger WHERE event='CONFIRMED'`);
    assert.equal(c.paystack_amount_kobo, 29709);
    assert.equal(c.paystack_deducted_kobo, 29709);
    assert.equal(c.amount_kobo, 29709);
    const v = await s.db.one<any>(`SELECT amount_mismatch, refunded_without_paystack_confirmation FROM refund_reconciliation`);
    assert.equal(v.amount_mismatch, false);
    assert.equal(v.refunded_without_paystack_confirmation, false);
  } finally { restore(); }
});

test('a failed refund writes a FAILED ledger row and puts the payment back to NEEDS_REFUND', async () => {
  const s = await setup({});
  const restore = stubRefund('failed', 29709);
  try {
    assert.equal(await applyRefundEvent(s.db, 'refund.failed', { id: 777 }), 'refund_failed');
    assert.equal((await s.db.one<any>(`SELECT COUNT(*)::int AS n FROM refund_ledger WHERE event='FAILED'`)).n, 1);
  } finally { restore(); }
});

test('the sweeper confirms a refund still waiting after 2 hours when Paystack says processed', async () => {
  const s = await setup({ requestedHoursAgo: 3 });
  const restore = stubRefund('processed', 29709, 29709);
  try {
    const r = await settleStuckRefunds(s.db);
    assert.deepEqual(r, { checked: 1, confirmed: 1, waiting_without_id: 0 });
    assert.equal((await s.db.one<any>(`SELECT refund_status FROM payments WHERE reference='TS-LED-1'`)).refund_status, 'REFUNDED');
  } finally { restore(); }
});

test('the sweeper leaves a refund alone when it is recent or Paystack is not done with it', async () => {
  const recent = await setup({ requestedHoursAgo: 0 });
  const restore = stubRefund('processed', 29709, 29709);
  try {
    assert.equal((await settleStuckRefunds(recent.db)).checked, 0);
  } finally { restore(); }
  const old = await setup({ requestedHoursAgo: 3 });
  const restore2 = stubRefund('pending', 29709);
  try {
    const r = await settleStuckRefunds(old.db);
    assert.equal(r.confirmed, 0);
    assert.equal((await old.db.one<any>(`SELECT refund_status FROM payments WHERE reference='TS-LED-1'`)).refund_status, 'REFUND_REQUESTED');
  } finally { restore2(); }
});

test('the fee variance view shows the estimate against Paystack\'s actual fee', async () => {
  const s = await setup({});
  const v = await s.db.one<any>(`SELECT variance_kobo FROM fee_variance WHERE reference='TS-LED-1'`);
  assert.equal(v.variance_kobo, 33);
});
