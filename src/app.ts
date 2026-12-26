import { queuedRefundsKobo, startTopUp } from './debtPayments';
import { barberStatement } from './barberStatement';
import { barberBankSettlements } from './barberSettlements';
import { z } from 'zod';
import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import helmet from 'helmet';
import { basename } from 'path';
import { flush, setupExpressErrorHandler } from '@sentry/node';
import { Db, isUniqueViolation } from './db';
import { config, TIMEZONE } from './config';
import { AppError, badRequest, conflict, notFound } from './errors';
import { authenticate, requireAuth, requireRole, setAuthCookie, signToken } from './auth';
import * as V from './validation';
import { parse } from './validation';
import { getAvailableSlots } from './slots';
import { audit, fmtTime12, phoneLinks } from './helpers';
import {
  BarberAction, barberAction, canCustomerCancel, cancelCutoff, createBooking, customerCancel, customerCheckIn,
  expireHolds, getBooking, orderedQueue, queueInfo, BookingRow, isIncomplete, barberVisible, settleMissedBookings,
} from './bookingService';
import { handleWebhook, initializePayment, initializePlanPurchase, mockMarkPaid, processReference, recordPaymentEvent, bookingIdFromReference, planIdFromReference } from './paystack';
import { barberPlanOverview, customerWallet, entitlementsFor, getSettings, limitsOf, planSchema, publicPlans, savePlan, settingsView, updateSettings } from './plans';
import { acceptPlanBalanceRefund, declinePlanBalanceRefund, refundStatesFor, requestPlanBalanceRefund, withdrawPlanBalanceRefund } from './planRefunds';
import { customerReceiptRows, receiptNumber, receiptProviderLabel, receiptStatus, registerReceiptVerificationRoutes } from './receipts';

/** The wallet/plan list fields for one plan: what is left to refund, what blocks it, and the live request (if any). */
const refundView = (s: { balance_kobo: number; upcoming: number; refund_request: any | null } | undefined) => ({
  balance_kobo: s?.balance_kobo ?? 0, refund_upcoming: s?.upcoming ?? 0, refund_request: s?.refund_request ?? null,
});
import { clock, hhmmToMin, isValidDate, isoNow, lagosDate, minToHhmm } from './time';
import { TRANSITIONS } from './stateMachine';
import { makeLimits, corsAndOriginGuard, assertLoginNotLocked, recordFailedLogin, LOGIN_LOCK_MESSAGE, cronAuth, adminAuth } from './security';
import { registerAdmin } from './admin';
import { registerAdminPower } from './admin2';
import { registerReserveRoutes } from './reserve';
import { registerAdmin3 } from './admin3';
import { registerAdminDelete } from './adminDelete';
import { ledgerBlocked, outstandingKobo } from './ledger';
import { logger, requestLogger } from './logger';
import { posthogLogs } from './posthogLogs';
import { registerSmart, backgroundAfterResponse } from './smartRoutes';
import { barberAccessGuard, newShareCode, photoAllowed, registerShareLinks, myBarbersWithLinks, shareLinkFor } from './shareLinks';
import { vapidPublicKey, pushAvailable, flushPush } from './push';
import { etaFrom, barberDelay, getCustomerInsights, ratingSummary, reliabilityFor, loyaltyProgress } from './smart';
import { getSettingsCached } from './plans';
import { runSweep } from './sweep';
import { registerRefundAdmin } from './refundFlow';
import { registerAdminAlerts, adminEvent, flushAdminPush } from './adminNotify';
import { registerAccountData, recordConsent, consentRequired, consentHistory, docsFor } from './accountData';
import { registerAvatars, avatarUploadHandler, MAX_AVATAR_BYTES } from './avatars';
import { loadPublicSettings } from './publicSettings';
import { runRetention } from './retention';
import { requirePin } from './adminPin';
import { listBankInfo, resolveAccount, savePayout, payoutStatus, acctSchema } from './payouts';
import { bookingsAffectedBy, conflictDetails, loadAvailState, notifyAffected, publicNotices, scheduleDiff, AvailState, Sched, fmtDay } from './availability';
import { feeSettingsOf, onlineBreakdown } from './fees';
import { fixedDevCode, barberEmailReadySql, assertEmailVerified, resetEmailVerification, sendEmailOtp, verifyEmailOtp } from './emailOtp';
import { canReschedule, moveSlots, rescheduleBooking } from './reschedule';
import { helpEligible, helpView, requestHelp } from './help';
import { completePasswordReset, requestPasswordReset } from './passwordReset';

const wrap = (fn: (req: Request, res: Response) => any) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);

/** What a barber sees about their review: verified flag, status, and the admin's reason / message. */
const barberReview = async (db: Db, userId: number) => {
  const r = await db.maybeOne<any>('SELECT verified, review_status, review_reason, resubmit_note FROM barbers WHERE user_id=$1', [userId]);
  return { verified: !!r?.verified, review_status: r?.review_status ?? 'PENDING', review_reason: r && r.review_status !== 'VERIFIED' && r.review_status !== 'PENDING' ? r.review_reason : null };
};
const publicUser = async (db: Db, u: any) => {
  const out: any = { id: u.id, role: u.role, name: u.name, email: u.email ?? null, phone: u.phone ?? null, avatar_url: u.avatar_url ?? null, email_verified: !!u.email_verified_at, consent_required: await consentRequired(db, u) };
  if (u.role === 'barber') Object.assign(out, await barberReview(db, u.id));
  return out;
};

/** Per-request memo so lists of bookings don't repeat the same barber/queue lookups (N+1). */
type Memo = { barbers: Map<number, Promise<any>>; queues: Map<string, Promise<BookingRow[]>>; delays: Map<number, Promise<number>> };
const newMemo = (): Memo => ({ barbers: new Map(), queues: new Map(), delays: new Map() });
/** Payment problems (slot taken / duplicate / late / amount mismatch) for a set of bookings in ONE query: the newest one per booking.
 *  A refunded problem stays visible for a week (so the customer can read it again), then it is history; one still waiting stays until it is settled. */
export async function paymentIssues(db: Db, ids: number[]): Promise<Map<number, { refund_reason: string; refund_status: string }>> {
  const m = new Map<number, { refund_reason: string; refund_status: string }>();
  if (!ids.length) return m;
  const rows = await db.many<any>(`SELECT DISTINCT ON (booking_id) booking_id, refund_reason, refund_status FROM payments WHERE booking_id = ANY($1::int[]) AND refund_status IS NOT NULL
      AND (refund_reason LIKE 'Slot was taken%' OR refund_reason LIKE 'Duplicate payment%' OR refund_reason LIKE 'Payment arrived after%' OR refund_reason = 'Amount mismatch')
      AND (refund_status <> 'REFUNDED' OR COALESCE(refund_requested_at, verified_at, created_at) > $2) ORDER BY booking_id, id DESC`, [ids, new Date(clock.now().getTime() - 7 * 86400000).toISOString()]);
  for (const r of rows) m.set(r.booking_id, r);
  return m;
}
/** Commission taken at checkout, per booking, for a whole list in one query (lists pass this to decorate). */
async function commissionTakenMap(db: Db, ids: number[]): Promise<Map<number, number>> {
  const m = new Map<number, number>();
  if (!ids.length) return m;
  const rows = await db.many<{ booking_id: number; n: number }>(`SELECT booking_id, COALESCE(SUM(debt_netted_kobo),0)::int AS n FROM payments WHERE booking_id = ANY($1::int[]) AND status='SUCCESS' GROUP BY booking_id`, [[...new Set(ids)]]);
  for (const r of rows) m.set(r.booking_id, r.n);
  return m;
}
async function decorate(db: Db,  b: BookingRow, opts: { forBarber?: boolean; queue?: BookingRow[]; memo?: Memo; issues?: Map<number, { refund_reason: string; refund_status: string }>; taken?: Map<number, number> } = {}) {
  const memo = opts.memo;
  const barberQ = () => db.maybeOne('SELECT b.id, b.shop_name, b.location, u.name AS barber_name, u.phone AS barber_phone FROM barbers b JOIN users u ON u.id=b.user_id WHERE b.id=$1', [b.barber_id]);
  let barberP: Promise<any>;
  if (memo) { barberP = memo.barbers.get(b.barber_id) ?? barberQ(); memo.barbers.set(b.barber_id, barberP); } else barberP = barberQ();
  const barber = await barberP;
  const cutoffMin = (await getSettingsCached(db)).cancel_cutoff_min;
  const incomplete = isIncomplete(b);
  const out: any = {
    id: b.id, customer_id: b.customer_id, barber_id: b.barber_id, service_id: b.service_id,
    family_member_id: b.family_member_id, entitlement_type: b.entitlement_type,
    service_name: b.service_name, price_kobo: b.price_kobo, duration_min: b.duration_min,
    date: b.date, start_time: minToHhmm(b.start_min), end_time: minToHhmm(b.end_min), start_label: fmtTime12(b.start_min),
    scheduled_time: b.scheduled_at, arrival_time: b.arrival_time, arrival_source: b.arrival_source,
    service_start: b.service_start, service_complete: b.service_complete,
    status: b.status, payment_option: b.payment_option, payment_status: b.payment_status, paid_via: b.paid_via,
    plan_purchase_id: b.plan_purchase_id, credit_id: b.credit_id,
    hold_expires_at: b.hold_expires_at, barber_hold: !!b.barber_hold, skipped: !!b.skipped_at,
    barber_name: barber?.barber_name, shop_name: barber?.shop_name, location: barber?.location,
    cancel_deadline: cancelCutoff(b.scheduled_at, cutoffMin).toISOString(),
    can_cancel: ['PENDING_PAYMENT', 'CONFIRMED', 'ARRIVED'].includes(b.status) && canCustomerCancel(b.scheduled_at, clock.now(), cutoffMin),
    can_reschedule: canReschedule(b, cutoffMin),
    can_check_in: b.status === 'CONFIRMED' && b.date === lagosDate(),
    allowed_next: TRANSITIONS[b.status],
    created_at: b.created_at,
  };
  // The barber's number is shared with the customer ONLY while a paid booking is upcoming (confirmed or arrived) - never in the directory, share-link page or other states.
  if (!opts.forBarber && b.payment_status === 'PAID' && ['CONFIRMED', 'ARRIVED'].includes(b.status)) {
    const links = phoneLinks(barber?.barber_phone);
    if (links) out.barber_contact = { name: barber.barber_name, phone: barber.barber_phone, whatsapp_url: links.whatsapp };
  }
  // Money lines. Customer: price + booking fee = what they pay. Barber: their Paystack share and the platform charge come out of the payout.
  if (b.payment_option === 'ONLINE') {
    if (opts.forBarber) out.money = b.payout_kobo == null ? { mode: 'ONLINE', price_kobo: b.price_kobo }
      : await (async () => {
          // Commission taken at checkout, so "You receive" is what Paystack actually paid. Lists pass the batch in opts.taken.
          const taken = opts.taken ? (opts.taken.get(b.id) ?? 0)
            : ((await db.maybeOne<{ n: number }>(`SELECT COALESCE(SUM(debt_netted_kobo),0)::int AS n FROM payments WHERE booking_id=$1 AND status='SUCCESS'`, [b.id]))?.n ?? 0);
          return { mode: 'ONLINE', price_kobo: b.price_kobo, barber_fee_kobo: b.barber_fee_kobo, platform_charge_kobo: b.platform_charge_kobo, commission_taken_kobo: taken, payout_kobo: (b.payout_kobo ?? 0) - taken };
        })();
    else out.money = { mode: 'ONLINE', price_kobo: b.price_kobo, booking_fee_kobo: b.booking_fee_kobo, total_kobo: b.price_kobo + b.booking_fee_kobo };
  } else if (b.payment_option === 'ON_ARRIVAL') {
    if (opts.forBarber) { const f = Number((await getSettingsCached(db)).commission_factor); out.money = { mode: 'ON_ARRIVAL', price_kobo: b.price_kobo, platform_charge_kobo: b.platform_charge_kobo, commission_owed_kobo: Math.round(b.platform_charge_kobo * f) }; }
    else out.money = { mode: 'ON_ARRIVAL', price_kobo: b.price_kobo, booking_fee_kobo: 0, total_kobo: b.price_kobo };
  }
  // Customer-facing only: an unpaid Pay-now booking that expired/was abandoned is "Incomplete" (no credit/refund implications).
  if (!opts.forBarber) out.incomplete = incomplete && b.status !== 'PENDING_PAYMENT';
  if (!opts.forBarber && ['REFUND_PENDING', 'REFUNDED', 'REFUND_DECLINED'].includes(b.payment_status)) {
    const rf = await db.maybeOne<any>(`SELECT refund_status FROM payments WHERE booking_id=$1 AND status='SUCCESS' ORDER BY id DESC LIMIT 1`, [b.id]);
    out.refund = { status: b.payment_status, gateway: rf?.refund_status ?? null };   // the approval deadline is staff-only: never sent to the customer
  }
  // What went wrong with a payment on this booking (so the page can always say the right thing, also after a reload or a poll).
  // The detail page and the list use the same lookup (list rows get it from one batched query), so a row never says "no payment" while the detail page shows a refund.
  if (!opts.forBarber && b.payment_option === 'ONLINE') {
    const pi = opts.issues ? opts.issues.get(b.id) : (await paymentIssues(db, [b.id])).get(b.id);
    if (pi) {
      const kind = /^Slot was taken/.test(pi.refund_reason) ? 'slot_taken' : /^Duplicate/.test(pi.refund_reason) ? 'duplicate' : /^Amount mismatch/.test(pi.refund_reason) ? 'mismatch' : 'late';
      out.payment_issue = { kind, refund: pi.refund_status === 'REFUNDED' ? 'sent' : pi.refund_status === 'REFUND_REQUESTED' ? 'coming' : kind === 'mismatch' ? 'none' : 'coming' };
      out.incomplete = false;       // there is a payment to talk about: the "no payment" badge and text would contradict the refund banner
      // Money of this booking is still being sorted out (staff check or refund on its way): paying again would charge the customer twice.
      if (b.status === 'PENDING_PAYMENT' && pi.refund_status !== 'REFUNDED') out.pay_blocked = true;
    }
  }
  if (b.date === lagosDate() || b.status === 'IN_SERVICE') {
    let q = opts.queue;
    if (!q && memo) { const k = b.barber_id + '|' + b.date; const p = memo.queues.get(k) ?? orderedQueue(db, b.barber_id, b.date); memo.queues.set(k, p); q = await p; }
    out.queue = await queueInfo(db, b, q);
    const st = await getSettingsCached(db);
    if (st.feature_reminders && ['CONFIRMED', 'ARRIVED', 'IN_SERVICE'].includes(b.status)) {
      const qq = q ?? await orderedQueue(db, b.barber_id, b.date);
      const dm = memo ? (memo.delays.get(b.barber_id) ?? memo.delays.set(b.barber_id, barberDelay(db, b.barber_id, b.date)).get(b.barber_id)!) : barberDelay(db, b.barber_id, b.date);
      out.queue.eta = b.status === 'IN_SERVICE' ? null : etaFrom(qq, b, await dm);
    }
  }
  // "Emergency, please help": the customer's status line, and (for the barber) the open request they must answer.
  { const h = await helpView(db, b.id);
    if (h) out.help = opts.forBarber ? (h.status === 'OPEN' ? { id: h.id, note: h.note, created_at: h.created_at, escalated: h.escalated } : null) : h;
    if (!opts.forBarber) out.can_ask_help = !(h && h.status === 'OPEN') && helpEligible(b, cutoffMin); }
  if (b.note_to_barber) out.note_to_barber = b.note_to_barber;
  if (!opts.forBarber && b.status === 'COMPLETED') {
    const st = await getSettingsCached(db);
    if (st.feature_reviews) { const rv = await db.maybeOne<any>('SELECT rating, comment, reply FROM reviews WHERE booking_id=$1', [b.id]); out.review = rv ?? null; out.can_review = !rv; }
  }
  if (opts.forBarber) {
    const c = await db.one('SELECT id, name, phone, avatar_url FROM users WHERE id=$1', [b.customer_id]);
    // Contact privacy: barbers receive only the customer's phone number, never their email.
    out.customer = { id: c.id, name: c.name, phone: c.phone, avatar_url: c.avatar_url ?? null };
    const pl = phoneLinks(c.phone); if (pl) out.customer.whatsapp_url = pl.whatsapp;
    const st = await getSettingsCached(db);
    if (st.feature_reliability && ['CONFIRMED', 'ARRIVED', 'IN_SERVICE'].includes(b.status)) out.customer.reliability = await reliabilityFor(db, b.customer_id);
    if (st.feature_barber_notes && ['CONFIRMED', 'ARRIVED', 'IN_SERVICE'].includes(b.status)) { const ins = await getCustomerInsights(db, b.barber_id, b.customer_id); out.customer.note = ins.note || null; out.customer.usual = ins.usual || null; }
  }
  return out;
}

/** A receipt is available only for the customer's own booking detail, and only for a successful primary charge. */
async function customerReceipt(db: Db, b: BookingRow, booking: any) {
  if (b.payment_option !== 'ONLINE') return undefined;
  const p = await db.maybeOne<any>(`SELECT id, reference, amount_kobo, refund_status, provider, verified_at, created_at
    FROM payments
    WHERE booking_id=$1 AND status='SUCCESS'
      AND COALESCE(refund_reason,'') NOT LIKE 'Duplicate payment%'
    ORDER BY CASE WHEN amount_kobo=(SELECT price_kobo + COALESCE(booking_fee_kobo,0) FROM bookings WHERE id=$1) THEN 0 ELSE 1 END,
      CASE WHEN refund_status IS NULL THEN 0 ELSE 1 END, id DESC LIMIT 1`, [b.id]);
  if (!p) return undefined;
  const status = receiptStatus(b.payment_status, p.refund_status);
  const paidAt = String(p.verified_at || (b as any).paid_at || p.created_at);
  return {
    type: 'BOOKING', payment_id: Number(p.id), receipt_number: receiptNumber('BOOKING', Number(p.id), paidAt), paid_at: paidAt,
    barber: booking.barber_name || booking.shop_name || 'Barber', shop: booking.shop_name || null,
    service: booking.service_name, appointment_date: booking.date, appointment_time: booking.start_label,
    amount_kobo: Number(p.amount_kobo), status, reference: p.reference, payment_provider: receiptProviderLabel(p.provider),
  };
}

/** What a barber may see of a booking's audit trail: only the steps of the visit itself, and only the short note / reason text. Payment problems, refunds, staff and
 *  system details (amounts, times, settings, ledger) stay with the staff. */
const BARBER_TIMELINE_ACTIONS = new Set(['BOOKED', 'PAYMENT_CONFIRMED', 'CHECKED_IN', 'MARKED_PRESENT', 'STARTED', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'NOT_SERVED', 'PAYMENT_RECORDED', 'SKIPPED', 'WAITING_FOR_CUSTOMER', 'RESCHEDULED', 'CREDIT_ISSUED']);
export function barberTimeline(rows: any[]) {
  return rows.filter((r) => BARBER_TIMELINE_ACTIONS.has(r.action)).map((r) => {
    const d = r.details && typeof r.details === 'object' ? r.details : {};
    const keep: Record<string, string> = {};
    for (const k of ['note', 'reason']) if (typeof d[k] === 'string' && !/\d+\s?h\b|hours?\b|kobo|₦/i.test(d[k])) keep[k] = d[k].slice(0, 200);
    return { id: r.id, action: r.action, actor_role: r.actor_role, actor_name: r.actor_name, created_at: r.created_at, details: keep };
  });
}

export function createApp(db: Db) {
  const app = express();
  if (!config.posthog && !config.isProd) {
    const variable = process.env.POSTHOG_KEY ? 'POSTHOG_HOST' : 'POSTHOG_KEY';
    console.warn(`${variable} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${variable} is configured`);
  }
  const limits = makeLimits(db);
  posthogLogs.info('application_initialized', { runtime: config.isVercel ? 'serverless' : 'long_running' });
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use((req, _res, next) => { req.db = db; next(); });

  app.use(requestLogger);
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://va.vercel-scripts.com', 'https://*.posthog.com', 'https://cdn.jsdelivr.net'],   // same sources as vercel.json; no inline scripts (style stays inline for the SPA's style="" attributes)
        styleSrc: ["'self'", "'unsafe-inline'"], // the SPA uses inline style="" attributes
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],    // barber photo URLs are arbitrary https images
        connectSrc: ["'self'", 'https://vitals.vercel-insights.com', 'https://va.vercel-analytics.com', 'https://*.posthog.com', 'https://*.ingest.de.sentry.io'],
        workerSrc: ["'self'", 'blob:', 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        ...(config.isProd ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    hsts: config.isProd ? { maxAge: 15552000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'same-origin' },
  }));
  app.use('/api', corsAndOriginGuard);

  // Liveness/readiness. ?deep=1 also checks the database (used by humans / uptime monitors; the platform probe stays cheap).
  app.get('/healthz', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.deep === '1') {
      try { await db.query('SELECT 1'); } catch { return void res.status(503).json({ status: 'unavailable', db: 'down' }); }
    }
    res.json({ status: 'ok', ...(req.query.deep === '1' ? { db: 'ok' } : {}), payments: config.paystackMode, runtime: config.isVercel ? 'vercel' : 'node' });
  }));

  // Webhook needs the RAW body for HMAC verification - mounted before the JSON parser, and on Vercel the platform body helper is disabled
  // (NODEJS_HELPERS=0 in vercel.json) so the stream is untouched. `req.rawBody` fallback covers runtimes that pre-read the stream.
  app.post('/api/payments/webhook', limits.webhook, express.raw({ type: () => true, limit: '256kb' }), wrap(async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.isBuffer((req as any).rawBody) ? (req as any).rawBody : Buffer.from('');
    const out = await handleWebhook(db, raw, req.header('x-paystack-signature'));
    res.status(out.status).json(out.body);
    flushPush(db, 50).catch(() => {});
  }));

  // Cron sweeper (Vercel Cron / cron-job.org): Authorization: Bearer <CRON_SECRET>. GET or POST. Idempotent.
  app.all('/api/cron/sweep', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!config.cronSecret) return void res.status(503).json({ error: { code: 'CRON_DISABLED', message: 'CRON_SECRET is not configured' } });
    if (!cronAuth(req)) return void res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid cron credentials' } });
    if (req.method !== 'GET' && req.method !== 'POST') return void res.status(405).json({ error: { code: 'METHOD', message: 'Use GET or POST' } });
    // Heartbeat first (so even a sweep that fails is visible to the admin), result after. Never let the heartbeat itself stop the sweep.
    await db.query('UPDATE platform_settings SET cron_last_run_at=$1 WHERE id=1', [isoNow()]).catch(() => undefined);
    try {
      const out = await runSweep(db);
      await db.query('UPDATE platform_settings SET cron_last_ok_at=$1, cron_last_error=NULL WHERE id=1', [isoNow()]).catch(() => undefined);
      res.json({ ok: true, ...out });
    } catch (e: any) {
      await db.query('UPDATE platform_settings SET cron_last_error=$1 WHERE id=1', [String(e?.message || e).slice(0, 300)]).catch(() => undefined);
      throw e;
    }
  }));

  // Shop photo upload: raw image bytes (client-compressed JPEG, <= 300 KB). Mounted before the 50 KB JSON parser; auth is applied inline.
  app.put('/api/barber/photo', limits.api, cookieParser(), authenticate, requireRole('barber'), express.raw({ type: 'image/*', limit: '320kb' }), wrap(async (req, res) => {
    const buf: Buffer | undefined = Buffer.isBuffer(req.body) ? req.body : Buffer.isBuffer((req as any).rawBody) ? (req as any).rawBody : undefined;
    if (!buf || !buf.length) throw badRequest('Send the photo as a JPEG, PNG or WebP image.');
    if (buf.length > MAX_PHOTO_BYTES) throw new AppError(413, 'PHOTO_TOO_LARGE', `That photo is too big. Keep it under ${Math.round(MAX_PHOTO_BYTES / 1024)} KB.`);
    const mime = sniffImage(buf);
    if (!mime) throw badRequest('Use a JPEG, PNG or WebP photo.');
    const declared = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (declared !== mime) throw badRequest('We could not read that photo. Try a different one.');
    const id = req.user!.barberId!;
    await db.tx(async (t) => {
      await t.query(`INSERT INTO barber_photos (barber_id, mime, data, updated_at) VALUES ($1,$2,$3,$4)
        ON CONFLICT (barber_id) DO UPDATE SET mime=EXCLUDED.mime, data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`, [id, mime, buf, isoNow()]);
      await t.query('UPDATE barbers SET photo_url=$1 WHERE id=$2', [`/api/barbers/${id}/photo?v=${Date.now().toString(36)}`, id]);
    });
    res.json({ ok: true, photo_url: (await db.one('SELECT photo_url FROM barbers WHERE id=$1', [id])).photo_url });
  }));

  // Customer profile picture upload: raw image bytes (client-compressed square JPEG, <= 120 KB). Same pattern as the shop photo above.
  app.put('/api/me/avatar', limits.api, cookieParser(), authenticate, requireRole('customer'), express.raw({ type: 'image/*', limit: `${MAX_AVATAR_BYTES + 2048}b` }), avatarUploadHandler(db));

  app.use(express.json({ limit: '50kb' }));
  // Serverless (api/index.ts) pre-reads the body and marks the request as parsed; turn those bytes into req.body for JSON routes.
  app.use((req, _res, next) => {
    const raw = (req as any).rawBody;
    if (!(req as any)._body || !Buffer.isBuffer(raw) || !Buffer.isBuffer(req.body) || !req.is('application/json')) return next();
    if (raw.length > 50 * 1024) return next(new AppError(413, 'PAYLOAD_TOO_LARGE', 'That request is too big. Send less.'));
    try { req.body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { return next(new AppError(400, 'BAD_JSON', 'We could not read that request. Try again.')); }
    next();
  });
  app.use(cookieParser());
  // API requests are never cached by browsers/proxies
  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // CSRF hardening: cookie is SameSite=Lax and every mutating API call must be application/json.
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json') && req.headers['content-length'] !== '0' && req.headers['content-length'] !== undefined) {
      return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the request as JSON.'));
    }
    next();
  });
  app.use('/api', limits.api);
  app.use('/api', authenticate);
  app.use('/api', backgroundAfterResponse(db));
  const api = express.Router();
  api.use(barberAccessGuard(db));   // customer-facing barber routes need an added barber, an opened share link, or a past booking

  /* ---------- admin: platform rules (dedicated Bearer ADMIN_KEY only; never exposed to barbers/customers) ---------- */
  const adminGuard = async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (!config.adminKey) return void res.status(503).json({ error: { code: 'ADMIN_DISABLED', message: 'The admin key is not set up on the server yet.' } });
      const lockKey = 'admin:' + req.ip;
      const wait = await assertLoginNotLocked(db, lockKey);
      if (wait) return void res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many wrong keys. Try again in a few minutes.' } });
      if (!(await adminAuth(req, db))) { await recordFailedLogin(db, lockKey); return void res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'That admin key is wrong.' } }); }
      next();
    } catch (e) { next(e); }
  };
  api.get('/admin/settings', adminGuard, wrap(async (_req, res) => res.json({ settings: settingsView(await getSettings(db)) })));
  api.put('/admin/settings', adminGuard, wrap(async (req, res) => res.json({ settings: await db.tx((t) => updateSettings(t, req.body)) })));
  registerAdmin(api, db, adminGuard, wrap);
  registerAdminPower(api, db, adminGuard, wrap);
  registerAdmin3(api, db, adminGuard, wrap);
  registerReserveRoutes(api, db, adminGuard, wrap);
  registerAdminDelete(api, db, adminGuard, wrap);
  registerRefundAdmin(api, db, adminGuard, wrap);
  registerAdminAlerts(api, db, adminGuard, wrap);
  registerAvatars(api, db, wrap, requireAuth, adminGuard);
  registerAccountData(api, db, wrap, requireAuth, (res) => res.clearCookie('trimslot_token', { path: '/' }));
  /** Admin: run the retention clean-up now (the cron does it hourly). Deletes data, so it needs the PIN. */
  api.post('/admin/retention/run', adminGuard, wrap(async (req, res) => { await requirePin(db, req); res.json({ ok: true, result: await runRetention(db) }); }));

  /* ---------- meta ---------- */
  /** Published policy numbers for the legal pages (cancel lock, credit expiry, fee, ...). Public and cacheable for a minute. */
  api.get('/public-settings', wrap(async (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=60'); res.json({ settings: await loadPublicSettings(db) }); }));
  api.get('/config', wrap(async (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({
    payment_mode: config.paystackMode, mock: config.mockMode, email_verification: config.emailVerificationRequired, email_dev_code: fixedDevCode(), demo: config.demoEnabled, currency: 'NGN', timezone: TIMEZONE,
    posthog: config.posthog, posthog_environment: config.isProd ? 'production' : 'development',
    cancel_cutoff_min: (await getSettings(db)).cancel_cutoff_min, booking_window_days: (await getSettings(db)).booking_window_days, plans: (await getSettings(db)).feature_plans, today: lagosDate(), now: clock.now().toISOString(),
    ...(await (async () => { const st = await getSettings(db); return { maintenance: st.maintenance_mode ? st.maintenance_message : null, features: { online_payments: st.feature_online_payments, plans: st.feature_plans, credits: st.feature_credits, pay_on_arrival: st.feature_pay_on_arrival, favourites: st.feature_favourites, rebook: st.feature_rebook, reminders: st.feature_reminders, waitlist: st.feature_waitlist, reviews: st.feature_reviews, barber_notes: st.feature_barber_notes, quick_actions: st.feature_quick_actions, reliability: st.feature_reliability, daily_summary: st.feature_daily_summary, booking_note: st.feature_booking_note, loyalty: st.feature_loyalty, push: st.feature_push && pushAvailable() }, loyalty: st.feature_loyalty ? { every_n: st.loyalty_every_n, reward_kobo: st.loyalty_credit_kobo } : null, vapid_public_key: st.feature_push ? vapidPublicKey() || null : null }; })()),
  }); }));

  /* ---------- auth ---------- */
  api.post('/auth/signup', limits.signup, wrap(async (req, res) => {
    const d = parse(V.signupSchema, req.body);
    const hash = bcrypt.hashSync(d.password, config.bcryptRounds);
    let userId: number;
    try {
      userId = await db.tx(async (t) => {
        const uid = (await t.one<{ id: number }>('INSERT INTO users (role, name, email, phone, password_hash, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [d.role, d.name, d.email ?? null, d.phone ?? null, hash, isoNow()])).id;
        if (d.role === 'barber') {
          const bid = (await t.one<{ id: number }>('INSERT INTO barbers (user_id, shop_name, location, created_at, share_code) VALUES ($1,$2,$3,$4,$5) RETURNING id', [uid, d.shop_name, d.location ?? null, isoNow(), newShareCode()])).id;
          for (let wd = 0; wd < 7; wd++) {
            await t.query('INSERT INTO barber_schedule (barber_id, weekday, is_working, start_min, end_min, break_start_min, break_end_min) VALUES ($1,$2,$3,540,1080,780,840)', [bid, wd, wd >= 1 && wd <= 6]);
          }
          await audit(t, null, { id: uid, role: 'barber' }, 'BARBER_SIGNUP', { note: 'awaiting admin verification' });
        }
        await recordConsent(t, uid, docsFor(d.role), await getSettings(t), 'signup', req.ip, req.headers['user-agent'] as string | undefined);
        return uid;
      });
    } catch (e: any) {
      if (isUniqueViolation(e)) throw conflict('ACCOUNT_EXISTS', 'That email or phone already has an account. Log in instead.');
      throw e;
    }
    if (d.role === 'barber') logger.info('barber_signup_pending', { uid: userId });
    {
      const who = `${d.name}${d.phone ? ' · ' + d.phone : ''}${d.email ? ' · ' + d.email : ''}`;
      if (d.role === 'barber') await adminEvent(db, 'NEW_BARBER', 'New barber to approve', `${d.shop_name} (${who}) signed up and is waiting for approval before customers can see the shop. Review it in Barbers.`, { link: '/admin.html#/barbers', refKey: 'signup:' + userId });
      else await adminEvent(db, 'NEW_CUSTOMER', 'New customer signed up', `${who} created an account.`, { link: '/admin.html#/alerts', refKey: 'signup:' + userId });
      await flushAdminPush(db).catch(() => {});
    }
    const u = await db.one('SELECT * FROM users WHERE id=$1', [userId]);
    setAuthCookie(res, signToken(u));
    res.status(201).json({ user: await publicUser(db, u), ...(d.role === 'barber' ? { note: 'We are checking your shop. Customers can see it once we approve it.' } : {}) });
  }));

  api.post('/auth/login', limits.login, wrap(async (req, res) => {
    const d = parse(V.loginSchema, req.body);
    const id = d.identifier.includes('@') ? d.identifier.toLowerCase() : V.normPhone(d.identifier);
    const wait = await assertLoginNotLocked(db, id);
    if (wait) { res.setHeader('Retry-After', String(wait)); throw new AppError(429, 'RATE_LIMITED', LOGIN_LOCK_MESSAGE); }
    const u = await db.maybeOne('SELECT * FROM users WHERE email=$1 OR phone=$1', [id]);
    if (!u || !bcrypt.compareSync(d.password, u.password_hash)) {
      await recordFailedLogin(db, id);
      throw new AppError(401, 'BAD_CREDENTIALS', 'Your email, phone or password is wrong. Try again.');
    }
    if (u.account_status !== 'ACTIVE') throw new AppError(403, 'ACCOUNT_RESTRICTED', u.account_status === 'DELETED' ? 'This account was removed. If that is a mistake, contact TrimSlot support.' : `Your account is ${u.account_status === 'BANNED' ? 'banned' : 'suspended'}${u.status_reason ? ': ' + u.status_reason : ''}. If that is a mistake, contact support.`);
    setAuthCookie(res, signToken(u));
    res.json({ user: await publicUser(db, u) });
  }));

  api.post('/auth/logout', (_req, res) => { res.clearCookie('trimslot_token', { path: '/' }); res.json({ ok: true }); });
  api.get('/auth/me', wrap(async (req, res) => {
    if (!req.user) return void res.json({ user: null });
    const u = req.user;
    const unread = (await db.one<{ c: number }>('SELECT COUNT(*) c FROM notifications WHERE user_id=$1 AND NOT is_read', [u.id])).c;
    const ev = await db.one<{ email_verified_at: string | null }>('SELECT email_verified_at FROM users WHERE id=$1', [u.id]);
    const payoutOk = u.role === 'barber' ? (!config.requirePayout || !!(await db.maybeOne<any>('SELECT 1 AS x FROM barbers WHERE user_id=$1 AND paystack_subaccount IS NOT NULL', [u.id]))) : undefined;
    res.json({ user: { id: u.id, role: u.role, name: u.name, email: u.email ?? null, phone: u.phone ?? null, email_verified: !!ev.email_verified_at, avatar_url: (await db.maybeOne<{ avatar_url: string | null }>('SELECT avatar_url FROM users WHERE id=$1', [u.id]))?.avatar_url ?? null, consent_required: await consentRequired(db, u), deletion_requested: !!(await db.maybeOne('SELECT 1 AS x FROM users WHERE id=$1 AND deletion_requested_at IS NOT NULL', [u.id])), ...(u.role === 'barber' ? { ...(await barberReview(db, u.id)), payout_ok: payoutOk } : {}) }, unread });
  }));

  /** Email check by one-time code. Send: 3 per email and 10 per network per hour. Verify: 5 tries per code. */
  api.post('/auth/email/send', requireAuth, wrap(async (req, res) => res.json(await sendEmailOtp(db, req.user!.id, req.ip || 'unknown'))));
  api.post('/auth/email/verify', requireAuth, limits.login, wrap(async (req, res) => {
    await verifyEmailOtp(db, req.user!.id, req.body?.code);
    res.json({ user: await publicUser(db, await db.one('SELECT * FROM users WHERE id=$1', [req.user!.id])) });
  }));

  /** Change password with the current password; rotating the session version signs out other devices. */
  api.post('/auth/password/change', limits.login, requireAuth, wrap(async (req, res) => {
    const d = parse(z.object({ current_password: z.string().min(1).max(200), new_password: z.string().min(8).max(200) }), req.body);
    const u = await db.one<any>('SELECT id, role, password_hash FROM users WHERE id=$1', [req.user!.id]);
    if (!bcrypt.compareSync(d.current_password, u.password_hash)) throw new AppError(403, 'BAD_PASSWORD', 'That current password is wrong.');
    if (bcrypt.compareSync(d.new_password, u.password_hash)) throw badRequest('Choose a password you have not used for this account.');
    const hash = bcrypt.hashSync(d.new_password, config.bcryptRounds);
    const updated = await db.one<any>(`UPDATE users SET password_hash=$1, session_version=session_version+1,
      password_reset_hash=NULL, password_reset_expires_at=NULL, password_reset_attempts=0 WHERE id=$2 RETURNING id, role, session_version`, [hash, u.id]);
    await audit(db, null, { id: u.id, role: u.role }, 'PASSWORD_CHANGED', {});
    setAuthCookie(res, signToken(updated));
    res.json({ changed: true });
  }));
  api.post('/auth/password/reset/send', limits.login, wrap(async (req, res) => res.json(await requestPasswordReset(db, req.body?.email, req.ip || 'unknown'))));
  api.post('/auth/password/reset', limits.login, wrap(async (req, res) => {
    await completePasswordReset(db, req.body);
    res.clearCookie('trimslot_token', { path: '/' });
    res.json({ reset: true });
  }));

  /** Own account details (both roles). Email/phone are unique; at least one contact must remain. */
  api.patch('/me', requireAuth, wrap(async (req, res) => {
    const d = parse(V.meSchema, req.body);
    const cur = await db.one<any>('SELECT * FROM users WHERE id=$1', [req.user!.id]);
    const email = d.email !== undefined ? (d.email || null) : cur.email;
    const phone = d.phone !== undefined ? (d.phone || null) : cur.phone;
    if (!email && !phone) throw badRequest('Keep at least one email or phone number on your account.');
    try {
      await db.tx(async (t) => {
        await t.query('UPDATE users SET name=$1, email=$2, phone=$3 WHERE id=$4', [d.name ?? cur.name, email, phone, cur.id]);
        if ((email ?? null) !== (cur.email ?? null)) {
          await resetEmailVerification(t, cur.id);   // a new email must be checked again
          await t.query('UPDATE users SET password_reset_hash=NULL, password_reset_expires_at=NULL, password_reset_attempts=0 WHERE id=$1', [cur.id]);
        }
      });
    } catch (e: any) {
      if (isUniqueViolation(e)) throw conflict('ACCOUNT_EXISTS', 'Another account already uses that email or phone.');
      throw e;
    }
    res.json({ user: await publicUser(db, await db.one('SELECT * FROM users WHERE id=$1', [cur.id])) });
  }));

  /* ---------- public barber directory (verified barbers only) ---------- */
  const barberCard = (b: any) => ({ id: b.id, name: b.name, shop_name: b.shop_name, photo_url: b.photo_url, location: b.location, about: b.about });
  // There is no public list of barbers. A customer gets only the barbers they added ("My barbers"); everything else comes from a share link (/api/b/:code).
  api.get('/barbers', requireRole('customer'), wrap(async (req, res) => res.json({ barbers: await myBarbersWithLinks(db, req) })));
  /** The full barber profile (services, hours, plans, rating, what this customer holds). Callers decide whether the viewer may see it. */
  const profileFor = async (req: Request, b: any) => {
    const services = await db.many('SELECT id, name, price_kobo, duration_min FROM services WHERE barber_id=$1 AND active ORDER BY price_kobo, id', [b.id]);
    const schedule = await db.many('SELECT weekday, is_working, start_min, end_min, break_start_min, break_end_min FROM barber_schedule WHERE barber_id=$1 ORDER BY weekday', [b.id]);
    const plans = await publicPlans(db, b.id);
    const ent = req.user?.role === 'customer' ? await entitlementsFor(db, req.user.id, b.id) : { plans: [], credits: [] };
    const qn = await db.one<{ waiting: number; serving: number }>(`SELECT COUNT(*) FILTER (WHERE status IN ('CONFIRMED','ARRIVED'))::int AS waiting, COUNT(*) FILTER (WHERE status='IN_SERVICE')::int AS serving FROM bookings WHERE barber_id=$1 AND date=$2 AND status IN ('CONFIRMED','ARRIVED','IN_SERVICE')`, [b.id, lagosDate()]);
    const st = await getSettings(db); const lb = await ledgerBlocked(db, b.id, st);
    const fsx = feeSettingsOf(st);
    for (const sv of services as any[]) { const q = onlineBreakdown(sv.price_kobo, fsx, b); sv.pay_now = { booking_fee_kobo: q.booking_fee_kobo, total_kobo: q.total_kobo }; }   // what Pay now costs for this service (price + booking fee)
    const extras: any = { rating: st.feature_reviews ? await ratingSummary(db, b.id) : null };
    if (req.user?.role === 'customer') {
      if (st.feature_favourites) extras.favourite = !!(await db.maybeOne('SELECT 1 FROM favourites WHERE customer_id=$1 AND barber_id=$2', [req.user.id, b.id]));
      if (st.feature_loyalty) extras.loyalty = await loyaltyProgress(db, st, req.user.id, b.id);
      if (st.feature_waitlist) extras.waitlist = await db.many(`SELECT id, date, status FROM waitlist WHERE customer_id=$1 AND barber_id=$2 AND status IN ('WAITING','NOTIFIED') AND date >= $3`, [req.user.id, b.id, lagosDate()]);
    }
    return { ...extras, barber: barberCard(b), queue: qn, services, schedule: schedule.map(fmtScheduleRow), notices: await publicNotices(db, b.id), plans: st.feature_plans ? plans : [], my: st.feature_plans && st.feature_credits ? ent : { plans: st.feature_plans ? ent.plans : [], credits: st.feature_credits ? ent.credits : [] }, plan_rules: limitsOf(st),
      booking: { paused: !!b.booking_paused || !(await db.maybeOne(`SELECT 1 FROM barbers x WHERE x.id=$1 AND ${barberEmailReadySql('x')}`, [b.id])), online_payments: st.feature_online_payments && (!config.requirePayout || !!b.paystack_subaccount), maintenance: st.maintenance_mode, pay_on_arrival: st.feature_pay_on_arrival && !lb.blocked, credits: st.feature_credits, plans: st.feature_plans } };
  };
  api.get('/barbers/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = Number.isInteger(id) ? await db.maybeOne('SELECT b.*, u.name FROM barbers b JOIN users u ON u.id=b.user_id WHERE b.id=$1 AND b.verified', [id]) : undefined;
    if (!b) throw notFound('We could not find that barber.');
    const prof = await profileFor(req, b);
    // a customer who may see this barber (the guard checked) can pass the private link on
    res.json(req.user?.role === 'customer' ? { ...prof, share_link: await shareLinkFor(db, req, (b as any).id, (b as any).share_code) } : prof);
  }));
  api.get('/barbers/:id/photo', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !(await photoAllowed(db, req, id))) throw notFound('There is no photo.');
    const p = Number.isInteger(id) ? await db.maybeOne<{ mime: string; data: Buffer; updated_at: string }>('SELECT mime, data, updated_at FROM barber_photos WHERE barber_id=$1', [id]) : undefined;
    if (!p) throw notFound('There is no photo.');
    res.setHeader('Content-Type', p.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', req.query.v ? 'private, max-age=31536000, immutable' : 'private, max-age=300');
    res.send(p.data);
  }));
  api.get('/barbers/:id/slots', wrap(async (req, res) => {
    const serviceId = Number(req.query.service_id);
    if (!serviceId) throw badRequest('Pick a service.');
    const st = await getSettingsCached(db);
    res.json(await getAvailableSlots(db, Number(req.params.id) || 0, serviceId, String(req.query.date || ''), { cutoffMin: st.cancel_cutoff_min, windowDays: st.booking_window_days }));
  }));

  /* ---------- customer bookings ---------- */
  const cust = requireRole('customer');
  api.post('/bookings', cust, wrap(async (req, res) => {
    const d = parse(V.createBookingSchema, req.body);
    const b = await createBooking(db, req.user!.id, d);
    res.status(201).json({ booking: await decorate(db, b) });
  }));
  api.get('/bookings', cust, wrap(async (req, res) => {
    // Bookings whose day has ended while still confirmed become missed here, so the customer always sees the right state.
    await settleMissedBookings(db, req.user!.id).catch((e) => console.error('settleMissedBookings', e));
    const rows = await db.many<BookingRow>('SELECT * FROM bookings WHERE customer_id=$1 ORDER BY date DESC, start_min DESC, id DESC LIMIT 300', [req.user!.id]);
    const memo = newMemo();
    const issues = await paymentIssues(db, rows.filter((b) => b.payment_option === 'ONLINE').map((b) => b.id));
    res.json({ today: lagosDate(), bookings: await Promise.all(rows.map((b) => decorate(db, b, { memo, issues }))) });
  }));
  const ownBooking = async (req: Request) => {
    const id = Number(req.params.id);
    const b = Number.isInteger(id) ? await getBooking(db, id) : undefined;
    if (!b || b.customer_id !== req.user!.id) throw notFound('We could not find that booking.');
    return b;
  };
  api.get('/bookings/:id', cust, wrap(async (req, res) => {
    const b = await ownBooking(req);
    const booking = await decorate(db, b);
    const receipt = await customerReceipt(db, b, booking);
    if (receipt) booking.receipt = receipt;
    res.json({ booking });
  }));
  api.post('/bookings/:id/pay', limits.payment, cust, wrap(async (req, res) => {
    const b = await ownBooking(req);
    // Enforce the platform switch on the server; hiding the button is not a security boundary.
    const settings = await getSettings(db);
    if (!settings.feature_online_payments) {
      throw new AppError(503, 'ONLINE_PAYMENTS_DISABLED', 'Online payments are temporarily disabled. Choose Pay on arrival if it is available. Your booking has not been charged.');
    }
    if (b.payment_option !== 'ONLINE') {
      throw conflict('PAYMENT_METHOD_MISMATCH', 'This booking is not set up for online payment. Refresh your booking and try again.');
    }
    const u = await db.one('SELECT email FROM users WHERE id=$1', [req.user!.id]);
    res.setHeader('Cache-Control', 'no-store');
    res.json(await initializePayment(db, b.id, u.email));
  }));
  // Customer asks us to (re)check payment. The server verifies with the gateway; client claims are ignored.
  api.post('/bookings/:id/verify', limits.payment, cust, wrap(async (req, res) => {
    const b = await ownBooking(req);
    const p = await db.many('SELECT reference FROM payments WHERE booking_id=$1 ORDER BY id DESC', [b.id]);
    let best: any = { result: 'no_payment' }, bestRef: string | null = null, bestRank = -1;
    // Which answer matters most to the customer: a confirmation, then a problem with money (refund / amount), then "not paid".
    const rank = (r: string) => (r === 'processed' || r === 'already_processed' ? 5 : ['slot_taken', 'late_refund', 'duplicate_refund', 'refund_due', 'amount_mismatch'].includes(r) ? 4 : r === 'unverified' ? 3 : r === 'not_paid' ? 2 : 1);
    for (const row of p) { const r = await processReference(db, row.reference); if (rank(r.result) > bestRank) { best = r; bestRef = row.reference; bestRank = rank(r.result); } if (bestRank === 5) break; }
    res.json({ result: best.result, reference: bestRef, booking: await decorate(db, (await getBooking(db, b.id))!) });
  }));
  api.post('/bookings/:id/cancel', cust, wrap(async (req, res) => res.json({ booking: await decorate(db, await customerCancel(db, req.user!.id, (await ownBooking(req)).id)) })));
  /** "Emergency, please help": only on a locked, paid, upcoming booking. One open request per booking. */
  api.post('/bookings/:id/help', limits.payment, cust, wrap(async (req, res) => {
    const b = await ownBooking(req);
    await assertEmailVerified(db, req.user!.id, 'before you ask for urgent help');
    await requestHelp(db, req.user!.id, b.id, req.body?.note);
    res.status(201).json({ booking: await decorate(db, (await getBooking(db, b.id))!) });
  }));
  /** The times this booking can be moved to (the same rules the move itself enforces). */
  api.get('/bookings/:id/move-slots', cust, wrap(async (req, res) => res.json(await moveSlots(db, req.user!.id, (await ownBooking(req)).id, String(req.query.date || '')))));
  /** Move an upcoming booking to another free time (same barber and service). Allowed only while cancelling is still allowed. */
  api.post('/bookings/:id/reschedule', limits.payment, cust, wrap(async (req, res) => {
    const b = await ownBooking(req);
    const d = parse(z.object({ date: z.string(), time: z.string() }), req.body);
    res.json({ booking: await decorate(db, await rescheduleBooking(db, req.user!.id, b.id, d)) });
  }));
  api.post('/bookings/:id/check-in', cust, wrap(async (req, res) => res.json({ booking: await decorate(db, await customerCheckIn(db, req.user!.id, (await ownBooking(req)).id)) })));

  /* ---------- customer: plans & credits (customers only browse, buy and use) ---------- */
  api.get('/me/wallet', cust, wrap(async (req, res) => {
    const w = await customerWallet(db, req.user!.id);
    const st = await refundStatesFor(db, w.plans.map((p: any) => p.id));
    res.json({ ...w, plans: w.plans.map((p: any) => ({ ...p, ...refundView(st.get(p.id)) })) });
  }));
  api.get('/me/receipts', cust, wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.json({ receipts: await customerReceiptRows(db, req.user!.id) });
  }));
  registerReceiptVerificationRoutes(api, db, wrap, { receiptVerify: limits.receiptVerify });
  // Balance refund for a part-used plan: the customer and the barber both have to agree; then an admin authorizes it.
  api.post('/plans/:id/refund-request', cust, wrap(async (req, res) => res.status(201).json(await requestPlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'CUSTOMER' }))));
  api.post('/plan-refunds/:id/accept', cust, wrap(async (req, res) => res.json(await acceptPlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'CUSTOMER' }))));
  api.post('/plan-refunds/:id/decline', cust, wrap(async (req, res) => res.json(await declinePlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'CUSTOMER' }, String(req.body?.reason || '').trim().slice(0, 300)))));
  api.post('/plan-refunds/:id/withdraw', cust, wrap(async (req, res) => res.json(await withdrawPlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'CUSTOMER' }))));
  api.post('/plans/:id/buy', limits.payment, cust, wrap(async (req, res) => {
    const settings = await getSettings(db);
    if (!settings.feature_online_payments) throw new AppError(503, 'ONLINE_PAYMENTS_DISABLED', 'Online payments are temporarily disabled. Your plan has not been charged.');
    const u = await db.one('SELECT email FROM users WHERE id=$1', [req.user!.id]);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json(await initializePlanPurchase(db, req.user!.id, Number(req.params.id) || 0, u.email));
  }));
  // Re-check a plan purchase with the gateway (server-side verification; client claims are ignored)
  api.post('/plan-purchases/:id/verify', limits.payment, cust, wrap(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const own = await db.maybeOne('SELECT id FROM plan_purchases WHERE id=$1 AND customer_id=$2', [id, req.user!.id]);
    if (!own) throw notFound('We could not find that plan purchase.');
    let last: any = { result: 'no_payment' };
    for (const row of await db.many('SELECT reference FROM payments WHERE plan_purchase_id=$1 ORDER BY id DESC', [id])) { last = await processReference(db, row.reference); if (last.result === 'processed' || last.result === 'already_processed') break; }
    res.json({ result: last.result, purchase: await db.maybeOne('SELECT id, plan_name, status, sessions_total, sessions_used, expires_at FROM plan_purchases WHERE id=$1', [id]) });
  }));

  /* ---------- payments (public callbacks) ---------- */
  api.get('/payments/callback', limits.paymentCallback, wrap(async (req, res) => {
    const reference = String(req.query.reference || req.query.trxref || '').slice(0, 100);
    let bookingId: number | undefined; let planId: number | undefined; let result = 'unknown_reference';
    if (reference) {
      try {
        const r = await processReference(db, reference);
        result = r.result === 'unverified' ? 'checked' : r.result; bookingId = r.booking_id; planId = r.plan_purchase_id;   // Paystack gave no final answer: the page says "not told us yet", never "did not go through"
        await recordPaymentEvent(db, { source: 'CALLBACK', eventType: 'callback', reference, signatureValid: null, payload: JSON.stringify(req.query), result: r.result }).catch(() => {});
      } catch (e: any) {
        // Paystack (or our database) hiccuped. The customer must still land on their booking, which asks again by itself; never a bare error page.
        logger.warn('payment_callback_failed', { reference, err: String(e?.message).slice(0, 160) });
        result = 'checked'; bookingId = bookingIdFromReference(reference) ?? undefined; planId = planIdFromReference(reference) ?? undefined;
      }
    }
    if (planId) return void res.redirect(`/#/wallet?plan=${encodeURIComponent(result)}&pp=${planId}`);
    if (!bookingId) return void res.redirect('/#/bookings');
    res.redirect(`/#/booking/${bookingId}?pay=${encodeURIComponent(result)}`);
  }));
  // MOCK mode only (never available when NODE_ENV=production)
  api.get('/payments/mock/:reference', wrap(async (req, res) => {
    if (!config.mockMode) throw notFound();
    const p = await db.maybeOne('SELECT p.*, COALESCE(b.service_name, pp.plan_name) AS service_name FROM payments p LEFT JOIN bookings b ON b.id=p.booking_id LEFT JOIN plan_purchases pp ON pp.id=p.plan_purchase_id WHERE p.reference=$1', [req.params.reference]);
    if (!p) throw notFound('We do not know that payment reference.');
    res.json({ reference: p.reference, amount_kobo: p.amount_kobo, service_name: p.service_name, booking_id: p.booking_id, status: p.status });
  }));
  api.post('/payments/mock/:reference/complete', limits.payment, wrap(async (req, res) => {
    await mockMarkPaid(db, req.params.reference);
    res.json({ ok: true, next: `/api/payments/callback?reference=${encodeURIComponent(req.params.reference)}` });
  }));

  /* ---------- reports / complaints (customers and barbers) ---------- */
  api.post('/reports', requireAuth, wrap(async (req, res) => {
    const d = parse(z.object({ category: z.enum(['NO_SHOW', 'BEHAVIOUR', 'PAYMENT', 'QUALITY', 'SAFETY', 'OTHER']), message: z.string().trim().min(5, 'Tell us a bit more. Write at least 5 letters.').max(1000), booking_id: z.coerce.number().int().positive().optional(), target_user_id: z.coerce.number().int().positive().optional() }), req.body);
    const me = req.user!; let target: number | null = d.target_user_id ?? null;
    if (d.booking_id) {
      const b = await db.maybeOne<any>('SELECT k.id, k.customer_id, bb.user_id AS barber_uid FROM bookings k JOIN barbers bb ON bb.id=k.barber_id WHERE k.id=$1', [d.booking_id]);
      if (!b || (b.customer_id !== me.id && b.barber_uid !== me.id)) throw notFound('We could not find that booking.');
      target = me.id === b.customer_id ? b.barber_uid : b.customer_id;      // report the other side of your own booking
    }
    if (target === me.id) throw badRequest('You cannot report yourself.');
    if (target && !(await db.maybeOne('SELECT 1 FROM users WHERE id=$1', [target]))) throw notFound('We could not find that user.');
    if ((await db.one<any>(`SELECT COUNT(*)::int c FROM reports r WHERE r.reporter_id=$1 AND r.created_at > now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM help_requests hr WHERE hr.report_id=r.id)`, [me.id])).c >= 10) throw new AppError(429, 'RATE_LIMITED', 'You sent many reports today. Please wait before you send more.');
    const r = await db.one<any>(`INSERT INTO reports (reporter_id, target_user_id, booking_id, category, message, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [me.id, target, d.booking_id ?? null, d.category, d.message, isoNow()]);
    await audit(db, d.booking_id ?? null, { id: me.id, role: me.role }, 'REPORT_FILED', { report_id: r.id, category: d.category, target_user_id: target });
    res.status(201).json({ id: r.id, message: 'Thank you. The TrimSlot team got your report.' });
  }));

  /* ---------- barber area ---------- */
  const barberR = express.Router();
  barberR.use(requireRole('barber'));
  const bid = (req: Request) => req.user!.barberId!;

  /** What this barber owes the platform for bookings paid outside the app (netted automatically against the next in-app payments). */
  /** Refunds waiting for money in this barber's account, and the total the top-up link must cover. */
  barberR.get('/refund-queue', wrap(async (req, res) => {
    const id = bid(req);
    const refunds = await db.many(`SELECT reference, created_at, CASE WHEN refund_amount_kobo IS NOT NULL THEN refund_amount_kobo ELSE COALESCE(price_kobo, amount_kobo - COALESCE(booking_fee_kobo, 0)) END AS amount_kobo FROM payments WHERE barber_id=$1 AND refund_status='NEEDS_REFUND' AND COALESCE(refund_reason,'') <> 'Amount mismatch' ORDER BY id`, [id]);
    res.json({ queued_kobo: await queuedRefundsKobo(db, id), refunds });
  }));

  /** A payment link for the queued refunds. The money goes into this barber's own subaccount. */
  barberR.post('/top-up', wrap(async (req, res) => res.json(await startTopUp(db, bid(req)))));
  barberR.get('/statement', wrap(async (req, res) => res.json(await barberStatement(db, bid(req)))));
  barberR.get('/settlements', wrap(async (req, res) => res.json(await barberBankSettlements(db, bid(req)))));

  barberR.get('/ledger', wrap(async (req, res) => {
    const st = await getSettings(db); const id = bid(req);
    const entries = await db.many(`SELECT l.id, l.booking_id, l.kind, l.amount_kobo, l.remaining_kobo, l.status, l.note, l.created_at, l.settled_at FROM commission_ledger l WHERE l.barber_id=$1 ORDER BY l.id DESC LIMIT 100`, [id]);
    res.json({ enabled: st.commission_enabled, owed_kobo: await outstandingKobo(db, id), blocked: await ledgerBlocked(db, id, st), entries });
  }));
  /** A rejected shop (or one asked for more info) fixes things and goes back to the review queue. */
  barberR.post('/resubmit', wrap(async (req, res) => {
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    const out = await db.tx(async (t) => {
      const b = await t.maybeOne<any>('SELECT id, shop_name, review_status FROM barbers WHERE id=$1 FOR UPDATE', [bid(req)]);
      if (!b) throw notFound('We could not find that barber.');
      if (b.review_status === 'PENDING') return { review_status: 'PENDING', changed: false };
      if (!['REJECTED', 'NEEDS_INFO'].includes(b.review_status)) throw conflict('NOT_RESUBMITTABLE', b.review_status === 'SUSPENDED' ? 'A suspended shop cannot send its details again. Contact support.' : 'Your shop is already approved.');
      await t.query(`UPDATE barbers SET review_status='PENDING', review_reason=NULL, resubmit_note=$2, resubmitted_at=$3 WHERE id=$1`, [b.id, note || null, isoNow()]);
      await audit(t, null, { id: req.user!.id, role: 'barber' }, 'BARBER_RESUBMITTED', { barber_id: b.id, from: b.review_status, note: note || null });
      return { review_status: 'PENDING', changed: true };
    });
    res.json({ ...out, ...(await barberReview(db, req.user!.id)) });
  }));

  barberR.get('/profile', wrap(async (req, res) => {
    const b = await db.one('SELECT b.*, u.name FROM barbers b JOIN users u ON u.id=b.user_id WHERE b.id=$1', [bid(req)]);
    const services = await db.many('SELECT id, name, price_kobo, duration_min, active FROM services WHERE barber_id=$1 AND active ORDER BY price_kobo, id', [bid(req)]);
    const schedule = (await db.many('SELECT * FROM barber_schedule WHERE barber_id=$1 ORDER BY weekday', [bid(req)])).map(fmtScheduleRow);
    const days_off = await db.many('SELECT id, date, reason FROM days_off WHERE barber_id=$1 AND date >= $2 ORDER BY date', [bid(req), lagosDate()]);
    res.json({ profile: { ...barberCard(b), payout: await payoutStatus(db, bid(req)), verified: !!b.verified, review_status: b.review_status, review_reason: b.review_status === 'VERIFIED' || b.review_status === 'PENDING' ? null : b.review_reason }, services, schedule, days_off });
  }));
  /* ---- payouts: bank list -> resolve account name -> create Paystack subaccount ---- */
  barberR.get('/payout', wrap(async (req, res) => res.json(await payoutStatus(db, bid(req)))));
  barberR.get('/payout/banks', wrap(async (_req, res) => res.json(await listBankInfo())));
  barberR.post('/payout/resolve', limits.payment, wrap(async (req, res) => {
    const d = parse(acctSchema, req.body);
    res.json({ account_name: await resolveAccount(d.bank_code, d.account_number) });
  }));
  barberR.post('/payout', limits.payment, wrap(async (req, res) => res.json(await savePayout(db, req.user!.id, bid(req), req.body))));
  barberR.put('/profile', wrap(async (req, res) => {
    const d = parse(V.profileSchema, req.body);
    await db.tx(async (t) => {
      if (d.name !== undefined) await t.query('UPDATE users SET name=$1 WHERE id=$2', [d.name, req.user!.id]);
      const map: Record<string, unknown> = { shop_name: d.shop_name, photo_url: d.photo_url, location: d.location, about: d.about };
      for (const [k, v] of Object.entries(map)) if (v !== undefined) await t.query(`UPDATE barbers SET ${k}=$1 WHERE id=$2`, [v === '' ? null : v, bid(req)]); // k is from the fixed map above
    });
    res.json({ ok: true });
  }));
  const proposedFrom = (cur: AvailState, days: V.ScheduleInput['days']): AvailState => {
    const m = new Map<number, Sched>(cur.schedule);
    for (const day of days) {
      const s = hhmmToMin(day.start), e = hhmmToMin(day.end);
      if (day.is_working && e <= s) throw badRequest(`Closing time must be later than opening time (weekday ${day.weekday}).`);
      let bs: number | null = null, be: number | null = null;
      if (day.break_start && day.break_end) {
        bs = hhmmToMin(day.break_start); be = hhmmToMin(day.break_end);
        if (be <= bs) throw badRequest('Break end must be later than break start.');
        if (day.is_working && (bs < s || be > e)) throw badRequest('The break must be inside your working hours.');
      } else if (day.break_start || day.break_end) throw badRequest('Add both a break start and a break end, or leave both empty.');
      m.set(day.weekday, { is_working: day.is_working, start_min: s, end_min: e, break_start_min: bs, break_end_min: be });
    }
    return { schedule: m, offDates: cur.offDates };
  };
  const barberIdentity = async (t: Db | import('./db').Tx, req: Request) => {
    const r = await t.one('SELECT b.shop_name, u.name FROM barbers b JOIN users u ON u.id=b.user_id WHERE b.id=$1', [bid(req)]);
    return { userId: req.user!.id, shop_name: r.shop_name as string, name: r.name as string };
  };
  /** Bookings are never changed. If the edit would leave customers' active bookings outside the new hours, the barber must confirm first (409 + count),
   *  and on confirm those customers get an in-app notification. */
  barberR.put('/schedule', wrap(async (req, res) => {
    const d = parse(V.scheduleSchema, req.body);
    const out = await db.tx(async (t) => {
      await t.query('SELECT id FROM barbers WHERE id=$1 FOR UPDATE', [bid(req)]); // serialises with createBooking
      const before = await loadAvailState(t, bid(req));
      const after = proposedFrom(before, d.days);
      const affected = await bookingsAffectedBy(t, bid(req), before, after);
      if (affected.some((a) => !a.incomplete) && !d.confirm) return { conflict: conflictDetails(affected) };
      for (const day of d.days) {
        const s = after.schedule.get(day.weekday)!;
        await t.query(`INSERT INTO barber_schedule (barber_id, weekday, is_working, start_min, end_min, break_start_min, break_end_min) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (barber_id, weekday) DO UPDATE SET is_working=EXCLUDED.is_working, start_min=EXCLUDED.start_min, end_min=EXCLUDED.end_min, break_start_min=EXCLUDED.break_start_min, break_end_min=EXCLUDED.break_end_min`,
          [bid(req), day.weekday, s.is_working, s.start_min, s.end_min, s.break_start_min, s.break_end_min]);
      }
      const diff = scheduleDiff(before, after);
      if (diff) {
        await t.query('INSERT INTO availability_changes (barber_id, kind, note, created_at) VALUES ($1,$2,$3,$4)', [bid(req), 'HOURS', diff.summary, isoNow()]);
        if (affected.length) await notifyAffected(t, await barberIdentity(t, req), affected, diff.summary);
      }
      return { notified: affected.filter((a) => !a.incomplete).length };
    });
    if ('conflict' in out && out.conflict) throw new AppError(409, 'AVAILABILITY_CONFLICT', `This change affects ${out.conflict.count} upcoming booking${out.conflict.count === 1 ? '' : 's'}. We will tell those customers. Nothing is cancelled. Confirm to go on.`, out.conflict);
    res.json({ ok: true, notified_bookings: (out as any).notified ?? 0 }); // existing bookings are never touched by schedule edits
  }));
  barberR.post('/days-off', wrap(async (req, res) => {
    const d = parse(V.dayOffSchema, req.body);
    if (!isValidDate(d.date)) throw badRequest('Write the date as YYYY-MM-DD.');
    if (d.date < lagosDate()) throw badRequest('That date is in the past.');
    const out = await db.tx(async (t) => {
      await t.query('SELECT id FROM barbers WHERE id=$1 FOR UPDATE', [bid(req)]);
      const before = await loadAvailState(t, bid(req));
      if (before.offDates.has(d.date)) throw conflict('DUPLICATE', 'That day is already marked off.');
      const after: AvailState = { schedule: before.schedule, offDates: new Set([...before.offDates, d.date]) };
      const affected = await bookingsAffectedBy(t, bid(req), before, after, d.date);
      if (affected.some((a) => !a.incomplete) && !d.confirm) return { conflict: conflictDetails(affected) };
      await t.query('INSERT INTO days_off (barber_id, date, reason) VALUES ($1,$2,$3)', [bid(req), d.date, d.reason ?? null]);
      if (affected.length) await notifyAffected(t, await barberIdentity(t, req), affected, `closed on ${fmtDay(d.date)}${d.reason ? ` (${d.reason})` : ''}`);
      return { notified: affected.filter((a) => !a.incomplete).length };
    });
    if ('conflict' in out && out.conflict) throw new AppError(409, 'AVAILABILITY_CONFLICT', `This day off affects ${out.conflict.count} upcoming booking${out.conflict.count === 1 ? '' : 's'}. We will tell those customers. Nothing is cancelled. Confirm to go on.`, out.conflict);
    res.status(201).json({ ok: true, existing_bookings_that_day: (out as any).notified ?? 0, notified_bookings: (out as any).notified ?? 0 });
  }));
  barberR.delete('/photo', wrap(async (req, res) => {
    await db.tx(async (t) => { await t.query('DELETE FROM barber_photos WHERE barber_id=$1', [bid(req)]); await t.query('UPDATE barbers SET photo_url=NULL WHERE id=$1', [bid(req)]); });
    res.json({ ok: true });
  }));
  barberR.delete('/days-off/:id', wrap(async (req, res) => {
    const r = await db.query('DELETE FROM days_off WHERE id=$1 AND barber_id=$2', [Number(req.params.id) || 0, bid(req)]);
    if (!r.rowCount) throw notFound('We could not find that day off.');
    res.json({ ok: true });
  }));
  barberR.post('/services', wrap(async (req, res) => {
    const d = parse(V.serviceSchema, req.body);
    const r = await db.tx(async (t) => {
      const s = await getSettings(t);
      if (s.catalog_limits_enabled) {
        await t.query('SELECT id FROM barbers WHERE id=$1 FOR UPDATE', [bid(req)]);
        const active = (await t.one<{ c: number }>('SELECT COUNT(*)::int c FROM services WHERE barber_id=$1 AND active', [bid(req)])).c;
        if (active >= s.default_service_limit) throw new AppError(409, 'SERVICE_LIMIT_REACHED', `This barber has reached the ${s.default_service_limit}-service limit.`);
      }
      return t.one<{ id: number }>('INSERT INTO services (barber_id, name, price_kobo, duration_min, active, created_at) VALUES ($1,$2,$3,$4,TRUE,$5) RETURNING id', [bid(req), d.name, Math.round(d.price_naira * 100), d.duration_min, isoNow()]);
    });
    res.status(201).json({ id: r.id });
  }));
  barberR.put('/services/:id', wrap(async (req, res) => {
    const d = parse(V.serviceSchema, req.body);
    // Only affects future bookings: existing bookings hold their own snapshot of name/price/duration.
    const r = await db.query('UPDATE services SET name=$1, price_kobo=$2, duration_min=$3 WHERE id=$4 AND barber_id=$5 AND active', [d.name, Math.round(d.price_naira * 100), d.duration_min, Number(req.params.id) || 0, bid(req)]);
    if (!r.rowCount) throw notFound('We could not find that service.');
    res.json({ ok: true });
  }));
  barberR.delete('/services/:id', wrap(async (req, res) => {
    const r = await db.query('UPDATE services SET active=FALSE WHERE id=$1 AND barber_id=$2', [Number(req.params.id) || 0, bid(req)]); // soft delete keeps history
    if (!r.rowCount) throw notFound('We could not find that service.');
    res.json({ ok: true });
  }));

  barberR.get('/plans', wrap(async (req, res) => {
    const o = await barberPlanOverview(db, bid(req));
    const st = await refundStatesFor(db, o.purchases.map((p: any) => p.id));
    res.json({ ...o, purchases: o.purchases.map((p: any) => ({ ...p, ...refundView(st.get(p.id)) })) });
  }));
  barberR.post('/plan-purchases/:id/refund-request', wrap(async (req, res) => res.status(201).json(await requestPlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'BARBER', barberId: bid(req) }))));
  barberR.post('/plan-refunds/:id/accept', wrap(async (req, res) => res.json(await acceptPlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'BARBER', barberId: bid(req) }))));
  barberR.post('/plan-refunds/:id/decline', wrap(async (req, res) => res.json(await declinePlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'BARBER', barberId: bid(req) }, String(req.body?.reason || '').trim().slice(0, 300)))));
  barberR.post('/plan-refunds/:id/withdraw', wrap(async (req, res) => res.json(await withdrawPlanBalanceRefund(db, Number(req.params.id) || 0, { userId: req.user!.id, role: 'BARBER', barberId: bid(req) }))));
  barberR.post('/plans', wrap(async (req, res) => {
    const id = await db.tx((t) => savePlan(t, bid(req), null, parse(planSchema, req.body)));
    res.status(201).json({ id });
  }));
  barberR.put('/plans/:id', wrap(async (req, res) => {
    await db.tx((t) => savePlan(t, bid(req), Number(req.params.id) || 0, parse(planSchema, req.body)));
    res.json({ ok: true });
  }));
  barberR.delete('/plans/:id', wrap(async (req, res) => {
    // Stops NEW sales only; customers who already bought keep their sessions until the plan ends.
    const r = await db.query('UPDATE plans SET active=FALSE WHERE id=$1 AND barber_id=$2 AND active', [Number(req.params.id) || 0, bid(req)]);
    if (!r.rowCount) throw notFound('We could not find that plan.');
    res.json({ ok: true });
  }));

  barberR.get('/today', wrap(async (req, res) => {
    const date = lagosDate();
    const q = await orderedQueue(db, bid(req), date);
    const memo = newMemo();
    const dec = (b: BookingRow) => decorate(db, b, { forBarber: true, queue: q, memo, taken });
    const serving = q.find((b) => b.status === 'IN_SERVICE');
    const rest = q.filter((b) => b.status !== 'IN_SERVICE');
    // Barbers never see unpaid Pay-now holds or their expired/abandoned ("Incomplete") leftovers - those are customer-side only.
    const doneRows = await db.many<BookingRow>(`SELECT * FROM bookings WHERE barber_id=$1 AND date=$2 AND status IN ('COMPLETED','NO_SHOW','NOT_SERVED','CANCELLED') AND ${barberVisible()} ORDER BY start_min`, [bid(req), date]);
    const completed = doneRows.filter((b) => b.status === 'COMPLETED');
    const taken = await commissionTakenMap(db, [...q, ...doneRows].map((b) => b.id));
    res.json({
      date, now: clock.now().toISOString(),
      now_serving: serving ? await dec(serving) : null,
      next: rest[0] ? await dec(rest[0]) : null,
      waiting: await Promise.all(rest.slice(1).map(async (b) => ({ ...(await dec(b)), arrived: b.status === 'ARRIVED' }))),
      pending_payment: [],   // kept for API compatibility: unpaid holds are intentionally never shown to barbers
      done: await Promise.all(doneRows.map(dec)),
      stats: { completed: completed.length, earned_kobo: completed.reduce((a, b) => a + b.price_kobo, 0), remaining: q.length },
    });
  }));
  barberR.get('/bookings', wrap(async (req, res) => {
    const date = String(req.query.date || '');
    const rows = (date && isValidDate(date)
      ? await db.many<BookingRow>(`SELECT * FROM bookings WHERE barber_id=$1 AND date=$2 AND ${barberVisible()} ORDER BY start_min`, [bid(req), date])
      : await db.many<BookingRow>(`SELECT * FROM bookings WHERE barber_id=$1 AND date>=$2 AND ${barberVisible()} ORDER BY date, start_min LIMIT 200`, [bid(req), lagosDate()]));
    const memo = newMemo();
    const taken = await commissionTakenMap(db, rows.map((b) => b.id));
    res.json({ bookings: await Promise.all(rows.map((b) => decorate(db, b, { forBarber: true, memo, taken }))) });
  }));
  const ownedBarberBooking = async (req: Request) => {
    const id = Number(req.params.id);
    const b = Number.isInteger(id) ? await getBooking(db, id) : undefined;
    if (!b || b.barber_id !== bid(req) || isIncomplete(b)) throw notFound('We could not find that booking.');
    return b;
  };
  barberR.get('/bookings/:id', wrap(async (req, res) => {
    const b = await ownedBarberBooking(req);
    const rows = await db.many<any>(`SELECT a.id, a.action, a.actor_role, a.details, a.created_at, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.booking_id=$1 ORDER BY a.id`, [b.id]);
    res.json({ booking: await decorate(db, b, { forBarber: true }), timeline: barberTimeline(rows) });
  }));
  barberR.post('/bookings/:id/:action', wrap(async (req, res) => {
    const action = req.params.action as BarberAction;
    const allowed = ['mark-present', 'start', 'complete', 'record-payment', 'no-show', 'skip', 'wait', 'not-served'];
    if (!allowed.includes(action)) throw notFound('We do not know that action.');
    const b = await barberAction(db, req.user!.id, bid(req), Number(req.params.id) || 0, action, req.body);
    res.json({ booking: await decorate(db, b, { forBarber: true }) });
  }));

  barberR.get('/customers', wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = await db.many(`
      SELECT u.id, u.name, u.phone, u.avatar_url,
        COUNT(*) FILTER (WHERE b.status='COMPLETED')::int AS total_visits,
        MAX(b.date) FILTER (WHERE b.status='COMPLETED') AS last_visit,
        COUNT(*)::int AS total_bookings
      FROM bookings b JOIN users u ON u.id=b.customer_id
      WHERE b.barber_id=$1 AND ${barberVisible('b')}
      GROUP BY u.id ORDER BY MAX(b.date) FILTER (WHERE b.status='COMPLETED') DESC NULLS LAST, u.name`, [bid(req)]);
    const filtered = q ? rows.filter((r) => `${r.name} ${r.phone ?? ''}`.toLowerCase().includes(q)) : rows;
    res.json({ customers: filtered });
  }));
  barberR.get('/customers/:id', wrap(async (req, res) => {
    const cid = Number(req.params.id);
    const has = Number.isInteger(cid) ? await db.maybeOne(`SELECT 1 FROM bookings WHERE barber_id=$1 AND customer_id=$2 AND ${barberVisible()} LIMIT 1`, [bid(req), cid]) : undefined;
    if (!has) throw notFound('We could not find that customer.'); // barbers only see their own customers
    const u = await db.one('SELECT id, name, phone, avatar_url, created_at FROM users WHERE id=$1', [cid]);
    const contact = phoneLinks(u.phone);
    const hist = await db.many<BookingRow>(`SELECT * FROM bookings WHERE barber_id=$1 AND customer_id=$2 AND ${barberVisible()} ORDER BY date DESC, start_min DESC`, [bid(req), cid]);
    const completed = hist.filter((h) => h.status === 'COMPLETED');
    const taken = await commissionTakenMap(db, hist.map((h) => h.id));
    res.json({
      customer: { ...u, whatsapp_url: contact?.whatsapp ?? null, total_visits: completed.length, last_visit: completed[0]?.date ?? null, no_shows: hist.filter((h) => h.status === 'NO_SHOW').length, total_spent_kobo: completed.reduce((a, b) => a + b.price_kobo, 0) },
      insights: await getCustomerInsights(db, bid(req), cid),
      bookings: await Promise.all(hist.map((b) => decorate(db, b, { forBarber: true, memo: newMemo(), taken }))),
    });
  }));
  registerSmart(api, barberR, db, wrap, (b, o) => decorate(db, b, o), limits);
  registerShareLinks(api, barberR, db, wrap, limits, profileFor);
  api.use('/barber', barberR);

  app.use('/api', api);
  app.use('/api', (_req, _res, next) => next(notFound('We could not find that page.')));

  // A barber's private share link. The page itself is the SPA; the code travels in the URL fragment so it is not sent on to other sites.
  app.get('/b/:code', (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Robots-Tag', 'noindex, nofollow'); res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, /^(?:[A-Z0-9]{7}|[a-f0-9]{12,32})$/.test(req.params.code) ? `/#/b/${req.params.code}` : '/');
  });

  // Static frontend: on Vercel the CDN serves /public directly (express.static is ignored there); locally / in Docker Express serves it.
  // Caching rules (same as vercel.json): the page shell, every .html page and the service worker are always revalidated; app files are cached 5 min and refreshed in the background.
  if (!config.isVercel) app.use(express.static(config.publicDir, {
    extensions: ['html'], maxAge: config.isProd ? '5m' : 0, index: 'index.html',
    setHeaders: (res, file) => {
      const name = basename(file);
      if (name === 'admin.html') {
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; worker-src 'self' blob: data:; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
      }
      if (name === 'sw.js') { res.setHeader('Cache-Control', 'no-cache, max-age=0, must-revalidate'); res.setHeader('Service-Worker-Allowed', '/'); }
      else if (name.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache, max-age=0, must-revalidate');
      else if (config.isProd && (/^(?!admin|sw\.js$|mock-checkout).+\.(?:js|css)$/.test(name) || name === 'favicon.svg')) res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=86400');
    },
  }));

  // Sentry captures unexpected server errors here (after every route, before the response handler). It passes the error on unchanged.
  setupExpressErrorHandler(app);
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      if (err.status >= 500) logger.error('app_error', { rid: (_req as any).rid, path: _req.path, code: err.code, status: err.status, detail: err.details ?? null });
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: publicDetails(err.details) } });
    }
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'We could not read that request. Try again.' } });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'That request is too big. Send less.' } });
    logger.error('unhandled_error', { rid: (_req as any).rid, path: _req.path, err: String(err?.message || err), code: err?.code, stack: config.isProd ? undefined : String(err?.stack || '').split('\n').slice(0, 5).join(' | ') });
    // Serverless: wait (briefly) for the error report to leave before the response, so the function does not freeze with it still queued.
    flush(2000).finally(() => res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } }));
  });
  return app;
}

/** Keys that only server code reads (gateway responses, internal flags) never go to the browser. */
function publicDetails(d: unknown): unknown {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return d;
  return Object.fromEntries(Object.entries(d as Record<string, unknown>).filter(([k]) => !/^(gateway_|test_mode$)/.test(k)));
}

function fmtScheduleRow(r: any) {
  return {
    weekday: r.weekday, is_working: !!r.is_working, start: minToHhmm(r.start_min), end: minToHhmm(r.end_min),
    break_start: r.break_start_min != null ? minToHhmm(r.break_start_min) : null,
    break_end: r.break_end_min != null ? minToHhmm(r.break_end_min) : null,
  };
}

const MAX_PHOTO_BYTES = 300 * 1024;
/** Detect the real image type from magic bytes (never trust the client's claim). */
function sniffImage(b: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
