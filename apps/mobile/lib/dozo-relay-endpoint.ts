import { t } from "@lingui/core/macro";
import { RELAY_MAX_REQUEST_BODY } from "@rakazo/contracts";
import {
  apiBaseWarning as directApiBaseWarning,
  displayApiHost as directApiHost,
} from "./api/endpoint";
import { embeddableScreenUrl as directScreenUrl } from "./computers/computer";
import { isRelayOrigin } from "./dozo-relay-connection";

/**
 * The endpoint helpers for screens that also see a paired computer. Only JavaScript's `fetch`
 * crosses the relay: what the system loads by itself (Android's background notification service,
 * a computer's live screen in a web view) cannot, so those say no here instead of failing later.
 */

export { normalizeApiBase, usesCustomApiBase } from "./api/endpoint";

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/** Whether the app's server is a paired computer. */
export function isRelayServer(url: string) {
  return isRelayOrigin(originOf(url));
}

// Each attachment travels in its own JSON request. Keep the largest whole MiB whose
// base64 fits with room for the name, chat target and nonce (24 MiB alone fills 32 MiB).
const MIB = 1024 * 1024;
const relayFileBytes = Math.floor(((RELAY_MAX_REQUEST_BODY - 1) * 3) / 4 / MIB) * MIB;

export function relayAttachmentMaxBytes(apiBase: string | undefined, serverBytes: number) {
  return apiBase && isRelayServer(apiBase) ? Math.min(serverBytes, relayFileBytes) : serverBytes;
}

export function displayApiHost(url: string) {
  return isRelayOrigin(originOf(url)) ? t`Your computer` : directApiHost(url);
}

/** Android's notification service calls the server itself, which a paired computer is not. */
export function apiBaseWarning(url: string): string | null {
  if (isRelayOrigin(originOf(url))) {
    return t`Background notifications need a direct connection to the server.`;
  }
  return directApiBaseWarning(url);
}

/** A computer's live screen loads in a web view, which cannot reach a paired computer. */
export function embeddableScreenUrl(url: string | null, apiBase: string): string | null {
  return isRelayOrigin(originOf(apiBase)) ? null : directScreenUrl(url, apiBase);
}
