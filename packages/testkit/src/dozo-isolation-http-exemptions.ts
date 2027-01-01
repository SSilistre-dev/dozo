/**
 * What the HTTP isolation test does not call the generic way, each with the reason. A raw route
 * listed here that the app no longer registers, and an auth endpoint here the auth library no
 * longer answers, fail the test, so a stale entry is removed.
 */
export type HttpExemption = { route: string; reason: string };

/** Raw routes (`METHOD /path`, as the app registers them) not called with generated requests. */
export const HTTP_ROUTE_EXEMPTIONS: readonly HttpExemption[] = [
  {
    route: "GET /api/auth/*",
    reason:
      "The auth library's one wildcard: called endpoint by endpoint (AUTH_ENDPOINTS in the test), since a generated path only reaches its 404.",
  },
  {
    route: "POST /api/auth/*",
    reason:
      "The auth library's one wildcard: called endpoint by endpoint (AUTH_ENDPOINTS in the test), since a generated path only reaches its 404.",
  },
];

/**
 * Auth endpoints never called with B's session: each acts on the caller's own account only and
 * would end or change the session the rest of the test signs in with. They name no target, so a
 * foreign id cannot reach them; each is still called anonymously to prove it exists.
 */
export const AUTH_ENDPOINT_EXEMPTIONS: readonly HttpExemption[] = [
  { route: "POST /api/auth/sign-out", reason: "ends the caller's own session" },
  { route: "POST /api/auth/revoke-sessions", reason: "ends every session of the caller" },
  { route: "POST /api/auth/revoke-other-sessions", reason: "ends the caller's other sessions" },
  { route: "POST /api/auth/delete-user", reason: "deletes the caller's own account" },
  {
    route: "POST /api/auth/request-account-deletion",
    reason: "starts deleting the caller's own account",
  },
  { route: "POST /api/auth/change-password", reason: "changes the caller's own password" },
  { route: "POST /api/auth/change-email", reason: "changes the caller's own address" },
  { route: "POST /api/auth/update-user", reason: "renames the caller's own account" },
  {
    route: "POST /api/auth/confirm-identity",
    reason:
      "the caller's own password; a wrong one counts toward the caller's lockout, and the world signs in through it",
  },
];

/**
 * What each raw route and called auth endpoint returns, so the owner control knows which must show
 * the owner's data. Every route the app registers and every endpoint in AUTH_ENDPOINTS is listed
 * once; an unlisted one, or an entry for one that is gone, fails the test.
 *
 * - `owner-data`: returns the owner's data. The owner's own call with the same generated request
 *   must show a canary (`session` or `token` names the owner's credential), so a foreign refusal
 *   of that request is a refusal and not a request that reaches nothing.
 * - `real-arguments`: returns or changes the owner's data only with arguments a generated request
 *   cannot carry; the named test calls it with the real ones, as the owner and as B.
 * - `bearer-link`: answers whoever holds a secret token from a link; a foreign caller cannot have
 *   it, and the generated request carries a foreign id where the token goes.
 * - `write`: changes things and answers with no tenant data; the snapshot catches a foreign write.
 * - `public`: the same answer for every caller, from configuration or a constant.
 * - `own-account`: the caller's own account only; the owner's answer names the owner (`session`),
 *   and a foreign call that named A would show A's id or address.
 * - `nameless`: the caller's own flags or an empty list, naming no one: nothing the owner's
 *   answer could show that B's could leak.
 * - `not-served`: refuses the owner too in this app (a feature or plugin left off, or an endpoint
 *   for a kind of account the world has none of); the owner's call must be refused.
 */
type RouteDataKind =
  | "owner-data"
  | "real-arguments"
  | "bearer-link"
  | "write"
  | "public"
  | "own-account"
  | "nameless"
  | "not-served";

export type RouteData = {
  route: string;
  kind: RouteDataKind;
  /** The owner's credential for the control call, for `owner-data` and `own-account`. */
  owner?: "session" | "token" | "apiKey";
  reason: string;
};

const ownerToken = (route: string, reason: string): RouteData => ({
  route,
  kind: "owner-data",
  owner: "token",
  reason,
});

/** The public API, answered for the person whose API key the request carries. */
const ownerApiKey = (route: string, reason: string): RouteData => ({
  route,
  kind: "owner-data",
  owner: "apiKey",
  reason,
});

export const ROUTE_DATA: readonly RouteData[] = [
  {
    route: "GET /api/audit-events/export",
    kind: "owner-data",
    owner: "session",
    reason: "the Space's audit events",
  },
  {
    route: "GET /api/devices",
    kind: "owner-data",
    owner: "session",
    reason: "the caller's paired computers",
  },
  ownerToken("GET /api/v1/dozo/bots", "the token's bots"),
  ownerToken("GET /api/v1/dozo/bots/:botId/chats", "a bot's chats"),
  ownerToken("GET /api/v1/dozo/bots/:botId/export", "a chat as Markdown"),
  ownerToken("GET /api/v1/dozo/bots/:botId/messages", "a chat's messages"),
  ownerToken("GET /api/v1/dozo/bots/:botId/runs/:runId/events", "a run's events in a chat"),
  ownerApiKey("GET /api/v1/models", "the bots of the key's person, in every Space"),
  ownerApiKey("GET /api/v1/tasks/:id", "a task of the key's person, with the bot's replies"),
  ownerApiKey("GET /api/v1/tasks/:id/events", "the same task as a stream, until it settles"),
  {
    route: "ALL /api/mcp",
    kind: "real-arguments",
    reason:
      "JSON-RPC tool calls with an API key: the public API test calls each tool as the owner and as B",
  },
  {
    route: "POST /api/v1/tasks",
    kind: "real-arguments",
    reason:
      "starts a task with a bot the body names by id or name: the public API test sends as the owner and as B",
  },
  {
    route: "POST /api/v1/tasks/:id/messages",
    kind: "real-arguments",
    reason:
      "a follow-up in a task, the text in a body field of its own: the public API test sends as the owner and as B",
  },
  {
    route: "POST /api/v1/chat/completions",
    kind: "real-arguments",
    reason:
      "an OpenAI-style chat with a bot as the model: the public API test sends as the owner and as B",
  },
  {
    route: "ALL /api/v1/dozo/mcp",
    kind: "real-arguments",
    reason: "JSON-RPC tool calls: the MCP test calls each tool as the owner and as B",
  },
  {
    route: "POST /api/v1/dozo/bots/:botId/messages",
    kind: "real-arguments",
    reason:
      "sends with the chat in the query and only text in the body: the bot API test sends as the owner and as B",
  },
  {
    route: "POST /api/bots/export",
    kind: "real-arguments",
    reason:
      "checks the bots a `botIds` list names and answers a one-time link: the bots export test asks as the owner, as B and as a member of another Space",
  },
  {
    route: "GET /api/bots/export",
    kind: "bearer-link",
    reason:
      "a one-time bots export token issued to a signed-in member for bots of that member's Space; the bots export test uses real ones",
  },
  {
    route: "GET /api/account/export",
    kind: "bearer-link",
    reason: "a one-time export token issued to the signed-in user; the export test uses real ones",
  },
  {
    route: "GET /api/v1/dozo/shared/:token",
    kind: "bearer-link",
    reason:
      "public to whoever holds a share link, by design: only the token's hash is looked up, and every refusal is the same 404",
  },
  {
    route: "GET /api/v1/dozo/invite-preview/:token",
    kind: "bearer-link",
    reason:
      "public to whoever holds an open Space invite link, by design: only the token's hash is looked up, the answer is the Space's and inviter's names the signed-in invite page shows, and every refusal is the same 404",
  },
  {
    route: "GET /api/v1/dozo/shared/:token/frames/:n",
    kind: "bearer-link",
    reason:
      "public to whoever holds a replay link, for a screenshot its owner chose to publish: the frame is looked up under the token's own replay, and every refusal is the same 404",
  },
  {
    route: "GET /api/v1/pages/shared/:token",
    kind: "bearer-link",
    reason: "public to whoever holds a page's share link, by design",
  },
  {
    route: "GET /api/v1/pages/shared/:token/images/:imageId",
    kind: "bearer-link",
    reason:
      "public to whoever holds a page's share link, for a picture its current version shows: the image is looked up under the token's own version, so another page's picture is a 404",
  },
  ...[
    ["GET /api/v1/page-app", "its page and what the owner approved it to do"],
    ["GET /api/v1/page-app/images/:imageId", "a picture of its page"],
    ["GET /api/v1/page-app/widget", "what its page shows in a phone's widget"],
    ["PUT /api/v1/page-app/state", "the owner's saved values on its page"],
    ["PUT /api/v1/page-app/abilities", "what the owner approved it to do"],
    ["POST /api/v1/page-app/ask", "a question to its page's bot"],
    ["DELETE /api/v1/page-app", "its own installation"],
    ["GET /api/v1/page-app/changes", "a stream of changes to its page"],
    ["POST /api/v1/page-app/source", "a live reading of a source its page declares"],
    ["POST /api/v1/page-app/source/follow", "a stream of signals to read that source again"],
    [
      "POST /api/v1/page-app/collection/read",
      "the lists its page declares, as its owner shares them",
    ],
    [
      "POST /api/v1/page-app/collection/write",
      "the changes its page lets an editor make in those lists",
    ],
  ].map(
    ([route, what]): RouteData => ({
      route: route!,
      kind: "bearer-link",
      reason: `an installed page app's own token, issued once to its owner when installed: it reaches ${what} only, as the owner, in the Space it was installed from; no session, API key or other token opens it, and the generated request carries none`,
    }),
  ),
  {
    route: "GET /api/v1/pages/:pageId/app.webmanifest",
    kind: "owner-data",
    owner: "session",
    reason: "the title of the caller's own page, for installing it as an app",
  },
  {
    route: "GET /api/v1/pages/:pageId/app-icon/:file",
    kind: "nameless",
    reason:
      "a picture drawn from the page's icon and colour, named only by its file; the page is looked up under the caller's own tenant, so a foreign page's id is a 404",
  },
  {
    route: "GET /api/artifacts/:artifactId",
    kind: "real-arguments",
    reason:
      "a file's bytes, for a member of the Space of the bot or group the query names (looked up for the caller's actor, then the file under that Space and bot or group), which a generated request cannot carry: the file route test reads it as the owner, as B and anonymously",
  },
  {
    route: "POST /api/artifacts",
    kind: "real-arguments",
    reason:
      "stores an upload for the bot or group the query names, looked up for the caller's actor before a byte is read: the file route test uploads as the owner, as B and anonymously",
  },
  {
    route: "POST /api/artifacts/uploads",
    kind: "real-arguments",
    reason:
      "starts a chunked upload for a bot or group in the caller's Space. The chunked upload test requests sessions for the same bot as two members, from other Spaces and anonymously",
  },
  {
    route: "PUT /api/artifacts/uploads/:uploadId/parts/:partNumber",
    kind: "real-arguments",
    reason:
      "stores bytes and returns a signed receipt. The chunked upload test tries the owner's token as another member, in another Space and anonymously before the owner writes the part",
  },
  {
    route: "POST /api/artifacts/uploads/:uploadId/complete",
    kind: "real-arguments",
    reason:
      "assembles the file from signed receipts. The chunked upload test reuses the owner's receipts across users and Spaces, then checks the bytes the owner can download",
  },
  {
    route: "DELETE /api/artifacts/uploads/:uploadId",
    kind: "real-arguments",
    reason:
      "acknowledges a foreign upload without deleting its parts. The chunked upload test checks the staged rows, completes the owner's file and aborts a separate upload as its owner",
  },
  {
    route: "GET /api/v1/bot-avatars/:spaceId/:botId/:version",
    kind: "real-arguments",
    reason:
      "a bot's photo, for a signed-in member of the Space the path names (the bot is looked up in that Space under the caller's membership) and only under the photo's own hash, which a generated request cannot carry: the file route test reads it as the owner, as B and anonymously",
  },
  {
    route: "GET /api/v1/bot-avatars/:spaceId/:botId",
    kind: "real-arguments",
    reason:
      "a bot's small photo for an API key's person, of a bot that person sees in the Space the path names; the picture holds no text a scan could find: the file route test reads it with the owner's key, with B's and anonymously",
  },
  {
    route: "GET /api/v1/integration-claims/confirm",
    kind: "bearer-link",
    reason: "a one-time token from an emailed link",
  },
  {
    route: "GET /api/v1/email/unsubscribe",
    kind: "bearer-link",
    reason: "a signed token bound to one user",
  },
  {
    route: "POST /api/v1/email/unsubscribe",
    kind: "bearer-link",
    reason: "a signed token bound to one user",
  },
  {
    route: "POST /api/account/import",
    kind: "write",
    reason: "imports an archive into the caller's own account",
  },
  {
    route: "DELETE /api/devices/:deviceId",
    kind: "write",
    reason: "removes a paired computer; the devices test holds B to 404 on A's",
  },
  { route: "DELETE /api/devices/self", kind: "write", reason: "a computer removes itself" },
  {
    route: "POST /api/devices/self/dozo-logins",
    kind: "write",
    reason:
      "a computer links a login of its own password manager into its owner's account vault; no value",
  },
  {
    route: "DELETE /api/devices/self/dozo-logins/:handle",
    kind: "write",
    reason: "a computer removes a login it linked; only its own links",
  },
  { route: "POST /api/devices/pair", kind: "write", reason: "pairs a computer to the caller" },
  {
    route: "GET /api/devices/browser-egress/bots/:botId",
    kind: "real-arguments",
    reason:
      "a bot's name and browser routing, for a paired computer's token together with its own person's sign-in, the bot looked up among that person's own bots; the generated request carries no computer token: the devices test reads A's bot with B's computer and with A's computer under B's sign-in",
  },
  {
    route: "POST /api/devices/browser-egress/bots/:botId",
    kind: "write",
    reason:
      "a paired computer saves the browser routing its person confirmed on it, with that person's sign-in, for one of that person's own bots; the answer is a status only",
  },
  {
    route: "DELETE /api/devices/browser-egress/bots/:botId",
    kind: "write",
    reason:
      "a paired computer withdraws its pending approval on one of its own person's bots, always answering 204 with nothing; the devices test holds B's computer to A's bot unchanged",
  },
  {
    route: "POST /api/devices/self/session",
    kind: "write",
    reason: "ties a computer to the caller's sign-in; the devices test holds it to 403 across",
  },
  {
    route: "POST /api/desktop-settings/computer-host",
    kind: "write",
    reason: "the desktop app's own computer, answered with status only",
  },
  {
    route: "POST /api/internal/screen-target",
    kind: "write",
    reason: "the desktop app's own screen target",
  },
  {
    route: "POST /internal/user-devices/disconnect",
    kind: "write",
    reason: "a computer's own connection, by its token",
  },
  {
    route: "POST /internal/user-devices/request",
    kind: "write",
    reason: "a request to a computer, by the relay's credential",
  },
  {
    route: "POST /api/v1/bots/:botId/github",
    kind: "write",
    reason: "an inbound webhook signed with the bot's secret, answered with status only",
  },
  {
    route: "POST /api/v1/bots/:botId/webhook",
    kind: "write",
    reason: "an inbound webhook with the bot's secret, answered with status only",
  },
  {
    route: "POST /api/v1/triggers/webhook/:provider",
    kind: "write",
    reason:
      "an inbound app trigger event verified by its provider's adapter, answered with status only",
  },
  {
    route: "DELETE /api/v1/triggers/accounts/:accountId",
    kind: "write",
    reason:
      "disconnects one of the caller's own trigger accounts, looked up under the caller's tenant",
  },
  {
    route: "POST /api/v1/plugin-submissions",
    kind: "write",
    reason: "a public plugin submission",
  },
  {
    route: "POST /api/v1/plugin-submissions/preview",
    kind: "write",
    reason:
      "a public preview of a GitHub repository's plugin details for the submission form: reads no Space or account data",
  },
  { route: "POST /api/csp-report", kind: "write", reason: "logs a browser's report" },
  {
    route: "POST /api/monitoring/tunnel",
    kind: "write",
    reason: "forwards an error report to the configured project",
  },
  {
    route: "POST /api/monitoring/native/:surface/api/0/envelope/",
    kind: "write",
    reason: "forwards an error report to the configured project",
  },
  {
    route: "POST /api/monitoring/desktop-sso",
    kind: "write",
    reason:
      "counts a step of the desktop app's sign-in under a random id, naming no person; answered with status only",
  },
  {
    route: "POST /api/voice/live/watch",
    kind: "real-arguments",
    reason:
      "a signed credential for calls from the caller's own watch, which holds the caller's ids where a scan cannot read them: the watch test reads it as the owner and as B",
  },
  {
    route: "POST /api/voice/speak",
    kind: "write",
    reason: "speaks the text the caller sends",
  },
  {
    route: "POST /api/voice/transcribe",
    kind: "write",
    reason: "transcribes the audio the caller sends",
  },
  {
    route: "GET /.well-known/apple-app-site-association",
    kind: "public",
    reason: "from configuration",
  },
  { route: "GET /.well-known/assetlinks.json", kind: "public", reason: "from configuration" },
  {
    route: "GET /.well-known/oauth-protected-resource/api/v1/dozo/mcp",
    kind: "public",
    reason: "the MCP endpoint's metadata, a constant",
  },
  {
    route: "GET /.well-known/oauth-authorization-server",
    kind: "public",
    reason: "the MCP endpoint's sign-in server metadata, a constant",
  },
  {
    route: "GET /.well-known/oauth-protected-resource",
    kind: "public",
    reason: "the MCP endpoint's metadata, a constant",
  },
  {
    route: "GET /.well-known/oauth-protected-resource/api/mcp",
    kind: "public",
    reason: "the MCP endpoint's metadata, a constant",
  },
  { route: "GET /api/auth/capabilities", kind: "public", reason: "sign-in options" },
  {
    route: "GET /api/v1/billing/plans",
    kind: "public",
    reason:
      "the pricing page's plan terms from deployment configuration, identical without a session",
  },
  {
    route: "GET /api/v1/triggers/providers",
    kind: "public",
    reason: "the app trigger providers this server configures",
  },
  {
    route: "GET /api/v1/triggers/types",
    kind: "nameless",
    reason:
      "discovery uses the signed-in member's identity for dynamic catalogs. No provider is configured in this world, so members receive an empty list",
  },
  {
    route: "GET /api/v1/triggers/accounts",
    kind: "nameless",
    reason:
      "the caller's own trigger accounts in the caller's tenant; the world configures no trigger provider, so every answer is an empty list",
  },
  {
    route: "POST /api/v1/triggers/oauth/:provider/begin",
    kind: "not-served",
    reason: "no app trigger provider is configured in the world",
  },
  {
    route: "GET /api/v1/triggers/oauth/:provider/callback",
    kind: "not-served",
    reason: "no app trigger provider is configured in the world",
  },
  {
    route: "POST /api/v1/triggers/oauth/:provider/complete",
    kind: "not-served",
    reason: "no app trigger provider is configured in the world",
  },
  {
    route: "GET /api/v1/openapi.json",
    kind: "public",
    reason: "the public API's description, the same for every caller",
  },
  { route: "GET /api/monitoring/config", kind: "public", reason: "where error reports go" },
  { route: "GET /api/v1/assets/chart-runtime.js", kind: "public", reason: "a constant script" },
  { route: "GET /api/v1/assets/mermaid.js", kind: "public", reason: "a constant script" },
  { route: "GET /api/v1/assets/page-runtime.js", kind: "public", reason: "a constant script" },
  {
    route: "GET /api/v1/integration-claims",
    kind: "public",
    reason: "approved claims for the marketing site",
  },
  {
    route: "GET /api/v1/plugin-submissions/approved",
    kind: "public",
    reason:
      "approved plugins for the marketing site: server-wide records owned by no Space, no submitter named",
  },
  {
    route: "GET /api/dozo/catalog-images/:file",
    kind: "public",
    reason: "the plugin catalog's own pictures",
  },
  {
    route: "GET /api/devices/connect",
    kind: "public",
    reason: "only says to upgrade; the socket is upgraded before the app",
  },
  { route: "GET /health", kind: "public", reason: "a constant body" },
  { route: "GET /ready", kind: "public", reason: "readiness" },
  { route: "GET /internal/health", kind: "public", reason: "liveness for operators" },
  {
    route: "ALL /api/desktop-settings/rpc/*",
    kind: "not-served",
    reason: "the desktop app's local settings; the server answers 403 to everyone",
  },
  {
    route: "ALL /api/browser-sync/*",
    kind: "not-served",
    reason:
      "a browser extension's sync, off unless the server turns it on: 403 to everyone. When on, every route takes only the extension's own token, for its owner's Space",
  },
  {
    route: "GET /api/v1/plugin-submissions/:id/share",
    kind: "not-served",
    reason:
      "an approved plugin's public share page, a server-wide record owned by no Space: 404 to everyone without share cards configured, and the world approves no plugin",
  },
  {
    route: "GET /api/v1/plugin-submissions/:id/share.jpg",
    kind: "not-served",
    reason:
      "an approved plugin's public share card image, a server-wide record owned by no Space: 404 to everyone without share cards configured, and the world approves no plugin",
  },
];

/** The auth endpoints of AUTH_ENDPOINTS, classified the same way. */
export const AUTH_ENDPOINT_DATA: readonly RouteData[] = [
  {
    route: "GET /api/auth/get-session",
    kind: "own-account",
    owner: "session",
    reason: "the caller's session",
  },
  {
    route: "GET /api/auth/list-sessions",
    kind: "own-account",
    owner: "session",
    reason: "the caller's sessions",
  },
  {
    route: "GET /api/auth/list-accounts",
    kind: "own-account",
    owner: "session",
    reason: "the caller's sign-in methods",
  },
  {
    route: "GET /api/auth/account-info",
    kind: "not-served",
    reason: "details of a social sign-in only; a password account has none (400 for the owner)",
  },
  {
    route: "GET /api/auth/account-security",
    kind: "nameless",
    reason: "the caller's own sign-in flags",
  },
  {
    route: "GET /api/auth/passkey/list-user-passkeys",
    kind: "nameless",
    reason: "the caller's passkeys; the world's people have none",
  },
  {
    route: "GET /api/auth/organization/list",
    kind: "not-served",
    reason: "the auth library's organization endpoints are switched off",
  },
  {
    route: "GET /api/auth/organization/get-full-organization",
    kind: "not-served",
    reason: "the auth library's organization endpoints are switched off",
  },
  {
    route: "GET /api/auth/organization/list-members",
    kind: "not-served",
    reason: "the auth library's organization endpoints are switched off",
  },
  {
    route: "GET /api/auth/organization/get-active-member",
    kind: "not-served",
    reason: "the auth library's organization endpoints are switched off",
  },
  {
    route: "GET /api/auth/dozo/email-link",
    kind: "nameless",
    reason: "whether a signed link verified, with no address for a link the caller did not open",
  },
  {
    route: "GET /api/auth/dozo/hosted-login/keys",
    kind: "not-served",
    reason: "hosted sign-in is off in a local install",
  },
  {
    route: "POST /api/auth/organization/set-active",
    kind: "write",
    reason: "switches the caller's active organization",
  },
  {
    route: "POST /api/auth/organization/remove-member",
    kind: "write",
    reason: "removes a member; the owner's call would remove A",
  },
  {
    route: "GET /api/auth/account-switching/accounts",
    kind: "nameless",
    reason:
      "the other accounts this browser is signed in to, read from its own signed cookies; the world's people each hold one",
  },
  {
    route: "POST /api/auth/account-switching/switch",
    kind: "write",
    reason:
      "makes another account this browser is signed in to its session; the account switching test asks for A's as B",
  },
  { route: "POST /api/auth/unlink-account", kind: "write", reason: "unlinks a sign-in method" },
  { route: "POST /api/auth/revoke-session", kind: "write", reason: "ends one session" },
  { route: "POST /api/auth/passkey/delete-passkey", kind: "write", reason: "deletes a passkey" },
  {
    route: "POST /api/auth/request-identity-code",
    kind: "write",
    reason: "mails the caller a code",
  },
];
