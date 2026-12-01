import test from 'node:test';
import assert from 'node:assert/strict';
import { nextAdvanceLimitKobo, advanceStepThresholdKobo } from '../src/advance';

const N = (naira: number) => naira * 100;

test('no advance unless the barber has 2 plans that still exist', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: 0, plansAvailable: 1, weeklyIncomeKobo: N(100000) }), 0);
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(15000), plansAvailable: 1, weeklyIncomeKobo: N(100000) }), 0);
});

test('2 plans gives the first 5,000 limit', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: 0, plansAvailable: 2, weeklyIncomeKobo: 0 }), N(5000));
});

test('thresholds: 15,000 / 20,000 / 25,000 a week', () => {
  assert.equal(advanceStepThresholdKobo(N(5000)), N(15000));
  assert.equal(advanceStepThresholdKobo(N(10000)), N(20000));
  assert.equal(advanceStepThresholdKobo(N(15000)), N(25000));
});

test('5,000 steps up to 10,000 at 15,000 a week; 14,999 resets to 5,000', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(5000), plansAvailable: 2, weeklyIncomeKobo: N(14999) }), N(5000));
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(5000), plansAvailable: 2, weeklyIncomeKobo: N(15000) }), N(10000));
});

test('10,000 to 15,000 needs 20,000 a week; falling below that resets to 5,000, not 10,000', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(10000), plansAvailable: 2, weeklyIncomeKobo: N(19999) }), N(5000));
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(10000), plansAvailable: 2, weeklyIncomeKobo: N(20000) }), N(15000));
});

test('15,000 to 20,000 needs 25,000 a week', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(15000), plansAvailable: 2, weeklyIncomeKobo: N(24999) }), N(5000));
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(15000), plansAvailable: 2, weeklyIncomeKobo: N(25000) }), N(20000));
});

test('the ceiling is 20,000: no step above it', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(20000), plansAvailable: 5, weeklyIncomeKobo: N(10000000) }), N(20000));
});

test('one step per weekly check, even for a very high earner', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(5000), plansAvailable: 2, weeklyIncomeKobo: N(900000) }), N(10000));
});

test('if the 2 plans stop existing, the advance is 0 again', () => {
  assert.equal(nextAdvanceLimitKobo({ currentLimitKobo: N(10000), plansAvailable: 0, weeklyIncomeKobo: N(900000) }), 0);
});
