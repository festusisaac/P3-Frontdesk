import './load-env';
import * as Sentry from '@sentry/node';

/** Must be imported before anything else in main.ts / worker.ts so Sentry can instrument modules. */
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0.1,
  });
}
