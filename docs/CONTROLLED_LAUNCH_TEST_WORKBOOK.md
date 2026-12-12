# TrimSlot Controlled Launch — Human QA Workbook

**Status:** Draft for review  
**Release:** Stage 1 — Pay on arrival only; ₦0 TrimSlot booking charge; no online payments; no paid plan purchases.  
**Environment:** Isolated QA/preview first. Do not use production data or live credentials.  
**Timezone/currency:** Africa/Lagos (WAT), NGN.

## 1. Non-negotiable Stage 1 rules

- Customer booking payment method is Pay on arrival only.
- TrimSlot booking fee/platform charge is ₦0.
- Paystack initialization, checkout, charge, split settlement and refund calls must not be possible in Stage 1.
- Barber plan purchase and paid subscription checkout must not be possible in Stage 1.
- These restrictions must be enforced by the server, not just by hiding UI buttons.
- Existing barber service prices may remain visible, but must be clearly distinguished from any TrimSlot charge.
- A booking is not successful until the server confirms it. Offline UI must never display a false success.
- Stage 2 and Stage 3 must require separate release approval; the one-month observation period does not automatically enable them.

## 2. Test session record

| Field | Record |
|---|---|
| Test run ID | |
| Tester / observer | |
| Date/time (WAT) | |
| Environment / URL | |
| Deployment commit SHA | |
| Role / synthetic account alias | |
| Device model / OS | |
| Browser / version | |
| Screen size / orientation | |
| Network condition | |
| Result (Pass/Fail/Blocked/Not run) | |
| Evidence links | |

**Severity:** S0 Critical = data exposure, account takeover, privilege escalation, unauthorized money movement or data corruption. S1 High = core login/booking/queue/admin unavailable, duplicate booking/action or payment-lock bypass. S2 Medium = important workflow impaired but workaround exists. S3 Low = cosmetic/minor usability issue.

**Defect record:** ID, date/time WAT, environment, role, safe account alias, device/browser, exact steps, expected/actual result, frequency, screenshot/video, sanitized console/network evidence, Sentry issue, PostHog event/session reference (if permitted), severity, owner, workaround, fix PR/deployment, retest and closure date. Never attach passwords, OTPs, cookies, access tokens, bank details or unredacted customer data.

## 3. Pre-test safety checks

| ID | Action | Expected result | Result/evidence |
|---|---|---|---|
| PRE-01 | Confirm URL is isolated QA/preview, not live customer domain. | QA banner and correct environment. | |
| PRE-02 | Confirm Supabase project reference and deployment SHA. | Match approved test environment and candidate. | |
| PRE-03 | Inspect test data. | Synthetic fixtures only; no copied production PII. | |
| PRE-04 | Inspect payment credentials. | Absent or test-only; no live payment possible. | |
| PRE-05 | Inspect email/SMS/WhatsApp destinations. | Controlled test sinks/test accounts. | |
| PRE-06 | Record backup/restore point and rollback owner. | Recovery plan available before release. | |
| PRE-07 | Verify server-side Stage 1 flags and guards. | Pay on arrival, ₦0 TrimSlot charge, no online pay, no plan purchase. | |
| PRE-08 | Confirm no production migration or destructive SQL is part of QA. | Production records and credentials untouched. | |

## 4. Customer suite

| ID | Test action | Expected result | Result/evidence |
|---|---|---|---|
| CUS-001 | Open homepage in fresh session. | Correct branding, clear purpose/actions, no broken assets/placeholders. | |
| CUS-002 | Navigate home, login, signup, barber profile, booking and account. | Consistent navigation; back/forward does not break state. | |
| CUS-003 | Open barber share link directly and from WhatsApp. | Correct barber profile; canonical domain; code preserved. | |
| CUS-004 | Open invalid/unknown share code. | Helpful not-found state; no internal error details. | |
| CUS-005 | Refresh every major screen. | Safe restoration; no duplicate booking. | |
| CUS-006 | Use browser back/forward during booking. | State restored safely or reset with clear explanation. | |
| CUS-007 | Zoom to 200% / increase text size. | Readable; controls reachable; no critical clipping. | |
| CUS-008 | First-time user books without coaching. | Understands Add Your Barber and booking path; observer records confusion. | |
| CUS-009 | Register with valid details. | One account created; clear success. | |
| CUS-010 | Submit empty form / invalid email / malformed phone. | Inline validation; server also rejects invalid input. | |
| CUS-011 | Register with duplicate email or phone. | Safe duplicate handling; no unintended second account. | |
| CUS-012 | Use weak/mismatched password. | Rejected with useful guidance; password not logged. | |
| CUS-013 | Login with valid credentials. | Correct customer session and landing page. | |
| CUS-014 | Login with wrong password / repeated failures. | Safe generic error and rate limiting; no account enumeration. | |
| CUS-015 | Sign out, then browser-back to protected page. | No protected data remains visible. | |
| CUS-016 | Expire session or sign out in another tab. | Server rejects stale session; user reauthenticates. | |
| CUS-017 | Password recovery if enabled. | Expiring, single-use recovery; no token leakage. | |
| CUS-018 | Change profile fields and reload. | Valid changes persist; ownership enforced. | |
| CUS-019 | Add barber using valid 7-character share code. | Correct barber linked only after explicit Add Your Barber action. | |
| CUS-020 | Add same barber twice. | No duplicate relationship; booking history preserved. | |
| CUS-021 | Add second barber. | Both relationships shown and distinguishable. | |
| CUS-022 | Paste code with spaces/case variations. | Normalization works; field is not unexpectedly wiped. | |
| CUS-023 | Paste short/long/invalid code. | Helpful validation; no crash or field loss. | |
| CUS-024 | Open profile without pressing Add Your Barber. | No silent link if explicit add is required. | |
| CUS-025 | Unlink and re-add barber if supported. | History retained; consequences clear; no duplicate history. | |
| CUS-026 | Add disabled/unverified barber. | Booking unavailable; no private admin details leaked. | |
| CUS-027 | View services, prices, durations and availability. | Data matches barber settings; NGN and duration clear. | |
| CUS-028 | Select each service and change selection. | Correct price/duration snapshot and slot recalculation. | |
| CUS-029 | Choose past date, closed day, break or outside hours. | Unavailable times cannot be booked. | |
| CUS-030 | Choose slot where service would exceed closing time. | Rejected; full service must fit. | |
| CUS-031 | Test booking-window earliest/latest boundary. | Server enforces configured window. | |
| CUS-032 | Two customers book same barber/time concurrently. | At most one succeeds; other receives clear conflict. | |
| CUS-033 | Complete Pay on arrival booking. | One booking created; due-to-barber-on-arrival wording is clear. | |
| CUS-034 | Inspect summary, confirmation, receipt and email. | TrimSlot charge is ₦0; no hidden fee or online checkout. | |
| CUS-035 | Attempt online payment in UI. | Option unavailable with clear Stage 1 explanation. | |
| CUS-036 | Call payment initialization endpoint directly. | Server rejects; no Paystack transaction created. | |
| CUS-037 | Submit crafted request with online method/non-zero fee. | Server ignores/rejects client financial values. | |
| CUS-038 | Double-tap booking confirmation or retry after delay. | One booking only; safe idempotency. | |
| CUS-039 | Disconnect immediately after booking submit, then reconnect. | User can reconcile outcome; retry cannot duplicate. | |
| CUS-040 | Cancel/reschedule within and outside policy. | Correct policy; status and slot availability consistent. | |
| CUS-041 | Change booking ID to another customer's ID. | 404/403; no other customer data. | |
| CUS-042 | Mark arrival for valid booking. | One valid transition; WAT timestamp correct. | |
| CUS-043 | Mark arrival for cancelled/too-early booking. | Invalid transition rejected. | |
| CUS-044 | View queue while barber starts/skips/completes others. | Position and status update from server accurately. | |
| CUS-045 | Receive confirmation/reminder/cancellation/status notification. | Correct recipient and content; no other customer's data. | |
| CUS-046 | Block email/push notifications. | Booking remains usable; in-app status is authoritative. | |
| CUS-047 | Open old notification after booking changes. | Current status shown; stale action rejected. | |
| CUS-048 | Complete flow on small iPhone Safari and Android Chrome. | Responsive layout; no hidden primary actions. | |
| CUS-049 | Rotate device, use landscape and keyboard. | Forms/modals remain usable; no state loss. | |
| CUS-050 | Keyboard-only and screen-reader pass on critical flow. | Logical focus, labels and announced validation. | |
| CUS-051 | Test slow 3G, latency, packet loss and airplane mode. | Loading/retry/offline states; no false success or duplicate writes. | |
| CUS-052 | Install/open PWA and update service worker if supported. | Fresh assets; stale cache cannot restore disabled payment UI. | |

## 5. Barber suite

| ID | Test action | Expected result | Result/evidence |
|---|---|---|---|
| BAR-001 | Register barber with valid details. | Pending/unverified until required approval. | |
| BAR-002 | Duplicate email/phone signup. | Safe duplicate handling; no duplicate profile. | |
| BAR-003 | Verify with valid OTP/email code. | Single-use code accepted; server changes status. | |
| BAR-004 | Use wrong, expired, reused OTP or exceed attempts. | Rejected/rate-limited; OTP never logged or tracked. | |
| BAR-005 | Refresh/open verification link on another device. | Safe single-use verification. | |
| BAR-006 | Unverified barber attempts public booking. | Not bookable before admin approval. | |
| BAR-007 | Barber attempts admin route/API. | Server denies access. | |
| BAR-008 | Change password and replay old session. | Session invalidation follows security policy. | |
| BAR-009 | Edit shop name, location, contact and profile. | Validated and consistently rendered. | |
| BAR-010 | Copy share code/link. | Approved 7-character code; canonical TrimSlot URL; exact same code across profile and customer add flow. | |
| BAR-011 | Open link from WhatsApp/SMS/another browser. | Correct public barber profile opens. | |
| BAR-012 | Change shop name. | Existing code stable unless approved regeneration feature. | |
| BAR-013 | Modify another barber ID/code. | Server denies cross-account action. | |
| BAR-014 | Upload avatar/profile image if supported. | Valid file/size; safe crop; no script upload. | |
| BAR-015 | Save oversized/script-like profile text. | Validation and output escaping prevent XSS/layout breakage. | |
| BAR-016 | Create/edit/deactivate service. | Correct customer-facing catalogue; historical booking snapshots unchanged. | |
| BAR-017 | Enter zero/negative/extreme price or invalid duration. | Server rejects invalid values. | |
| BAR-018 | Create duplicate service names. | Clear distinction or prevention. | |
| BAR-019 | Set working hours, break and closed days. | Customer availability matches WAT schedule. | |
| BAR-020 | Change schedule with existing bookings. | Existing confirmed bookings not silently removed/moved. | |
| BAR-021 | Rapidly toggle availability/save. | No stale overwrite or duplicate write. | |
| BAR-022 | View today's and upcoming bookings. | Own bookings only; correct ordering/timezone. | |
| BAR-023 | Open booking details. | Only necessary customer information visible. | |
| BAR-024 | Mark arrival/present. | Valid transition once; audit event recorded. | |
| BAR-025 | Start service. | Valid next booking only; queue updates atomically. | |
| BAR-026 | Complete service. | Required conditions enforced; idempotent. | |
| BAR-027 | Record cash/transfer received for pay-on-arrival booking. | Correct amount/method; no TrimSlot online charge. | |
| BAR-028 | Complete without required conditions. | Server rejects and explains. | |
| BAR-029 | Use Wait/Skip. | Queue order correct; no missing/duplicate customer. | |
| BAR-030 | Double-click or retry Start/Complete/Skip. | One transition and one audit event. | |
| BAR-031 | Two barber devices operate same queue. | Server state authoritative; conflicts handled. | |
| BAR-032 | Alter price/customer ID/status in request. | Server uses trusted booking snapshot and ownership checks. | |
| BAR-033 | Cancel/no-show or act on completed booking. | Only permitted transitions; invalid actions rejected. | |
| BAR-034 | Open plan page. | Stage 1 purchase restrictions clear; no checkout. | |
| BAR-035 | Call plan checkout endpoint directly. | Server rejects; no Paystack transaction/debit. | |
| BAR-036 | Alter plan balance/entitlement in browser. | Server denies unauthorized change. | |
| BAR-037 | View cash records/receipts. | Cash/transfer distinguished from online settlement; receipt not implying TrimSlot collected. | |
| BAR-038 | Receive new booking/cancellation alerts. | Correct barber only; current status. | |
| BAR-039 | Disable notifications/email. | Dashboard remains usable; fallback visible. | |
| BAR-040 | Test iOS/Android, background/resume, refresh and offline queue actions. | Fresh server state on resume; offline actions never falsely confirmed. | |

## 6. Administrator suite

| ID | Test action | Expected result | Result/evidence |
|---|---|---|---|
| ADM-001 | Open admin page without session. | Access denied; no admin data rendered. | |
| ADM-002 | Sign in with valid admin credentials and required PIN/second factor. | Admin session and audit event. | |
| ADM-003 | Wrong password/PIN and repeated attempts. | Rate limit; safe generic error. | |
| ADM-004 | Call admin API unauthenticated. | 401/403; no data/mutation. | |
| ADM-005 | Use customer/barber cookie against admin API. | Denied server-side. | |
| ADM-006 | Change role/admin ID/resource ID in request. | No IDOR or privilege escalation. | |
| ADM-007 | Sign out/revoke then replay old session. | Revoked session rejected. | |
| ADM-008 | Search customers/barbers and filter verification. | Correct results; pagination; minimal sensitive fields. | |
| ADM-009 | Approve pending barber. | Authorized action; profile becomes bookable only after success. | |
| ADM-010 | Reject/suspend barber. | Reason/audit captured; historical records preserved. | |
| ADM-011 | Repeat approval/suspension. | Idempotent or safe conflict; no duplicate notifications. | |
| ADM-012 | Search bookings by date/status/barber. | Correct filters and WAT boundaries. | |
| ADM-013 | Open booking details. | Only authorized fields shown. | |
| ADM-014 | Attempt destructive deletion of user/barber/booking. | Blocked unless approved retention workflow; history preserved. | |
| ADM-015 | Export data if available. | Permission checked, minimal fields, audit event. | |
| ADM-016 | View payment settings. | Stage 1 pay-on-arrival and ₦0 TrimSlot charge clearly shown. | |
| ADM-017 | Attempt to enable online payment in Stage 1. | Locked or requires separate release approval. | |
| ADM-018 | Set non-zero booking fee/commission. | Server prevents unintended customer/platform charge. | |
| ADM-019 | Attempt plan purchase/activation. | No paid plan purchase or payment session. | |
| ADM-020 | Direct API call for online payment/plan purchase. | Server rejects every path, including stale client. | |
| ADM-021 | Inspect QA Paystack dashboard/ledger. | No live charge, split or settlement from Stage 1. | |
| ADM-022 | Save unrelated setting. | Only intended fields change; no 500/lost settings. | |
| ADM-023 | Submit invalid types/nulls/ranges/oversized payload. | Schema validation; no partial update. | |
| ADM-024 | Save settings concurrently from two sessions. | Conflict prevents accidental overwrite. | |
| ADM-025 | Review refund queue. | Accurate state; no refund initiated for uncollected online payment. | |
| ADM-026 | Attempt refund for unpaid/nonexistent/unrelated transaction. | Rejected; no external refund request. | |
| ADM-027 | Review plans/entitlements. | Read-only in Stage 1; no accidental activation/debit. | |
| ADM-028 | Review audit log. | Actor, time, action and target accurate; immutable to normal roles. | |
| ADM-029 | Customer/barber attempts audit endpoint. | Denied. | |
| ADM-030 | Trigger controlled test server exception. | Sanitized Sentry event with environment/release. | |
| ADM-031 | Trigger expected 4xx validation error. | Not misclassified as server crash unless intentionally configured. | |
| ADM-032 | Check health endpoint/deep health. | Correct status; no secrets or connection strings exposed. | |
| ADM-033 | Call cron endpoint with missing/wrong secret. | Denied; valid QA run isolated and audited. | |
| ADM-034 | Rehearse backup/restore in QA. | Restore procedure works and owner is documented. | |

## 7. Cross-role, API and data-integrity tests

| ID | Test action | Expected result | Result/evidence |
|---|---|---|---|
| X-001 | Customer reads another customer's booking by changing ID. | 404/403; no disclosure. | |
| X-002 | Barber reads another barber's bookings. | 404/403; no disclosure. | |
| X-003 | Customer calls barber/admin endpoint. | Server denies. | |
| X-004 | Barber calls customer/admin endpoint. | Server denies. | |
| X-005 | Replay old booking/cancel/payment request. | Idempotency and state machine prevent duplicate/invalid action. | |
| X-006 | Send missing/extra/wrong-type/null/oversized JSON. | Strict validation; no crash or mass assignment. | |
| X-007 | Submit HTML/script/SQL-like text in fields. | Escaping and parameterized queries prevent XSS/SQL injection. | |
| X-008 | Alter price, role, user IDs, status or timestamps in payload. | Server rejects/ignores untrusted values. | |
| X-009 | Test invalid Origin/CSRF/content type where relevant. | CSRF/CORS protections behave as designed. | |
| X-010 | Use expired/tampered/malformed auth cookie/JWT. | Authentication fails closed. | |
| X-011 | Concurrent booking, cancellation, schedule and queue operations. | Database invariants preserved. | |
| X-012 | Simulate DB unavailable/pool exhausted in QA. | Safe 5xx, no partial success, Sentry event and recovery. | |
| X-013 | Simulate function timeout/cold start/retry. | No duplicate write; clear retry response. | |
| X-014 | Test midnight WAT/UTC boundary. | Correct booking dates and reminders. | |
| X-015 | Send invalid webhook signature and duplicate webhook in QA only. | Invalid rejected; duplicate idempotent; no unauthorized state change. | |

## 8. Network and offline matrix

| Condition | Customer | Barber | Admin | Expected behaviour |
|---|---|---|---|---|
| Stable Wi-Fi | Signup/booking | Queue operation | Approve barber | Normal completion |
| Mobile 4G/5G | Add barber/booking | Queue refresh | Search | No layout/request failure |
| Slow 3G | Submit booking | Complete service | Save settings | Loading and safe timeout/retry |
| High latency | Confirm booking | Mark arrival | Approve | No duplicate writes |
| Packet loss | Booking/history | Queue update | Search | Recoverable error; server authoritative |
| Brief disconnect | Submit booking | Complete | Save | Reconcile before retry |
| Fully offline | Cached page | Cached queue | Cached page | No false success or sensitive stale mutation |
| Reconnect | Reopen booking | Refresh queue | Reload admin | State reconciles with server |
| Switch Wi-Fi/mobile | Complete flow | Live queue | Save form | No unexpected logout/data loss |
| Background/resume | Booking status | Queue | Admin list | Refresh stale data |

**Offline rule:** Never show booking/payment/approval/arrival/completion/settings success until the server confirms. If writes are queued, label them pending and make retries idempotent.

## 9. Device/browser coverage

| Device class | Browser | Required coverage |
|---|---|---|
| Small/older supported iPhone | Safari | Customer booking, barber queue, verification, PWA/cache |
| Recent iPhone | Safari | Primary flows, portrait/landscape, safe areas |
| Low/mid-range Android | Chrome | Primary flows, slow network, memory pressure |
| Recent Android | Chrome | Primary flows, notifications, install/PWA |
| Android | Samsung Internet if supported | Customer/barber critical journeys |
| Windows laptop | Chrome + Edge | Admin, customer, barber |
| macOS laptop | Safari + Chrome | Admin and customer |
| Tablet | Safari/Chrome | Responsive and touch controls |

Record exact model, OS/browser version, viewport, font scale, orientation, accessibility settings, battery/data saver and network. Physical device testing is required; emulation alone is insufficient.

## 10. UI/UX and human usability inspection

Inspect every page/modal for:
- Clear role, page title, primary action and next step.
- Consistent typography, spacing, colour, buttons, forms and icon meaning.
- Responsive layout without overlap, clipped text or horizontal scrolling.
- Persistent labels, correct keyboard/autofill and visible submit action.
- Loading, success, empty, error, offline and disabled states.
- Useful error copy; no raw stack traces, SQL errors or internal identifiers.
- Confirmations for destructive actions and clear undo/recovery where appropriate.
- Keyboard focus, contrast, screen-reader labels, reduced motion and 200% zoom.
- Clear barber identity, service price, appointment time, cancellation policy and payment arrangement.

### Human observation script
1. Give a task, not step-by-step instructions.
2. Ask participant to think aloud; do not coach.
3. Record hesitation, backtracking, mis-taps, errors and completion time.
4. Ask what they expect a control to do before tapping it.
5. Ask them to explain the payment arrangement in their own words.
6. Ask how they would get help after an error.
7. Never ask for passwords, OTPs or payment credentials.

**Customer tasks:** Register; Add Your Barber; book; locate booking; cancel/reschedule; find support.  
**Barber tasks:** Register; verify; share profile; configure services/hours; find booking; mark arrival; manage queue; record pay-on-arrival.  
**Admin tasks:** Secure login; verify barber; locate booking; inspect issue; find audit history; confirm Stage 1 payment restrictions.

## 11. Sentry monitoring acceptance

- [ ] Correct TrimSlot project and DSN.
- [ ] Backend SDK initializes before application modules.
- [ ] Browser SDK is separately configured if browser errors are in scope.
- [ ] Production and preview environments are distinct.
- [ ] Release/commit SHA attached.
- [ ] Controlled synthetic backend exception appears.
- [ ] Controlled browser exception appears if frontend SDK exists.
- [ ] Source maps resolve privately; not publicly exposed.
- [ ] Alerts route to a named support/engineering owner.
- [ ] Passwords, OTPs, tokens, cookies, email, phone, bank/payment data and request bodies are scrubbed.
- [ ] Expected 4xx errors do not flood critical alerts.
- [ ] Issue grouping, ownership and severity policy defined.

**Pass condition:** Controlled backend event verified with release/environment and no sensitive payload. Browser monitoring remains unverified until its own test event is observed.

## 12. PostHog analytics acceptance

- [ ] Correct TrimSlot project and EU ingestion host.
- [ ] Browser SDK loads only on intended hosts/environments.
- [ ] Test page view and defined product events.
- [ ] Distinguish customer, barber and admin journeys without collecting direct identifiers unnecessarily.
- [ ] Do not send email, phone, full name, password, OTP, payment details, bank details or message contents as event/person properties.
- [ ] Mask form fields; exclude sensitive admin/security/payment screens from replay unless explicitly approved and safely masked.
- [ ] Consent/privacy notice reviewed for session recording.
- [ ] Preview/test traffic clearly separated from production.
- [ ] Verify live events; no duplicates after refresh/retry.
- [ ] Funnel: landing → signup/login → Add Your Barber → barber profile → service → slot → booking confirmation.
- [ ] Barber funnel: signup → verification → approval → profile/services → first booking → queue completion.
- [ ] Admin funnel: login → review → approval/operation.
- [ ] Dashboards/alerts for failed booking, auth failures, abandoned journeys, API errors and unexpected payment attempts.

**Pass condition:** Test browser events arrive, environment is tagged and payload inspection confirms no sensitive data.

## 13. Supabase Auth migration acceptance

Prior inspection found application user rows and auth_user_id linkage fields but no Supabase Auth users. Treat Auth migration as **not verified / not complete** until proven.

- [ ] Map current application users to Auth identities in isolated QA.
- [ ] Determine whether current password hashes can be safely migrated; do not assume compatibility.
- [ ] If not compatible, design secure reset/invitation flow.
- [ ] Preserve app user IDs, roles, barber/customer links, bookings and audit history.
- [ ] Enforce role authorization server-side; never trust client-editable metadata.
- [ ] Verify email confirmation, password recovery, refresh, logout and revocation.
- [ ] Verify admin Auth plus additional PIN/second factor policy.
- [ ] Test duplicate email/phone, account linking and orphan recovery.
- [ ] Verify RLS and service-role key isolation.
- [ ] Test rollback/reconciliation before production.
- [ ] No production Auth migration without backup, reviewed plan and explicit approval.

## 14. Vercel protection acceptance

- [ ] Production custom domain remains public for customers.
- [ ] Preview deployments require approved access.
- [ ] Non-custom deployment URLs do not expose unprotected production build.
- [ ] Admin routes still require app-level authentication.
- [ ] Deployment permissions restricted to approved maintainers.
- [ ] Production secrets not exposed to untrusted preview/fork builds.
- [ ] Preview uses isolated database and test credentials.
- [ ] Source maps protected.
- [ ] Git deployment policy prevents unapproved production branch deploy.
- [ ] Rollback to last known-good deployment rehearsed.
- [ ] Record deployment SHA, migration state and feature flags.

## 15. Support and incident response

Every complaint must become a tracked ticket with unique ID. Intake can include in-app support, approved support email, WhatsApp support and internal tester reports. Do not rely on a chat message as the only record.

**Ticket fields:** ID; received time WAT; reporter role and safe account reference; reply permission/contact channel; device/browser/app version; booking reference only if needed; impact/description; reproduction steps; redacted evidence; Sentry issue; PostHog event/session reference where permitted; severity; owner; next update; workaround; fix release; retest and closure.

| Severity | Example | Acknowledgement target during staffed hours | Handling |
|---|---|---|---|
| S0 Critical | Data leak, account takeover, money movement | Immediately; target 15 minutes | Contain affected path, preserve evidence, incident lead/security review |
| S1 High | Cannot login/book; duplicate booking; admin down | Within 1 staffed hour | Immediate triage, workaround and hotfix plan |
| S2 Medium | Important workflow impaired with workaround | Within 1 business day | Schedule fix and communicate workaround |
| S3 Low | Cosmetic/minor inconvenience | Within 2 business days | Backlog and planned release |

These are proposed internal targets, not a 24/7 service promise. Define staffed hours and named on-call owner before public launch.

**Incident workflow:** intake → ticket ID → acknowledge → reproduce in QA → severity/impact → contain via flag/disable path → fix on reviewed branch with regression test → preview deploy → retest → release approval → incremental deploy → monitor → reporter verification → close.

## 16. Stage 1 release gate

Do not open Stage 1 to general users until all are true:

- [ ] Customer, barber and admin critical journeys pass on at least one iPhone, one Android and desktop admin.
- [ ] No open S0/S1 defects.
- [ ] Online payment initialization rejected server-side.
- [ ] Paid plan purchase rejected server-side.
- [ ] TrimSlot booking charge is ₦0 in UI, API, booking record and receipt.
- [ ] No live Paystack charge/split/settlement can occur.
- [ ] Booking concurrency and duplicate-submit tests pass.
- [ ] Role isolation and admin authorization tests pass.
- [ ] Sentry backend test event verified; browser monitoring status documented.
- [ ] PostHog test events verified; sensitive fields masked.
- [ ] Support intake, incident owner and response process active.
- [ ] Backup/restore and rollback rehearsed.
- [ ] Privacy/monitoring notice reviewed.
- [ ] Release owner signs off with SHA and test evidence.

## 17. One-month observation and later-stage gates

Weekly metrics: new customers/barbers; barber verification; Add Your Barber success/failure; booking funnel and abandonment; bookings/cancellations/reschedules; queue completion; auth failures; API 4xx/5xx and latency; Sentry issue trend; support tickets by role/severity/root cause/time-to-resolution; device/browser/network patterns; rejected online payment/plan purchase attempts (should be zero successful).

Do not enable Stage 2 automatically after one month. Review usage, defects, support capacity and finance readiness first.

### QA Stage 2 — Paystack test-key purchase and charge testing
- [ ] Run only in an isolated QA environment with a separate test database and test accounts.
- [ ] Configure Paystack test keys only; verify that no live key is available to this environment.
- [ ] Test online booking checkout initialization, customer confirmation, test charges, callback, webhook signature, server-side verification, duplicate/replayed webhooks, timeouts, failures, amount/currency mismatches and idempotency.
- [ ] Test paid plan purchase, checkout, activation, entitlement/session balance, expiry and failed/abandoned purchase.
- [ ] Verify receipts, notifications, payment records and test-mode ledger calculations.
- [ ] Do not test refunds or settlement with the test key. These test transactions do not represent real-money refund or settlement evidence.
- [ ] Record test references and reconcile the results against the Paystack test dashboard.
- [ ] No production feature flag or production payment setting is changed by this QA stage.

### QA Stage 3 — separately approved live-key refund and settlement testing
- [ ] Begin only after Stage 2 passes and the owner explicitly approves the live-key test.
- [ ] Use a restricted live-test environment, named testers and controlled real transaction amounts.
- [ ] Confirm the real charge and recipient allocation before proceeding to any refund or settlement test.
- [ ] Test actual refunds and settlement/split reconciliation against Paystack records, TrimSlot payment records, barber/platform ledgers and receipts.
- [ ] Stop immediately on any unexpected amount, fee, recipient, duplicate debit, refund state or settlement discrepancy.
- [ ] Record evidence and reconcile every real-money movement.
- [ ] Do not expose live keys to ordinary QA/preview environments or enable general customer online payments as a side effect.

### Production Stage 1 — initial deployment restriction
- [ ] Pay-on-arrival only.
- [ ] Online booking payments OFF.
- [ ] New paid plan purchases OFF.
- [ ] No live Paystack charges, refunds or settlements initiated by normal customers.
- [ ] Preserve existing customer/barber records and already-owned plan/credit entitlements.
- [ ] Keep the payment and plan feature controls disabled until a separate production release is reviewed and explicitly approved.

### Later production stages — incremental enablement
- [ ] Review Stage 1 stability, support capacity, incidents and financial reconciliation.
- [ ] Approve online booking payments independently from paid plan purchases.
- [ ] Enable only the specific feature approved for that release; keep all other payment features disabled.
- [ ] Use a reviewed deployment, verified rollback path and post-release monitoring.
- [ ] Do not automatically promote QA test-key or live-key test results into a production feature enablement decision.

## 18. Final sign-off

| Role | Tester | Critical tests passed | Open S0/S1 | Sign-off |
|---|---|---:|---:|---|
| Customer | | | | |
| Barber | | | | |
| Administrator | | | | |
| Security/infrastructure | | | | |
| Support owner | | | | |
| Release owner | | | | |

**Decision:** GO / NO-GO  
**Approved SHA:**  
**Date/time WAT:**  
**Known limitations communicated:**  
**Rollback owner/procedure:**  
