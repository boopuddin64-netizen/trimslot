import * as Sentry from '@sentry/node';

/**
 * Backend error monitoring. Initialise before Express, pg and application modules are imported
 * (api/index.ts and src/index.ts import this file first).
 *
 * Errors only: no tracing, profiling, logs, breadcrumbs, request bodies, headers, cookies, query strings or user data.
 * Monitoring is active only when SENTRY_DSN is a well-formed DSN. A missing or bad DSN never stops the server.
 */

const rawDsn = process.env.SENTRY_DSN?.trim() || undefined;
const DSN_PATTERN = /^https:\/\/[^@\s/]+@[^\s/]+\/\d+$/;
const dsn = rawDsn && DSN_PATTERN.test(rawDsn) ? rawDsn : undefined;
if (rawDsn && !dsn) console.warn('sentry_disabled: SENTRY_DSN is not a valid DSN; backend error monitoring is off.');

/** Patterns that must never leave the server, applied to every free-text field we keep (messages, exception values, transaction names). */
const REDACTIONS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[redacted-jwt]'],
  [/\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]+/g, '[redacted-paystack-key]'],
  [/\bsec_[A-Za-z0-9]+/g, '[redacted-secret]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]'],
  [/(?:\+?\d[\d\s()-]{7,}\d)/g, '[redacted-number]'],
  [/\b(password|passwd|otp|token|secret|signature|authorization|cookie|account_number|bank_code)(["']?\s*[:=]\s*)[^\s,;&"']+/gi, '$1$2[redacted]'],
];

export function scrubText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  return out;
}

/**
 * Report only genuine server faults. Client errors (4xx) and deliberate application answers (AppError with a status and a code,
 * e.g. 503 "online payments are disabled") are expected outcomes, not bugs. Everything else, including database and runtime errors, is reported.
 */
export function shouldCapture(err: unknown): boolean {
  const e = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
  const status = typeof e?.status === 'number' ? e.status : typeof e?.statusCode === 'number' ? e.statusCode : undefined;
  if (status !== undefined && status < 500) return false;
  if (status !== undefined && typeof e?.code === 'string') return false;
  return true;
}

Sentry.init({
  dsn,
  enabled: Boolean(dsn),
  environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
  release: process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT_SHA || undefined,
  sendDefaultPii: false,
  dataCollection: {
    userInfo: false,
    httpBodies: [],
  },
  maxBreadcrumbs: 0,
  integrations: [Sentry.expressIntegration({ shouldHandleError: shouldCapture })],
  beforeBreadcrumb: () => null,
  beforeSend(event) {
    if (event.request) {
      // Never send credentials, cookies, customer payloads, or query-string values.
      delete event.request.headers;
      delete event.request.cookies;
      delete event.request.data;
      delete event.request.query_string;
      delete event.request.env;
      if (event.request.url) {
        try {
          const url = new URL(event.request.url);
          url.search = '';
          url.hash = '';
          event.request.url = url.toString();
        } catch {
          event.request.url = event.request.url.split(/[?#]/, 1)[0];
        }
      }
    }
    // Only the event fields needed for debugging survive: no user, extra data, breadcrumbs or arbitrary contexts.
    delete event.user;
    delete event.extra;
    delete event.breadcrumbs;
    if (event.contexts) {
      event.contexts = {
        ...(event.contexts.runtime ? { runtime: event.contexts.runtime } : {}),
        ...(event.contexts.os ? { os: event.contexts.os } : {}),
      };
    }
    if (event.message) event.message = scrubText(event.message);
    if (event.logentry?.message) event.logentry.message = scrubText(event.logentry.message);
    if (event.transaction) event.transaction = scrubText(event.transaction);
    for (const ex of event.exception?.values ?? []) {
      if (ex.value) ex.value = scrubText(ex.value);
      // Local variables can hold customer or payment values: keep frame names and locations only.
      for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
    }
    return event;
  },
});

export { Sentry };
