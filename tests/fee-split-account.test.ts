import test from 'node:test';
import assert from 'node:assert/strict';
import { onlineBreakdown, FeeSettings } from '../src/fees';

// Same rates as the money audit. The split is sent with bearer_type 'account' (Paystack fee from TrimSlot's main account),
// and the barber's subaccount share is payout_kobo - netted. These tests check that this gives one third each.
const S: FeeSettings = {
  ps_percent: 1.5, ps_flat_kobo: 10000, ps_flat_waived_below_kobo: 250000, ps_cap_kobo: 200000, ps_vat_percent: 0,
  fee_share_customer_pct: 33.33, fee_share_barber_pct: 33.33, fee_share_platform_pct: 33.34,
  charge_percent: 10, charge_flat_kobo: 0, charge_min_kobo: 0,
};

test('the three thirds of the Paystack fee: customer = booking fee, barber = withheld from payout, TrimSlot = the rest', () => {
  for (let price = 100; price <= 5_000_000; price += 997) {
    const b = onlineBreakdown(price, S);
    if (b.ps_fee_kobo === 0) continue;
    // The settings are 33.33% / 33.33% / 33.34%, so allow the rounding those percentages imply, plus 2 kobo.
    const third = b.ps_fee_kobo / 3;
    const tol = Math.ceil(b.ps_fee_kobo * 0.0002) + 2;
    assert.ok(Math.abs(b.booking_fee_kobo - third) <= tol, `customer third at ${price}: ${b.booking_fee_kobo} vs ${third}`);
    assert.ok(Math.abs(b.barber_fee_kobo - third) <= tol, `barber third at ${price}: ${b.barber_fee_kobo} vs ${third}`);
    const platformThird = b.ps_fee_kobo - b.booking_fee_kobo - b.barber_fee_kobo;
    assert.ok(Math.abs(platformThird - third) <= tol, `TrimSlot third at ${price}: ${platformThird} vs ${third}`);
  }
});

test('the main account always covers Paystack\'s fee: TrimSlot\'s part (booking fee + barber third + platform charge) is at least the fee', () => {
  for (let price = 100; price <= 5_000_000; price += 997) {
    const b = onlineBreakdown(price, S);
    const mainGross = b.booking_fee_kobo + b.barber_fee_kobo + b.platform_charge_kobo;
    assert.ok(mainGross >= b.ps_fee_kobo, `main account covers the fee at ${price}: ${mainGross} < ${b.ps_fee_kobo}`);
  }
});

test('the barber carries exactly one third: the barber\'s subaccount share is the payout, with no fee taken from it', () => {
  for (let price = 100; price <= 5_000_000; price += 997) {
    const b = onlineBreakdown(price, S);
    // Share sent to the subaccount is payout_kobo (netted is 0 here). The barber's loss against the price is barber fee + platform charge.
    assert.equal(price - b.payout_kobo, b.barber_fee_kobo + b.platform_charge_kobo, `barber keeps price minus their third and the charge at ${price}`);
    assert.ok(b.payout_kobo >= 0, `payout not negative at ${price}`);
  }
});
