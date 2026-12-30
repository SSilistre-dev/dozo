import { RelayHttpError } from "./dozo-relay-host-types.js";
import { cancelResponseBody } from "./primitives/http-response.js";
import { parseRetryAfter } from "./primitives/retry-policy.js";

// The relay's HTTP calls and the error text the computer's relay end reports (dozo-relay-host.ts).

export async function relayHttp(
  deps: { fetch?: typeof fetch },
  relay: string,
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await (deps.fetch ?? fetch)(`${relay}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    cancelResponseBody(response);
    throw new RelayHttpError(response.status, parseRetryAfter(response.headers.get("retry-after")));
  }
  return response;
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
