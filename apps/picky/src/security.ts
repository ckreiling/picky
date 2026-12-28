import { Effect } from "effect";
import { type Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const SECURITY_HEADERS = {
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: https://i.discogs.com",
    "connect-src 'self'",
    // The video player, and only after the listener asks for it.
    "frame-src https://www.youtube-nocookie.com",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/**
 * Whether another website sent this request through the visitor's browser.
 *
 * Picky has no login of its own, so a page elsewhere must not be able to vote
 * or start the agent. Browsers state where a request comes from; tools such as
 * curl and the CLI send neither header and are let through.
 */
export const isCrossOrigin = (headers: Headers.Headers): boolean => {
  const site = headers["sec-fetch-site"];
  if (site !== undefined) return site !== "same-origin" && site !== "none";
  const { host, origin } = headers;
  if (origin === undefined) return false;
  return !URL.canParse(origin) || new URL(origin).host !== host;
};

/** A link from another site may open the page itself. It may do nothing else. */
const isPageVisit = ({ headers, method }: HttpServerRequest.HttpServerRequest) =>
  method === "GET" && headers["sec-fetch-mode"] === "navigate" && headers["sec-fetch-dest"] === "document";

export const SecurityLayer = HttpRouter.middleware(
  (handler) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const refused = isCrossOrigin(request.headers) && !isPageVisit(request);
      const response = refused
        ? HttpServerResponse.text("Cross-origin requests are not allowed", { status: 403 })
        : yield* handler;
      return HttpServerResponse.setHeaders(response, SECURITY_HEADERS);
    }),
  { global: true },
);
