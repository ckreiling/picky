export type FetchLike = (input: URL, init: RequestInit) => Promise<Response>;

const CREDENTIAL_HEADERS = new Set(["authorization", "x-api-key", "api-key", "cookie"]);

/**
 * A fetch for the provider client that can only talk to the Sprite gateway.
 *
 * The gateway attaches the credential, so any the client adds is dropped, and
 * so are the headers that describe this machine. Redirects are refused because
 * they would carry the conversation somewhere else.
 */
export const gatewayFetch = (send: FetchLike): typeof fetch => {
  const guarded = (input: Request | URL | string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== "http://sprite.internal") {
      return Promise.reject(new TypeError("Inference is only allowed through the Sprite gateway"));
    }
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
    const dropped = [...headers.keys()].filter(
      (name) => CREDENTIAL_HEADERS.has(name) || name.startsWith("x-stainless-"),
    );
    for (const name of dropped) headers.delete(name);
    headers.set("user-agent", "picky/0.1");
    return send(url, { ...init, headers, redirect: "error" });
  };
  // Bun's fetch type asks for this. Connecting early would skip the check above.
  return Object.assign(guarded, { preconnect: () => undefined });
};
