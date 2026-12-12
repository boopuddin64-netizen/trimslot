# TrimSlot — First Owner Operating Test

**Purpose:** Let the owner run TrimSlot through normal customer, barber and admin operations after integrations are configured. This is an operating walkthrough, not a defect-discovery checklist.

**Release profile:** Initial production Stage 1 — pay on arrival only, ₦0 TrimSlot charge, online payments OFF and no new paid plan purchases. This restriction applies to deployment, not the separate QA payment-integration stages below. Existing customer/barber records and already-owned plan/credit entitlements must remain intact.

**Environment:** Use an isolated QA deployment with its own test database and test credentials. Do not use Production customer accounts or real payment credentials for this run.

## Before starting

- [ ] QA deployment is Ready and its URL is recorded.
- [ ] QA uses an isolated database; it cannot read or write Production data.
- [ ] App health check reports healthy database connectivity.
- [ ] Owner/admin access works.
- [ ] One test barber is approved and has services, prices and working hours configured.
- [ ] One test customer account is available.
- [ ] Email verification works if enabled for this environment.
- [ ] Pay-on-arrival is the only available booking payment method; TrimSlot charge is ₦0.
- [ ] No live Paystack key or real payment route is available in this test environment.

## Journey 1 — Barber onboarding and setup

1. Open the QA site and create a new account using the **barber** role.
2. Enter the barber's name, email, phone number, shop name and required profile details.
3. Complete the email code check when prompted.
4. Open the barber workspace and confirm the account shows that admin review is pending.
5. Add the shop location/details, services, prices, durations and working hours.
6. Open the barber's **Share** area and display the share link, 7-character code and QR code.
7. Give the admin the test barber account details for approval.

**Expected operating result**
- The barber profile is saved and the barber can manage their own profile and service setup.
- The shop is not customer-bookable before admin approval.
- The barber has a share link/QR code that can be copied or scanned.
- The code is 7 characters: the first three derived from the shop name and four generated characters.

## Journey 2 — Admin approves the barber

1. Open /admin.html on the same QA deployment.
2. Sign in with the QA admin key.
3. Open **Barbers** and locate the pending test barber.
4. Review the barber's submitted details.
5. Approve the barber.
6. Open the audit log and confirm the approval action is recorded.

**Expected operating result**
- The barber's status changes to verified/approved.
- The barber's share link becomes active.
- The barber can now be added by customers and used for bookings.
- The approval appears in the admin audit history.

## Journey 3 — Customer adds their own barber

1. Open a separate browser/profile and create or sign in to the test customer account.
2. Open the barber's shared link (/b/ followed by the 7-character code) or scan the barber's QR code.
3. Review the barber profile, service list, prices and available information.
4. Select **Add Barber**.
5. Open **My Barbers** and confirm the barber appears there.
6. Refresh the page and confirm the barber remains in the customer's list.
7. Open the barber from **My Barbers**.

**Expected operating result**
- The customer is connected to that specific barber through the shared link.
- The barber appears in **My Barbers** only after the customer chooses **Add Barber**.
- Opening a link without choosing **Add Barber** does not silently add the barber.
- The customer can open the barber profile and proceed to booking.

## Journey 4 — Customer makes a pay-on-arrival booking

1. From the added barber's profile, choose a service.
2. Select a date and an available time slot.
3. Review the service name, duration, price and booking summary.
4. Select **Pay on arrival**.
5. Confirm the booking.
6. Open **Bookings** and the booking details.

**Expected operating result**
- The booking is confirmed by the server and appears in the customer's booking list.
- The customer sees the selected barber, service, appointment date/time and correct service price.
- Payment is shown as due at the shop; the customer is not sent to Paystack.
- No TrimSlot booking charge is added in Stage 1.
- The selected time is no longer offered to another customer for the same barber.
- The customer can reopen the booking details after refreshing or signing in again.

## Journey 5 — Barber operates the appointment

1. Sign in as the test barber in a separate browser/profile.
2. Open **Today** and locate the customer's booking.
3. Confirm the appointment appears in the correct date/time order.
4. On the appointment day, have the customer use **I'm Here** / check-in from the booking page.
5. Confirm the barber sees the customer in the queue as present/arrived.
6. Start the service.
7. Record the pay-on-arrival method (cash or transfer) and amount received.
8. Complete the service.

**Expected operating result**
- The barber sees the confirmed booking in the correct queue.
- Customer check-in updates the queue state.
- The barber can start the service and record the offline payment.
- The barber can complete the booking after the required payment record is entered.
- The booking moves to completed and both sides can see the updated status/history.
- The booking's activity timeline records the key actions.

## Journey 6 — Customer history and barber reconnection

1. Sign back in as the customer.
2. Open **Bookings** and locate the completed appointment.
3. Confirm the barber, service, date/time and price remain visible.
4. Remove the barber from **My Barbers**.
5. Confirm the barber is no longer shown in the active list.
6. Open the same barber's current share link and choose **Add Barber** again.
7. Open the customer's booking history.

**Expected operating result**
- Removing a barber hides the connection from **My Barbers**.
- Re-adding the same barber does not erase or duplicate the previous booking.
- The customer can reconnect with the same barber and retain the historical record.

## Journey 7 — Admin oversight

1. Sign in to /admin.html.
2. Open the customer and barber records and confirm the test accounts are present.
3. Open the booking list and locate the test appointment.
4. Review its status, payment method and activity/audit history.
5. Open the platform controls and confirm the Stage 1 settings for the QA environment.
6. Confirm the admin can see operational alerts and the cron heartbeat, where configured.

**Expected operating result**
- Admin can locate the test customer, barber and booking.
- The booking history and audit trail match the customer/barber actions.
- Stage 1 controls remain in force.
- Admin actions require the expected authorization and are recorded.

## Journey 8 — Notifications and scheduled processing

1. Trigger a normal booking-related notification during the journeys above.
2. Open the in-app notification centre for the customer and barber.
3. If Web Push is configured, enable it on a supported installed browser and trigger one test notification.
4. Open the cron-job.org job history and inspect the most recent sweep result.
5. Check the admin cron heartbeat.

**Expected operating result**
- In-app notifications appear for the intended account and link to the relevant booking or notification page.
- Push notifications are delivered when VAPID is configured; otherwise in-app notifications continue to work.
- The scheduled sweep returns HTTP 200 and the heartbeat advances.

## Separate QA payment-integration stages (not part of the initial production release)

These stages run only in an isolated QA environment with test accounts and a separate test database. They do not authorize enabling online payments or paid plans in Production.

### QA payment stage A — Paystack test key
- [ ] Configure only the Paystack test secret/public keys in the isolated QA environment.
- [ ] Test booking checkout initialization, customer confirmation, charges, callbacks, webhook signature handling, server-side verification, duplicate/replayed webhooks, failed payments, timeouts and amount/currency mismatches.
- [ ] Test paid plan purchase, plan checkout, successful activation, failed/abandoned purchase and entitlement/balance updates.
- [ ] Confirm no live-money movement, live split settlement or real refund is expected or claimed.
- [ ] Do not run refund tests with the test key; test transactions are not real-money refund evidence.
- [ ] Record references and reconcile test-mode results in the QA evidence log.

### QA payment stage B — Paystack live key (separately approved)
- [ ] Keep this stage separate from test-key purchase/charge testing.
- [ ] Use explicitly approved, controlled real transactions and amounts.
- [ ] Test real refund handling and settlement/split reconciliation only when the owner authorizes the live-key test.
- [ ] Verify provider records, TrimSlot payment records, barber/platform ledger balances and receipts.
- [ ] Stop immediately on any unexpected amount, recipient, fee, duplicate debit or settlement discrepancy.
- [ ] Do not use live keys in ordinary QA or preview environments; restrict them to the controlled live-payment test environment.

### Initial Production Stage 1 — release restriction
- [ ] Pay-on-arrival only.
- [ ] Online booking payments disabled.
- [ ] Paid plan purchases disabled.
- [ ] No live Paystack charge, refund or settlement initiated.
- [ ] Any later enablement requires a separate reviewed release and explicit owner approval.

## Owner sign-off

| Item | Result | Notes |
|---|---|---|
| Barber onboarding and approval | Pass / Fail / Blocked | |
| Customer adds barber | Pass / Fail / Blocked | |
| Customer booking, pay on arrival | Pass / Fail / Blocked | |
| Barber queue and appointment completion | Pass / Fail / Blocked | |
| Customer booking history and reconnection | Pass / Fail / Blocked | |
| Admin oversight and audit history | Pass / Fail / Blocked | |
| Notifications and scheduled processing | Pass / Fail / Blocked | |
| Stage 1 restrictions remain active | Pass / Fail / Blocked | |

**Owner decision:** Ready for controlled pilot / Hold for correction.

Record only actual deviations from the expected operating result above. Do not change Production settings, credentials, schema or customer records during this test.
