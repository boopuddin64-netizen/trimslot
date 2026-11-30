import test from 'node:test';
import assert from 'node:assert/strict';
import { netRefundKobo } from '../src/paystack';

test('the customer gets the amount minus the Paystack fee on the payment', () => {
  // TS-BOOKING-123: paid 301.62 naira, Paystack fee 4.53 naira, customer receives 297.09
  assert.equal(netRefundKobo(30162, 453), 29709);
});

test('a partial balance refund is also reduced by the fee on the whole payment', () => {
  assert.equal(netRefundKobo(400000, 2500), 397500);
});

test('no fee recorded means nothing is taken off (and never a negative or NaN amount)', () => {
  assert.equal(netRefundKobo(10000, null), 10000);
  assert.equal(netRefundKobo(10000, undefined), 10000);
  assert.equal(netRefundKobo(10000, NaN), 10000);
});

test('a fee larger than the refund leaves nothing to send, which the caller refuses', () => {
  assert.ok(netRefundKobo(100, 453) <= 0);
});
