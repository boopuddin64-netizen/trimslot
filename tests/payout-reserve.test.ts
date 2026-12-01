import test from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers';
import { transferableKobo, getReserveKobo, DEFAULT_RESERVE_KOBO } from '../src/reserve';

test('only the amount above the reserve may be transferred out', () => {
  assert.equal(transferableKobo(3000000, 2000000), 1000000);   // 30,000 balance, 20,000 reserve: 10,000 goes out
  assert.equal(transferableKobo(2000000, 2000000), 0);         // at the reserve: nothing goes out
  assert.equal(transferableKobo(1500000, 2000000), 0);         // below the reserve: nothing goes out
  assert.equal(transferableKobo(-100, 2000000), 0);            // never negative
});

test('the reserve defaults to 20,000 naira until an admin changes it', async () => {
  const s = await freshDb();
  assert.equal(DEFAULT_RESERVE_KOBO, 2000000);
  assert.equal(await getReserveKobo(s.db), 2000000);
});
