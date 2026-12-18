// Sentry initialization for the Node.js runtime, loaded from
// `instrumentation.ts`'s `register()`.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
const environment =
  process.env.NEXT_PUBLIC_ENVIRONMENT === "production"
    ? "production"
    : "development";

// /api/auth/callback receives the WorkOS authorization code as a query
// parameter, and Sentry copies request URLs into events.
function redactAuthorizationCode<T extends Sentry.Event>(event: T): T {
  const redact = <V>(value: V): V =>
    (typeof value === "string"
      ? value.replace(/(^|[?&])code=[^&#]*/g, "$1code=[Filtered]")
      : value) as V;
  if (event.request) {
    event.request.url = redact(event.request.url);
    event.request.query_string = redact(event.request.query_string);
  }
  const traceData = event.contexts?.trace?.data;
  if (traceData) {
    for (const key of ["http.target", "http.url", "url.full", "url.query"]) {
      if (key in traceData) {
        traceData[key] = redact(traceData[key]);
      }
    }
  }
  return event;
}

Sentry.init({
  dsn: SENTRY_DSN,
  tracesSampleRate: 0.01,
  release: process.env.SENTRY_RELEASE,
  environment,
  beforeSend: redactAuthorizationCode,
  beforeSendTransaction: redactAuthorizationCode,
  integrations: [
    // Next.js creates the incoming request spans, so they stay disabled here.
    // The default status code filter also drops 3xx transactions, which hides
    // redirect-only routes like /api/auth/callback; keep dropping 401-404.
    Sentry.httpIntegration({
      disableIncomingRequestSpans: true,
      dropSpansForIncomingRequestStatusCodes: [[401, 404]],
    }),
    Sentry.requestDataIntegration({
      include: {
        cookies: false,
      },
    }),
  ],
});
