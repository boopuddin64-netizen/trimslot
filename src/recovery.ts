/** Barber debt to TrimSlot: refunds TrimSlot covered when the barber's account was short, and advances paid out.
 *  Rules:
 *  - A refund comes from the barber's account first. Only the shortfall is covered by TrimSlot, and the barber owes that exact amount.
 *  - Repayment: a barber top-up clears the debt first. Whatever is still owed is taken from later payouts, never more than 50% of a payout.
 */
export const RECOVERY_PAYOUT_CAP_PERCENT = 50;

/** Splits a refund between the barber's account and TrimSlot. */
export function refundShortfallKobo(refundKobo: number, barberBalanceKobo: number): { fromBarberKobo: number; fromTrimSlotKobo: number } {
  const refund = Math.max(0, refundKobo);
  const fromBarber = Math.min(refund, Math.max(0, barberBalanceKobo));
  return { fromBarberKobo: fromBarber, fromTrimSlotKobo: refund - fromBarber };
}

/** How a debt is cleared: the top-up first, then the payout (capped at 50% of it). */
export function allocateRepaymentKobo(o: { debtKobo: number; topUpKobo: number; payoutKobo: number }): {
  fromTopUpKobo: number; fromPayoutKobo: number; remainingDebtKobo: number; payoutAfterKobo: number;
} {
  const debt = Math.max(0, o.debtKobo);
  const fromTopUp = Math.min(debt, Math.max(0, o.topUpKobo));
  const afterTopUp = debt - fromTopUp;
  const cap = Math.floor((Math.max(0, o.payoutKobo) * RECOVERY_PAYOUT_CAP_PERCENT) / 100);
  const fromPayout = Math.min(afterTopUp, cap);
  return {
    fromTopUpKobo: fromTopUp,
    fromPayoutKobo: fromPayout,
    remainingDebtKobo: afterTopUp - fromPayout,
    payoutAfterKobo: Math.max(0, o.payoutKobo) - fromPayout,
  };
}

/** A top-up: clears the debt first, and any surplus is kept as credit on the barber's account. */
export function applyTopUpKobo(o: { debtKobo: number; creditKobo: number; topUpKobo: number }): { debtKobo: number; creditKobo: number } {
  const debt = Math.max(0, o.debtKobo);
  const credit = Math.max(0, o.creditKobo);
  const top = Math.max(0, o.topUpKobo);
  const toDebt = Math.min(debt, top);
  return { debtKobo: debt - toDebt, creditKobo: credit + (top - toDebt) };
}

/** New debt (refund shortfall or advance) is cleared from any credit the barber already has before it counts as owed. */
export function addDebtUsingCreditKobo(o: { debtKobo: number; creditKobo: number; newDebtKobo: number }): { debtKobo: number; creditKobo: number } {
  const debt = Math.max(0, o.debtKobo);
  const credit = Math.max(0, o.creditKobo);
  const added = Math.max(0, o.newDebtKobo);
  const fromCredit = Math.min(credit, added);
  return { debtKobo: debt + (added - fromCredit), creditKobo: credit - fromCredit };
}
