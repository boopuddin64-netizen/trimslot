import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers';
import { debtOwedKobo, startDebtPayment, confirmDebtPayment } from '../src/debtPayments';
import { handleWebhook, computeSignature } from '../src/paystack';
import { MOCK_SECRET } from '../src/config';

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

async function owing(kobo: number) {
  const s = await freshDb();
  await s.db.query(`INSERT INTO barber_debt_ledger (barber_id, kind, amount_kobo, note) VALUES ($1,'REFUND_SHORTFALL',$2,'test')`, [s.barberId, kobo]);
  return s;
}

test('what the barber owes: shortfalls and advances, less repayments', async () => {
  const s = await owing(30000);
  await s.db.query(`INSERT INTO barber_debt_ledger (barber_id, kind, amount_kobo) VALUES ($1,'ADVANCE',5000)`, [s.barberId]);
  assert.equal(await debtOwedKobo(s.db, s.barberId), 35000);
  await s.db.query(`INSERT INTO barber_debt_ledger (barber_id, kind, amount_kobo) VALUES ($1,'REPAID_TOPUP',10000)`, [s.barberId]);
  assert.equal(await debtOwedKobo(s.db, s.barberId), 25000);
});

test('a link is fixed to exactly what is owed', async () => {
  const s = await owing(30000);
  const restore = stub(null);
  try {
    const link = await startDebtPayment(s.db, s.barberId);
    assert.equal(link.amount_kobo, 30000);
    assert.match(link.reference, /^TS-DEBT-/);
    assert.equal((await s.db.one<any>(`SELECT amount_kobo, verified_at FROM barber_topups WHERE reference=$1`, [link.reference])).amount_kobo, 30000);
  } finally { restore(); }
});

test('no link when nothing is owed', async () => {
  const s = await freshDb();
  await assert.rejects(startDebtPayment(s.db, s.barberId), /do not owe/);
});

test('a verified payment of the exact amount clears the debt, once', async () => {
  const s = await owing(30000);
  const restore = stub(null);
  let reference = '';
  try { reference = (await startDebtPayment(s.db, s.barberId)).reference; } finally { restore(); }
  const restore2 = stub({ status: 'success', amount: 30000 });
  try {
    assert.equal(await confirmDebtPayment(s.db, reference), 'confirmed');
    assert.equal(await debtOwedKobo(s.db, s.barberId), 0);
    assert.equal(await confirmDebtPayment(s.db, reference), 'already_confirmed');
    assert.equal(await debtOwedKobo(s.db, s.barberId), 0);
  } finally { restore2(); }
});

test('a payment whose amount differs from the link is not credited', async () => {
  const s = await owing(30000);
  const restore = stub(null);
  let reference = '';
  try { reference = (await startDebtPayment(s.db, s.barberId)).reference; } finally { restore(); }
  const restore2 = stub({ status: 'success', amount: 20000 });
  try {
    assert.equal(await confirmDebtPayment(s.db, reference), 'amount_mismatch');
    assert.equal(await debtOwedKobo(s.db, s.barberId), 30000);
  } finally { restore2(); }
});

test('a signed debt-payment webhook is routed to the debt, not the booking flow', async () => {
  const s = await owing(30000);
  const restore = stub(null);
  let reference = '';
  try { reference = (await startDebtPayment(s.db, s.barberId)).reference; } finally { restore(); }
  const restore2 = stub({ status: 'success', amount: 30000 });
  try {
    const raw = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference, metadata: { purpose: 'BARBER_DEBT', barber_id: s.barberId } } }));
    const res = await handleWebhook(s.db, raw, computeSignature(raw, MOCK_SECRET));
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'debt_confirmed');
    assert.equal(await debtOwedKobo(s.db, s.barberId), 0);
  } finally { restore2(); }
});
