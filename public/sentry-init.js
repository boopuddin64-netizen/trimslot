/* Browser error monitoring (Sentry). Errors only: no tracing, no session replay, no logs, no breadcrumbs, no user data.
 * The DSN is a public ingestion key (it can only send events). The SDK is pinned to an exact release and loaded from jsDelivr. */
import * as Sentry from 'https://cdn.jsdelivr.net/npm/@sentry/browser@11.14.0/+esm';

const DSN = 'https://9b4a399541031c7a8873f48ef6da8e97@o4512532503789568.ingest.de.sentry.io/4512536465178704';

/* Same redaction rules as the backend, applied to every free-text field we keep. */
const REDACTIONS = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[redacted-jwt]'],
  [/\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]+/g, '[redacted-paystack-key]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]'],
  [/(?:\+?\d[\d\s()-]{7,}\d)/g, '[redacted-number]'],
  [/\b(password|passwd|otp|token|secret|signature|authorization|cookie|account_number|bank_code)(["']?\s*[:=]\s*)[^\s,;&"']+/gi, '$1$2[redacted]'],
];
const scrub = (text) => REDACTIONS.reduce((t, [re, rep]) => t.replace(re, rep), String(text));

const hostname = window.location.hostname.toLowerCase();
const isLocal = ['localhost', '127.0.0.1'].includes(hostname);
const isProduction = [
  'trimslot.com.ng',
  'www.trimslot.com.ng',
  'trimslot-eight.vercel.app',
  'trimslot-boopuddin64-gmailcoms-projects.vercel.app',
  'trimslot-git-main-boopuddin64-gmailcoms-projects.vercel.app',
].includes(hostname);

Sentry.init({
  dsn: DSN,
  enabled: !isLocal,
  environment: isLocal ? 'development' : isProduction ? 'production' : 'preview',
  sendDefaultPii: false,
  maxBreadcrumbs: 0,
  beforeBreadcrumb: () => null,
  tracesSampleRate: 0,
  beforeSend(event) {
    if (event.request) {
      delete event.request.headers;
      delete event.request.cookies;
      delete event.request.data;
      delete event.request.query_string;
      if (event.request.url) event.request.url = event.request.url.split(/[?#]/, 1)[0];
    }
    delete event.user;
    delete event.extra;
    delete event.breadcrumbs;
    delete event.contexts;
    if (event.message) event.message = scrub(event.message);
    if (event.logentry?.message) event.logentry.message = scrub(event.logentry.message);
    if (event.transaction) event.transaction = scrub(event.transaction);
    for (const ex of event.exception?.values ?? []) {
      if (ex.value) ex.value = scrub(ex.value);
      for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
    }
    return event;
  },
});
