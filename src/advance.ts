/** Barber advance limit, checked weekly.
 *  0 unless the barber has 2 plans that still exist (on sale or already bought). Then 5,000.
 *  Each step up needs one more 5,000 of weekly income than the last: 5,000 -> 10,000 at 15,000 a week; 10,000 -> 15,000 at 20,000; 15,000 -> 20,000 at 25,000. Ceiling 20,000.
 *  If weekly income falls below the threshold for the current limit, the limit resets to 5,000 (not to 0), as long as the 2 plans still exist. */
export const ADVANCE_STEP_KOBO = 500000;          // 5,000 naira
export const ADVANCE_CEILING_KOBO = 2000000;      // 20,000 naira
export const ADVANCE_PLANS_NEEDED = 2;

/** Weekly income (kobo) needed to step up from `limitKobo` to the next step. */
export function advanceStepThresholdKobo(limitKobo: number): number {
  return (limitKobo / ADVANCE_STEP_KOBO + 2) * ADVANCE_STEP_KOBO;
}

/** The limit after this week's check. `plansAvailable` = the barber's plans that are on sale or already bought. */
export function nextAdvanceLimitKobo(o: { currentLimitKobo: number; plansAvailable: number; weeklyIncomeKobo: number }): number {
  if (o.plansAvailable < ADVANCE_PLANS_NEEDED) return 0;
  const cur = Math.max(0, o.currentLimitKobo);
  if (cur === 0) return ADVANCE_STEP_KOBO;
  if (o.weeklyIncomeKobo < advanceStepThresholdKobo(cur)) return ADVANCE_STEP_KOBO;   // income fell: back to 5,000
  return Math.min(ADVANCE_CEILING_KOBO, cur + ADVANCE_STEP_KOBO);                    // income met the step: up one step
}
