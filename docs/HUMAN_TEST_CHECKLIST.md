# TrimSlot — Human Testing Checklist

**Version:** 1.0  
**Purpose:** Record real customer, barber, admin and payment-flow testing. This document contains no credentials or secret values.

## Test rules
- Use only the test accounts and environment approved by the owner.
- Do not use real customer data or real payment details during Paystack test-mode checks.
- Do not change admin settings, feature flags, secrets or production data.
- Record each result as **PASS**, **FAIL** or **BLOCKED**, with a short note and evidence reference.
- Stop and report immediately if the wrong barber/customer is linked, a duplicate booking or charge appears, or money/ledger values do not reconcile.

## 1. Readiness gate — before testers begin

Owner/technical lead confirms:
- [ ] Test URL and database are isolated from Production. The current Vercel Preview has no branch-specific database or Paystack test-key configuration; do not use it for payment testing until an isolated QA environment is configured.
- [ ] Paystack test key is used only for test-mode checks; live key is not present in the test environment.
- [ ] Email verification can send a real OTP to an owner-controlled inbox.
- [ ] Supabase is active and the app health check passes.
- [ ] Minute cron is returning HTTP 200.
- [ ] Test accounts exist for customer, barber and admin.
- [ ] Fee schedule and split are confirmed against the approved owner policy.
- [ ] No real refunds or settlements are included in test-key testing.

**Known configuration items to resolve before payment testing:** the current database settings show a platform charge of 0.8% + ₦5 (₦10 minimum), a processor-fee estimate of 1.5% + ₦100, and a fee allocation of 33.33% / 33.33% / 33.34%. These differ from the previously stated 2% + ₦40 fee rule and equal-third allocation. Confirm the intended meaning and approved values before judging payment totals. Do not change them during tester sessions.

## 2. Customer journey

- [ ] Register and sign in.
- [ ] Receive and enter the six-digit email verification code.
- [ ] Confirm invalid and expired codes are rejected.
- [ ] Open a barber's share link.
- [ ] Confirm the barber profile and services are visible before adding.
- [ ] Select **Add Barber** and confirm the barber appears in **My Barbers**.
- [ ] Confirm the customer can book only after adding the barber (or where existing booking history permits).
- [ ] Select a service, date and available time.
- [ ] Complete a pay-on-arrival booking.
- [ ] Confirm booking details, status and receipt are correct.
- [ ] Cancel or reschedule within the allowed policy; verify the updated status.
- [ ] Confirm the customer can find previous bookings and the correct barber history.

## 3. Barber journey

- [ ] Register and sign in.
- [ ] Complete email verification.
- [ ] Complete required profile/shop details.
- [ ] Add or update services, prices, durations and working hours.
- [ ] Confirm the share code is exactly **7 uppercase alphanumeric characters**.
- [ ] Share the barber link and open it as a customer.
- [ ] Confirm a customer must explicitly select **Add Barber**.
- [ ] View an incoming booking and confirm customer, service, time and payment option.
- [ ] Update booking/queue status through the normal workflow.
- [ ] Confirm pay-on-arrival booking is not shown as already paid.
- [ ] Confirm removing and re-adding a barber does not erase booking history.
- [ ] Regenerate a share code and confirm the old link no longer works.

## 4. Administrator journey

- [ ] Sign in through the admin route.
- [ ] Confirm unauthorized users cannot access admin functions.
- [ ] Review a barber and perform the approved verification/approval action in the test environment.
- [ ] Find a customer, barber and booking.
- [ ] Review booking/payment status and receipt.
- [ ] Review plan purchase/approval records during the test-key stage.
- [ ] Confirm important admin actions are recorded in the audit history.
- [ ] Read-only confirm the Stage 1 release configuration is pay-on-arrival only, with online payments and new paid plan purchases disabled. Do not change production settings during testing.

## 5. Paystack QA — Stage A: test key only

Use isolated QA accounts and the Paystack test key.

- [ ] Test an online booking checkout and successful test-mode payment.
- [ ] Confirm the app verifies the payment server-side before marking it paid.
- [ ] Test a failed, abandoned or timed-out checkout.
- [ ] Test duplicate submission and repeated webhook delivery; confirm no duplicate booking/payment.
- [ ] Confirm incorrect amount or currency is rejected and flagged for review.
- [ ] Confirm the receipt and payment record show the correct test transaction.
- [ ] Test a paid plan purchase and confirm activation/entitlement updates only once.
- [ ] Test a failed or abandoned plan purchase; confirm no entitlement is granted.
- [ ] Reconcile the test transaction with the Paystack test dashboard.

**Do not test refunds or settlements with the test key.** Test-mode activity is not evidence of a real-money refund or settlement.

## 6. Paystack QA — Stage B: live-key checks, separately approved

Do not start this stage until the owner explicitly authorizes it.

- [ ] Use a restricted live-test environment and an owner-approved real transaction amount.
- [ ] Confirm the charge, fee and intended recipient allocation before proceeding.
- [ ] Test an actual refund and verify it against the Paystack record and TrimSlot status.
- [ ] Test actual settlement/split allocation and reconcile Paystack, barber and platform records.
- [ ] Verify receipts, ledger entries and audit history.
- [ ] Stop immediately if an amount, fee, recipient or status is unexpected.

## 7. Initial Production Release — Stage 1

This is a release restriction, not the test-key payment stage.

- [ ] Pay-on-arrival is the only customer payment option.
- [ ] Online booking payments are disabled.
- [ ] New paid plan purchases are disabled.
- [ ] Server-side requests for online charges and paid plan purchases are rejected.
- [ ] No live Paystack charge, refund or settlement is initiated.
- [ ] Existing customer/barber records and already-owned entitlements remain intact.
- [ ] Any later online-payment or plan enablement has its own reviewed release and explicit owner approval.

## 8. Test result record

| Date/time (WAT) | Tester / role | Test section | Result (PASS/FAIL/BLOCKED) | Evidence / issue reference |
|---|---|---|---|---|
| | | | | |
| | | | | |
| | | | | |

**Overall decision:** GO / NO-GO  
**Open critical issues:**  
**Tester sign-off:**  
**Owner sign-off:**  
