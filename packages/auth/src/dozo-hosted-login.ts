import type { BetterAuthPlugin } from "better-auth";
import { HOSTED_LOGIN_PATH, hostedLoginConfig } from "./dozo-hosted-login-config.js";
import type { HostedLoginDeps } from "./dozo-hosted-login-plugins.js";
import { issuerPlugin, verifierPlugin } from "./dozo-hosted-login-plugins.js";

/**
 * Sign-in to a local server with an account kept on the hosted server.
 *
 * The hosted server (`HOSTED_LOGIN_SIGNING_KEY` set) hands its signed-in user, once they agree, a
 * short-lived login token signed with Ed25519 and publishes the public key. A local server
 * (`HOSTED_LOGIN_ISSUER` set to the hosted server's origin) asks for one, checks it and signs its
 * own user in: the local account is found by the hosted account's id, so a changed address keeps
 * the same user, and every other way to sign in or to add a credential is closed there. With
 * neither variable set nothing changes.
 *
 * A local server that already has users of its own never refuses to start: until each is linked
 * it keeps password and passkey sign-in, makes no new account and offers no hosted sign-in
 * ("legacy" mode). A signed-in user links their account from the settings with the same flow
 * (`start` with `link`, proven by their own session, never a paired phone's); the password and
 * passkeys go with it, and once no
 * such user is left the server is in hosted mode. Each existing user links their own hosted
 * account; once any is linked, a hosted account that is not linked is refused, as a new account
 * would be. A user marked for it (`ADOPT_PREFIX`) is linked by the next hosted sign-in. Sessions
 * there last `LOCAL_SESSION_DAYS`, so a computer left offline keeps its user.
 *
 * The flow, in one browser:
 * 1. local `POST /api/auth/dozo/hosted-login/start`, from the local sign-in page only (its own
 *    origin): a single-use nonce, kept in the local database and in a cookie, and the hosted web
 *    page to open, `/dozo/hosted-login?audience=<nonce>&return=<url>` (which signs the user in
 *    first when needed, and asks them to agree);
 * 2. hosted `POST /api/auth/dozo/hosted-login/issue` from that page, with the session and the
 *    page's own origin: the token, inside the loopback callback address it may go to;
 * 3. local `GET /api/auth/dozo/hosted-login/callback?token=<token>`: checks signature, issuer,
 *    times and that the audience is this browser's unused nonce, then opens the session.
 * The keys: hosted `GET /api/auth/dozo/hosted-login/keys`.
 *
 * `HOSTED_LOGIN_ISSUER` is the hosted web origin, the one place the local server knows it by: the
 * page opens there, the keys are read there (the web server answers `/api` as the stack's does),
 * and the hosted server signs its web origin as the token's issuer.
 */

export type { HostedLoginConfig } from "./dozo-hosted-login-config.js";
export {
  HOSTED_PROVIDER_ID,
  hostedLoginConfig,
  issuerOrigin,
  loopbackCallback,
  signingKeyFrom,
} from "./dozo-hosted-login-config.js";
export {
  ADOPT_PREFIX,
  closedOnLocalServer,
  hostedLoginCapabilities,
  installLock,
  legacyAccounts,
  openInLegacyMode,
} from "./dozo-hosted-login-mode.js";
export { LOCAL_SESSION_DAYS } from "./dozo-hosted-login-plugins.js";
export type { HostedLoginClaims } from "./dozo-hosted-login-token.js";
export {
  CLOCK_LEEWAY_SECONDS,
  HostedLoginError,
  issuerKeys,
  KEY_RETRY_SECONDS,
  MAX_KEYS_BYTES,
  publicJwk,
  signLoginToken,
  TOKEN_LIFETIME_SECONDS,
  TOKEN_TYPE,
  verifyLoginToken,
} from "./dozo-hosted-login-token.js";

/** The plugins for this server's mode: none when it has no mode. */
export function dozoHostedLogin(deps: HostedLoginDeps): BetterAuthPlugin[] {
  const config = deps.config === undefined ? hostedLoginConfig() : deps.config;
  if (!config) return [];
  // Each endpoint counts on its own (the library keys a count by address and path). The callback
  // allows more, since a page elsewhere can spend an address's count on it without a cookie.
  const per = (name: string, max: number) => ({
    pathMatcher: (path: string) => path === `${HOSTED_LOGIN_PATH}/${name}`,
    window: 60,
    max,
  });
  const rateLimit = [per("start", 10), per("issue", 10), per("keys", 10), per("callback", 60)];
  if (config.mode === "issuer") return [issuerPlugin(config, deps, rateLimit)];
  return [verifierPlugin(config.issuer, deps, rateLimit)];
}
