import * as Sentry from '@sentry/node';

const dsn = process.env.SENTRY_DSN;

/**
 * Initialise before Express, pg, and application modules are imported.
 * Error-only configuration: no tracing, profiling, logs, or request bodies.
 */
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
  integrations: [Sentry.expressIntegration()],
  beforeSend(event) {
    if (event.request) {
      // Never send credentials, cookies, customer payloads, or query-string values.
      delete event.request.headers;
      delete event.request.cookies;
      delete event.request.data;
      delete event.request.query_string;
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
    // Do not attach local variables or arbitrary contexts that may contain customer/payment data.
    delete event.user;
    return event;
  },
});

export { Sentry };
