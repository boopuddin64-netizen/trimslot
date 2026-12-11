/* Browser-wide PostHog client. It is initialized once from the server's public runtime configuration. */
'use strict';
(function () {
  const methods = 'capture identify reset register unregister getFeatureFlag isFeatureEnabled onFeatureFlags'.split(' ');
  const posthog = window.posthog = window.posthog || [];
  methods.forEach((method) => {
    if (!posthog[method]) posthog[method] = function () {
      const args = Array.from(arguments);
      // Keep identity pseudonymous. Never send a person's name, email or phone to product analytics.
      // Do not send stable user identifiers or person properties until a reviewed identity policy exists.
      if (method === 'identify') return;
      posthog.push([method].concat(args));
    };
  });

  fetch('/api/config', { credentials: 'same-origin' })
    .then((response) => response.ok ? response.json() : null)
    .then((config) => {
      const settings = config && config.posthog;
      if (!settings) {
        if (config && config.posthog_environment !== 'production') {
          const variable = 'POSTHOG_KEY / POSTHOG_HOST';
          setTimeout(() => { throw new Error(variable + ' is required for PostHog event delivery.'); }, 0);
        }
        return;
      }
      posthog._i = [[settings.key, {
        api_host: settings.host,
        defaults: '2026-08-30',
        // Collect product events, but do not automatically capture clicks/forms or record screens
        // until a consent and masking review has been completed.
        autocapture: false,
        disable_session_recording: true,
        capture_pageview: true,
        capture_pageleave: true,
        capture_exceptions: {
          capture_unhandled_errors: true,
          capture_unhandled_rejections: true,
          capture_console_errors: false
        }
      }]];
      const script = document.createElement('script');
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.src = settings.host.replace('.i.posthog.com', '-assets.i.posthog.com') + '/static/array.js';
      document.head.appendChild(script);
    })
    .catch(() => {});
}());
