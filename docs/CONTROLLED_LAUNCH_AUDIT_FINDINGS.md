# TrimSlot controlled-launch audit findings

**Audit date:** 11 December 2026  
**Scope:** Read-only production configuration/database inspection, QA branch CI, Vercel preview configuration, PostHog project health.  
**Safety:** No production settings, schema, data, credentials, or deployments were changed by this audit. The QA branch remains unmerged.

## Verified positives

- QA CI passed: dependency audit, TypeScript type-check, PostgreSQL regression tests, and production build.
- Latest QA preview deployment reached `READY`.
- Vercel preview protection is enabled with SSO for non-custom deployment domains; customer custom domains remain outside that protection.
- All inspected public database tables have RLS enabled; the read-only check found no public table with RLS disabled.
- Production migration ledger contains migrations 001 through 033, including receipt verification, Auth identity mapping, RLS restrictions, admin sessions, refund ledger and payout reserve migrations.
- No barber fee overrides were found in the current production database.

## Release blockers

### 1. Production is not configured for Stage 1

The live `platform_settings` row currently reports:

| Setting | Current value | Stage 1 requirement |
|---|---:|---|
| Online payments | ON | OFF |
| Pay on arrival | ON | ON |
| Plans | ON | OFF |
| Credits | ON | Confirm policy; keep disabled if Stage 1 excludes plan/credit use |
| Maintenance mode | OFF | OFF |
| Plan approval required | ON | ON, but does not disable customer purchases by itself |
| TrimSlot charge percent | 0.8% | 0% |
| TrimSlot flat charge | ₦5 | ₦0 |
| TrimSlot minimum charge | ₦10 | ₦0 |
| Commission ledger | Enabled | No charge should accrue while the charge is zero |

The server enforces the online-payment, pay-on-arrival, plans and credits feature flags. Turning `feature_plans` or `feature_credits` OFF would also block existing entitlements, so those flags should not be switched off as a shortcut. Read-only counts found 4 active plan purchases, 6 active approved plans and 4 available session credits. Stage 1 can block new plan purchases by switching online payments OFF while preserving existing plan/credit use. A separate plan-purchase flag will be needed for Stage 2, when online booking payments return but plan purchases must remain off. The global charge is also non-zero. No settings were changed.

The active fee implementation calculates pay-on-arrival commission from the TrimSlot charge. There are currently no per-barber fee overrides, so setting the global charge to zero would remove that charge basis for the inspected barbers. One accrued commission ledger row totals ₦14.50; preserve it rather than clearing it. There are 3 initiated online payment rows, all older than 24 hours, and none created in the last 24 hours; reconcile their references/status before switching off online payment initialization. Stage 1 settings still require an explicitly approved admin change and a post-change read-back.

### 2. Supabase Auth is not migrated

- Production application users: 6.
- Application users linked to `auth.users`: 0.
- Supabase Auth users: 0.
- Active rows in `admin_auth_users`: 0.
- The identity-mapping migration exists in production, but the application token verifier appears only in its helper module and unit tests; it is not referenced by the live authentication flow.

Treat Supabase Auth as **not implemented**, not as complete. Preserve existing application user IDs and password hashes. Build and test a migration/reset path in an isolated environment before any production identity changes.

### 3. QA preview cannot support end-to-end testing yet

The QA branch has no branch-specific Vercel environment variables. The shared Preview target currently exposes Sentry, PostHog and the app base URL, but not the database, JWT, Paystack, admin, cron or email configuration needed for realistic server-side flows.

Do not copy Production secrets into Preview or point Preview at the live database. A free, isolated database/test environment is still required. Until then, use CI/local isolated PostgreSQL tests and static/source-level checks; do not claim that live customer/barber/admin journeys have passed.

### 4. Monitoring delivery is not yet proven

- Sentry browser and backend SDK setup is present, with request/user-data scrubbing and separate preview/production environments.
- Sentry DSN is configured for Preview and Production on Vercel, but no controlled test event has been verified.
- PostHog project health currently reports zero active, non-dismissed health issues.
- PostHog project settings still have autocapture opted in and session recording opted in. The current Production `main` branch does not disable either option, and `public/app.js` sends each signed-in user's name and email as PostHog person properties. Treat this as a live privacy risk until corrected and verified.
- The QA branch browser bootstrap disables autocapture and session recording and ignores `identify` calls. These safeguards are not live on Production because the PR is still unmerged.
- No real user/session recording test should be run before the privacy configuration is reconciled.

## Next actions, in order

1. Keep the PR in draft; do not merge or deploy to Production.
2. Obtain approval for the Stage 1 production settings change, then apply and read back the exact flags and zero-charge settings through the admin path.
3. Identify an existing free isolated Supabase test project or obtain approval to restore the paused free project only after confirming no charge. Do not create paid branches or compute.
4. Wire Supabase Auth into the application in the QA branch, preserving legacy user identity and preparing password resets where hashes cannot be migrated.
5. Verify Sentry and PostHog delivery with controlled synthetic events in the isolated Preview/test environment.
6. Run customer, barber and admin human/device/network tests using the workbook; only then consider Stage 1 release sign-off.

## Evidence limitations

- CI passing proves the automated test suite and build passed; it does not prove real-device, live email, live payment, or production authentication journeys.
- The QA preview is a successful build/deployment, not a successful end-to-end application test.
- No production changes were made during this audit.
