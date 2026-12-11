import { Db } from './db';
import { expireHolds, settleMissedBookings } from './bookingService';
import { requestRefund, processReference, reconcileRecentPayments, settleStuckRefunds } from './paystack';
import { config } from './config';
import { sendLedgerReminders } from './ledger';
import { runSmartTick } from './smart';
import { flushPush } from './push';
import { autoApproveDueRefunds } from './refundFlow';
import { flushAdminPush, adminEvent } from './adminNotify';
import { runRetentionIfDue } from './retention';
import { getSettings } from './plans';
import { escalateUnansweredHelp } from './help';

/** Periodic housekeeping, safe to run at any frequency and from several callers at once (all statements are idempotent). */
export async function runSweep(db: Db): Promise<{ payments_reconciled: { checked: number; confirmed: number; refunds: number }; smart: { reminders: number; waitlist: number }; push: { claimed: number; sent: number; removed: number }; ledger_reminders: number; holds_released: number; help_escalated: number; rate_limit_rows_purged: number; expired_events_purged: number; refunds_retried: number; refunds_stuck: { checked: number; confirmed: number; waiting_without_id: number }; refunds_auto_approved: number; admin_push: { claimed: number; sent: number; removed: number; held: boolean }; retention: unknown }> {
  const holds_released = await expireHolds(db, {}, { budgetMs: 25000 });
  // Bookings whose day has ended without a check-in are marked missed and sorted out (plan session back, credit back, or one credit for a paid online booking).
  await settleMissedBookings(db).catch((e) => console.error('settleMissedBookings', e));
  // A payment whose webhook never reached us (and whose browser was closed) is found here, within 24 hours: confirmed if the time is still free, otherwise refunded.
  const reconciled = await reconcileRecentPayments(db).catch(() => ({ checked: 0, confirmed: 0, refunds: 0 }));
  // Prepaid refunds nobody decided within the admin's hold time are approved here and sent to Paystack.
  const auto = await autoApproveDueRefunds(db).catch(() => ({ approved: 0, failed: 0 }));
  // Retention (rate-limit rows, old webhook payloads, stale push devices, soft-deleted records ...) with the periods the admin set; at most hourly.
  const retention = await runRetentionIfDue(db).catch(() => null);
  const rl = { rowCount: retention?.rate_limits ?? 0 }; const ev = { rowCount: (retention?.bad_payment_events ?? 0) + (retention?.old_payment_events ?? 0) };
  // Payments flagged NEEDS_REFUND whose gateway refund call failed earlier get another try; abandoned never-paid plan checkouts are dropped after 2 days.
  // Waiting refunds are retried on events (an incoming payment, a top-up), and here once an hour as a backstop, not every minute.
  // The 1-minute timer hits this every minute, so only the first hit in each hour does the work.
  let refunds_retried = 0;
  if (new Date().getUTCMinutes() < 2) {
    const { retryQueuedRefunds } = await import('./debtPayments');
    const barbers = await db.many<{ barber_id: number }>(`SELECT DISTINCT barber_id FROM payments WHERE refund_status='NEEDS_REFUND' AND barber_id IS NOT NULL`);
    for (const b of barbers) refunds_retried += await retryQueuedRefunds(db, b.barber_id);
    const orphans = await db.many<{ reference: string }>(`SELECT reference FROM payments WHERE refund_status='NEEDS_REFUND' AND barber_id IS NULL AND COALESCE(refund_reason,'') <> 'Amount mismatch' LIMIT 20`);
    for (const d of orphans) if ((await requestRefund(db, d.reference)) === 'requested') refunds_retried++;
    // A refund that has waited 48 hours for the barber's money: the admin contacts the customer. Once per payment.
    const overdue = await db.many<{ reference: string }>(`SELECT p.reference FROM payments p WHERE p.refund_status='NEEDS_REFUND' AND EXISTS (SELECT 1 FROM refund_ledger l WHERE l.payment_id=p.id AND l.event='FAILED' AND l.note LIKE 'WAITING%' AND l.created_at < now() - interval '48 hours')`);
    for (const o of overdue) await adminEvent(db, 'REFUND_QUEUED', 'A refund has waited 48 hours', `The refund for payment ${o.reference} is still waiting for money in the barber's account. Please contact the customer.`, { link: '/admin.html#/payments?filter=needs_refund', refKey: 'queued:' + o.reference, dedupeHours: 48 }).catch(() => null);
  }
  // Refunds sent but not confirmed after two hours (missed webhook): asked of Paystack directly.
  const refunds_stuck = await settleStuckRefunds(db).catch(() => ({ checked: 0, confirmed: 0, waiting_without_id: 0 }));
  // Abandoned never-paid plan checkouts are dropped after 2 days - but NEVER one the gateway may have charged:
  // (1) ask the gateway first (a late/mismatched charge is then confirmed or flagged for refund instead of silently vanishing),
  // (2) keep any purchase that has a signed charge event on record, so the money trail is not lost.
  const ckDays = Math.max(1, Math.floor((await getSettings(db)).retention_checkout_days));
  const staleBase = `FROM plan_purchases pp WHERE pp.status='PENDING' AND pp.created_at < now() - make_interval(days => ${ckDays}) AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.plan_purchase_id=pp.id AND (p.status='SUCCESS' OR p.refund_status IS NOT NULL))`;   // a payment flagged for a refund (e.g. an amount mismatch) is money staff still must settle: never delete it
  const unsure = new Set<string>();   // checkouts Paystack could not settle (pending, unreachable): never dropped in this round
  if (!config.mockMode) {
    const refs = await db.many<{ reference: string }>(`SELECT p.reference FROM payments p JOIN plan_purchases pp ON pp.id=p.plan_purchase_id WHERE p.status='INITIATED' AND pp.status='PENDING' AND pp.created_at < now() - make_interval(days => $1) AND pp.created_at > now() - interval '30 days' LIMIT 10`, [ckDays]).catch(() => []);
    for (const r of refs) { const o = await processReference(db, r.reference).catch(() => ({ result: 'unverified' as const, plan_purchase_id: undefined as number | undefined })); if (o.result === 'unverified' || (o as any).plan_purchase_id === undefined) unsure.add(r.reference); }
  }
  const unsureIds = unsure.size ? (await db.many<{ id: number }>(`SELECT DISTINCT plan_purchase_id AS id FROM payments WHERE reference = ANY($1::text[]) AND plan_purchase_id IS NOT NULL`, [[...unsure]]).catch(() => [])).map((x) => Number(x.id)) : [];
  const stale = `SELECT pp.id ${staleBase} AND NOT EXISTS (SELECT 1 FROM payments p JOIN payment_events e ON e.reference=p.reference WHERE p.plan_purchase_id=pp.id AND e.signature_valid IS TRUE)${unsureIds.length ? ` AND pp.id NOT IN (${unsureIds.join(',')})` : ''}`;
  await db.query(`DELETE FROM payments WHERE plan_purchase_id IN (${stale})`).catch(() => {});
  await db.query(`DELETE FROM plan_purchases WHERE id IN (${stale})`).catch(() => {});
  const ledger_reminders = await db.tx((t) => sendLedgerReminders(t)).catch(() => 0);
  const help_escalated = await escalateUnansweredHelp(db).catch(() => 0);
  const smart = await runSmartTick(db, true).catch(() => ({ reminders: 0, waitlist: 0 }));
  const push = await flushPush(db, 200).catch(() => ({ claimed: 0, sent: 0, removed: 0 }));
  const admin_push = await flushAdminPush(db, 50).catch(() => ({ claimed: 0, sent: 0, removed: 0, held: false }));
  return { payments_reconciled: reconciled, smart, push, ledger_reminders, refunds_retried, refunds_stuck, refunds_auto_approved: auto.approved, admin_push, retention, holds_released, help_escalated, rate_limit_rows_purged: rl.rowCount, expired_events_purged: ev.rowCount };
}
