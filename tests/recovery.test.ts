import test from 'node:test';
import assert from 'node:assert/strict';
import { refundShortfallKobo, allocateRepaymentKobo } from '../src/recovery';

test('a refund comes from the barber first; TrimSlot covers only the shortfall', () => {
  assert.deepEqual(refundShortfallKobo(30000, 50000), { fromBarberKobo: 30000, fromTrimSlotKobo: 0 });
  assert.deepEqual(refundShortfallKobo(30000, 12000), { fromBarberKobo: 12000, fromTrimSlotKobo: 18000 });
  assert.deepEqual(refundShortfallKobo(30000, -500), { fromBarberKobo: 0, fromTrimSlotKobo: 30000 });
});

test('a top-up clears the debt first, and no payout is touched', () => {
  assert.deepEqual(allocateRepaymentKobo({ debtKobo: 18000, topUpKobo: 20000, payoutKobo: 100000 }),
    { fromTopUpKobo: 18000, fromPayoutKobo: 0, remainingDebtKobo: 0, payoutAfterKobo: 100000 });
});

test('a partial top-up leaves the rest to come from the payout, capped at 50%', () => {
  assert.deepEqual(allocateRepaymentKobo({ debtKobo: 18000, topUpKobo: 5000, payoutKobo: 100000 }),
    { fromTopUpKobo: 5000, fromPayoutKobo: 13000, remainingDebtKobo: 0, payoutAfterKobo: 87000 });
});

test('the payout deduction never goes above 50% of the payout; the rest stays owed', () => {
  assert.deepEqual(allocateRepaymentKobo({ debtKobo: 80000, topUpKobo: 0, payoutKobo: 100000 }),
    { fromTopUpKobo: 0, fromPayoutKobo: 50000, remainingDebtKobo: 30000, payoutAfterKobo: 50000 });
});

test('no debt means nothing is taken', () => {
  assert.deepEqual(allocateRepaymentKobo({ debtKobo: 0, topUpKobo: 0, payoutKobo: 100000 }),
    { fromTopUpKobo: 0, fromPayoutKobo: 0, remainingDebtKobo: 0, payoutAfterKobo: 100000 });
});

import { applyTopUpKobo, addDebtUsingCreditKobo } from '../src/recovery';

test('a top-up larger than the debt clears it and keeps the surplus as credit', () => {
  assert.deepEqual(applyTopUpKobo({ debtKobo: 18000, creditKobo: 0, topUpKobo: 25000 }), { debtKobo: 0, creditKobo: 7000 });
});

test('a top-up smaller than the debt leaves the rest owed, with no credit', () => {
  assert.deepEqual(applyTopUpKobo({ debtKobo: 18000, creditKobo: 0, topUpKobo: 5000 }), { debtKobo: 13000, creditKobo: 0 });
});

test('new debt is cleared from existing credit first', () => {
  assert.deepEqual(addDebtUsingCreditKobo({ debtKobo: 0, creditKobo: 7000, newDebtKobo: 5000 }), { debtKobo: 0, creditKobo: 2000 });
  assert.deepEqual(addDebtUsingCreditKobo({ debtKobo: 0, creditKobo: 2000, newDebtKobo: 5000 }), { debtKobo: 3000, creditKobo: 0 });
});
