# TrimSlot Integration Setup Register

**Purpose:** Track the services required for TrimSlot to run and the exact setup/verification needed before the first owner-led operating test.

**Scope:** Stage 1 pilot. Pay on arrival only; no online charges or new paid plan purchases. Preserve existing customer/barber records and existing entitlements. Sentry and PostHog are monitoring integrations and are not counted as core operating services.

## 1. Current Vercel configuration snapshot

Read from Vercel project `trimslot` on 11 December 2026. Only variable names, target environments and whether values are non-empty were inspected; no secret values are included here.

| Area | Environment variable(s) | Current finding | Required action |
|---|---|---|---|
| Database | `DATABASE_URL` | Production variable exists but is empty | Add the active Supabase transaction-pooler URI (port 6543) |
| Application auth | `JWT_SECRET` | Production variable exists but is empty | Set a new random 32-byte+ secret; do not reuse another app's secret |
| Public URL | `APP_BASE_URL` | Production and Preview variables exist but are empty | Set `https://www.trimslot.com.ng`; set a separate preview URL only after a safe QA environment is provisioned |
| Payment runtime | `PAYSTACK_SECRET_KEY` | Production variable exists but is empty | Add a Paystack **test** secret for controlled integration verification; keep live charges disabled in Stage 1 |
| Webhook body | `NODEJS_HELPERS` | Production variable exists but is empty | Set to `0`; also present in `vercel.json` build.env |
| Background jobs | `CRON_SECRET` | Production variable exists but is empty | Generate a unique secret (at least 16 chars); configure cron-job.org header |
| Email verification | `EMAIL_VERIFICATION_REQUIRED` | Production is `true` | Keep enabled only after Resend sends a real verification email successfully |
| Email provider | `RESEND_API_KEY` | Production variable exists but is empty | Add a domain-restricted Resend API key |
| Email sender | `MAIL_FROM` | Production value is configured | Current configured sender is `Trimslot <notifications@mail.trimslot.com.ng>`; confirm the domain remains verified and standardise the display name to `TrimSlot` when updating the sender |
| Web Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Production variables exist but are empty | Generate one VAPID key pair; keep private key secret; set subject to the production HTTPS URL or a monitored mailto address |
| Admin access | `ADMIN_KEY` | Production variable exists but is empty | **Required for production boot and admin access.** Set a separate random admin key; do not reuse the cron secret |
| Monitoring | `SENTRY_DSN`, `POSTHOG_KEY`, `POSTHOG_HOST` | Configured for Production and Preview | Already integrated; retain and verify privacy settings separately |

**Important:** The current Vercel snapshot reports empty values for `DATABASE_URL`, `JWT_SECRET`, `PAYSTACK_SECRET_KEY` and `ADMIN_KEY`. These are production boot requirements, so Production boot cannot be considered verified. The explicit `APP_BASE_URL` value is also empty; the app can fall back to Vercel's system production URL, but the correct customer-facing URL is `https://www.trimslot.com.ng`, so set it explicitly to avoid callback/origin mismatch. Do not start owner testing against this configuration until the required values are populated and a new deployment passes the health check.

The QA branch has no branch-specific Preview secrets. Do not copy production database credentials, JWT secrets or live payment credentials into Preview. A genuinely isolated test database and test credentials are required before using Preview for end-to-end testing.

## 2. Core integrations and setup instructions

### A. Supabase PostgreSQL — required
- Project: active TrimSlot Supabase project; confirm it is the intended project before using its credentials.
- Vercel variable: `DATABASE_URL`.
- Connection: Supabase **Transaction pooler**, port `6543`; do not use the direct database host for Vercel serverless.
- Also recommended: `DATABASE_SSL_CA` containing the Supabase CA certificate, if certificate verification is enabled.
- Verify: `/healthz?deep=1` returns database status `ok`; run read-only checks for expected migrations and tables.
- Safety: no schema migration, reset, seed or destructive SQL as part of integration setup. Back up before any future migration.

### B. Vercel — required
- Project: `trimslot`; configured function region in `vercel.json` is `lhr1`.
- Verified production domains: `www.trimslot.com.ng` and `trimslot.com.ng` (apex redirects to `www`). Set `APP_BASE_URL=https://www.trimslot.com.ng`.
- Set required variables in the correct environment and redeploy after changes.
- Verify: deployment is Ready; `/healthz?deep=1` reports app and database healthy; HTTPS and security headers are present.
- Preview must use an isolated database and test-only credentials. Do not point Preview at Production.

### C. Paystack — runtime dependency; transactions disabled in Stage 1
- Vercel variable: `PAYSTACK_SECRET_KEY`; use test mode for integration verification.
- Test webhook: `https://<production-host>/api/payments/webhook` configured in Paystack Test Webhook URL.
- Set `NODEJS_HELPERS=0` for raw-body HMAC verification.
- Verify webhook delivery and signature handling using a Paystack test event/test transaction only.
- Stage 1 release control: no customer online checkout, no real charge, no plan purchase. Keep live key out of Preview and do not switch to live mode.
- Barber subaccounts are only required when online settlements are formally enabled in a later stage.

### D. Resend — required while email verification is enabled
- Vercel variables: `RESEND_API_KEY`, `MAIL_FROM`.
- Sender: `TrimSlot <notifications@mail.trimslot.com.ng>`.
- Verify the sending domain `mail.trimslot.com.ng` in Resend and confirm SPF/DKIM records; publish a DMARC policy appropriate to the domain.
- Current production flag is `EMAIL_VERIFICATION_REQUIRED=true`, while the API key is empty. This blocks customer first-booking verification emails. Barber email verification is also required by the app's onboarding flow, so new barbers cannot complete verification until Resend is working.
- Verify: send a real test message to an owner-controlled inbox; confirm delivery, sender identity, OTP validity/expiry and resend/attempt limits. Do not disable verification merely to bypass a failed mail integration.

### E. Web Push — optional for first operating test
- Vercel variables: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
- Generate with `npx web-push generate-vapid-keys`; keep the private key secret.
- Verify: subscribe an installed supported browser/PWA and receive a test notification.
- iOS: user must add the site to Home Screen and enable notifications from the installed app. In-app notifications must remain usable if push is unavailable.

### F. cron-job.org — required for timely scheduled processing
- Endpoint: `GET https://<production-host>/api/cron/sweep`.
- Schedule: every 1 minute.
- Header: `Authorization: Bearer <CRON_SECRET>`.
- Verify: job history shows HTTP 200 and the admin cron heartbeat updates. A 401 indicates an incorrect header; a 503 indicates missing/unset `CRON_SECRET).
- Vercel Hobby cron in `vercel.json` is daily only; it does not replace the one-minute external job.
- Do not put the secret in the URL or job name.

### G. Backups and restore — required operational control
- Supabase Free does not provide managed downloadable backups/PITR according to the repository deployment guide.
- Establish a scheduled `pg_dump) export from the active database using a secure machine/runner, then copy encrypted backup files off-platform.
- Retain dated backups and document who can access them.
- Before first owner testing: make one backup and confirm it is non-empty and readable. Before production migrations: take another backup.
- A restore rehearsal must use a separate disposable database, never the live production database.

## 3. Not required for Stage 1
- WhatsApp Business API: current WhatsApp links are user-initiated links, not automated WhatsApp messaging. Add the API only if automated outbound WhatsApp is explicitly approved.
- SMS gateway: not required while email verification and in-app notifications are operational.
- Supabase Auth migration: current app authentication uses its own JWT flow. Do not migrate auth as part of this integration setup.
- External object storage: not required for the current app's URL-based barber images.

## 4. Completion gates

- [ ] Required Production environment variables are populated (values must never be pasted into this document).
- [ ] Production health check reports app and database healthy.
- [ ] Resend test email delivered successfully while email verification is enabled.
- [ ] Paystack test webhook verified; no live payment path enabled for Stage 1.
- [ ] cron-job.org returns HTTP 200 every minute and heartbeat advances.
- [ ] Web Push test delivered, or push is formally marked optional for the first owner test.
- [ ] Database backup exported, stored off-platform and checked for readability.
- [ ] Preview isolation confirmed; no Production secrets or data are exposed to QA.
- [ ] Security review confirms no secret values in source control, logs or client-side responses.

## 5. Source references
- Repository `.env.example`
- Repository `DEPLOY.md`, sections 1–9, Paystack setup, Backups & restore, Free-tier limits & risks
- Repository `vercel.json`
- Repository `README.md`, Paystack, Notifications and production-mode sections

**Status:** Working register. The environment snapshot is read-only and must be refreshed after any Vercel configuration changes.
