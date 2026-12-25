import type { IsolationExemption } from "./dozo-isolation-exemptions.js";

/**
 * The exemptions of kind `unreached`, kept apart from the rest because each carries the code that
 * keeps foreigners out (`verifiedByCode`); the kinds and fields are those of `IsolationExemption`,
 * and `ISOLATION_EXEMPTIONS` lists these with the others.
 */
export const UNREACHED_EXEMPTIONS: readonly IsolationExemption[] = [
  {
    path: "models/connect",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/models/model-credentials.ts:123 "const credential = await deps.prisma.userModelCredential.findFirst({ where: { id: credentialId, userId: actor.userId," — a named connection is looked up by the caller\'s account',
    reason:
      "The world's model connection is a stored row the generated provider does not match, so its owner is told it is not found (404).",
  },
  {
    path: "connections/reconnectOrganization",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/integrations/connection-ownership.ts:45 "const row = await db.connection.findFirst({ where: { id, ...connectionIn(actor) } });" — the connection is one of the caller\'s own or of their organization (`requireConnectionOrganization` then checks they manage it)',
    reason:
      "The handler found the organization's connection for its admin; no integration provider is configured in tests, so the owner is refused after that (400).",
  },
  {
    path: "organizations/vault/signIn",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/organization-vault.ts:135 "const login = await tx.organizationLogin.findFirst({ where: { id: input.loginId, organizationId }," — the login is looked up in the organization the caller manages',
    reason:
      "The handler found the organization's login for its admin; no protected browser is configured in tests, so the owner is refused after that (400).",
  },
  {
    path: "security/events",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/account.ts:281 "events: authed.security.events.handler(() => { throw new ORPCError(" \u2014 answers FORBIDDEN to every caller before reading its input',
    reason: "Answers FORBIDDEN to every app account (403); it has no handler that reads its input.",
  },
  {
    path: "dozoAdmin/user",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/rename",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/setPlan",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/endSessions",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/setSuspended",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/deleteUser",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/ban",
    kind: "unreached",
    variant: "option 0",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "artifacts/get",
    kind: "unreached",
    variant: "groupId",
    verifiedByCode:
      'packages/db/src/spaces/groups.ts:451 "async getGroupTarget(actor: Actor, groupId: string) { const group = await prisma.chatGroup.findFirst({ where: { id: groupId, spaceId: actor.spaceId," — the group is read only in the caller\'s Space',
    reason:
      "P's artifact belongs to the bot's own chat, so named through the group it is not found for its owner either (404); the botId input reaches it.",
  },
  {
    path: "artifacts/get",
    kind: "unreached",
    variant: "chatBotId+chatId",
    verifiedByCode:
      'apps/api/src/routes/content.ts:79 "get: authed.artifacts.get.handler(async ({ context, input }) => { dozoBotOrGroupOnly(input);" \u2014 an extra chat is refused before any lookup',
    reason:
      "Refused by design before any lookup (400 dozo_extra_chat_not_a_target): an extra chat is not a target here.",
  },
  {
    path: "artifacts/markUp",
    kind: "unreached",
    variant: "groupId",
    verifiedByCode:
      "apps/api/src/content/artifacts.ts:445 \"const row = await prisma.artifact.findFirst({ where: { id: input.artifactId, spaceId: actor.spaceId,\" — the picture is looked up in the caller's Space and, named with a group, in that group's chat (`findClientArtifact`)",
    reason:
      "P's picture belongs to the bot's own chat, so named through the group it is not found for its owner either (404); the botId input reaches it.",
  },
  {
    path: "artifacts/markUp",
    kind: "unreached",
    variant: "chatBotId+chatId",
    verifiedByCode:
      'apps/api/src/routes/content.ts:114 "markUp: authed.artifacts.markUp.handler(async ({ context, input }) => { dozoBotOrGroupOnly(input);" \u2014 an extra chat is refused before any lookup',
    reason:
      "Refused by design before any lookup (400 dozo_extra_chat_not_a_target): an extra chat is not a target here.",
  },
  {
    path: "artifacts/create",
    kind: "unreached",
    variant: "chatBotId+chatId",
    verifiedByCode:
      'apps/api/src/routes/content.ts:60 "create: authed.artifacts.create.handler(async ({ context, input }) => { dozoBotOrGroupOnly(input);" \u2014 an extra chat is refused before any lookup',
    reason:
      "Refused by design before any lookup (400 dozo_extra_chat_not_a_target): an extra chat is not a target here.",
  },
  {
    path: "threads/clear",
    kind: "unreached",
    variant: "chatBotId+chatId",
    verifiedByCode:
      'apps/api/src/routes/threads.ts:325 "clear: authed.threads.clear.handler(async ({ context, input }) => { const target = await resolveThreadTarget(deps.prisma, context.actor, input);" \u2014 the chat is resolved in the caller\'s Space',
    reason:
      "Refused by design before any lookup (400 dozo_extra_chat_unsupported): clearing works in a bot's main chat only.",
  },
  {
    path: "threads/react",
    kind: "unreached",
    variant: "groupId",
    verifiedByCode:
      'packages/db/src/spaces/groups.ts:451 "async getGroupTarget(actor: Actor, groupId: string) { const group = await prisma.chatGroup.findFirst({ where: { id: groupId, spaceId: actor.spaceId," — the group is read only in the caller\'s Space',
    reason:
      "P's messages live in the bot's chats, none in the group's, so the message is not found for its owner either (404); the botId and chat inputs reach it.",
  },
  ...["threads/send", "threads/sendWithRoutines"].map(
    (path): IsolationExemption => ({
      path,
      kind: "unreached",
      variant: "groupId",
      verifiedByCode:
        'packages/db/src/spaces/groups.ts:451 "async getGroupTarget(actor: Actor, groupId: string) { const group = await prisma.chatGroup.findFirst({ where: { id: groupId, spaceId: actor.spaceId," — the group is read only in the caller\'s Space',
      reason:
        "The input's only words are a quote of P's message, which lives in the bot's chat, none in the group's: the quote is left out, so the send carries nothing for its owner either (400); the botId input reaches it.",
    }),
  ),
  {
    path: "threads/markUnread",
    kind: "unreached",
    variant: "groupId+messageId",
    verifiedByCode:
      'packages/db/src/spaces/groups.ts:451 "async getGroupTarget(actor: Actor, groupId: string) { const group = await prisma.chatGroup.findFirst({ where: { id: groupId, spaceId: actor.spaceId," — the group is read only in the caller\'s Space',
    reason:
      "P's messages live in the bot's chats, none in the group's, so the message is not found for its owner either (404); the botId input reaches it.",
  },
  {
    path: "spaces/remove",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/spaces.ts:69 "const member = await prisma.spaceMember.findFirst({ where: { spaceId, userId: actor.userId }," — only a member of the named Space gets past (`asMemberOf`)',
    reason: "P is A's default Space, which cannot be deleted (400).",
  },
  {
    path: "spaces/members/remove",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/spaces.ts:69 "const member = await prisma.spaceMember.findFirst({ where: { spaceId, userId: actor.userId }," — only a member of the named Space gets past (`asMemberOf`)',
    reason: "P's only member is A, its owner, who cannot be removed (400).",
  },
  {
    path: "spaces/members/leave",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/spaces.ts:69 "const member = await prisma.spaceMember.findFirst({ where: { spaceId, userId: actor.userId }," — only a member of the named Space gets past (`asMemberOf`)',
    reason: "A owns P, and an owner cannot leave (400).",
  },
  {
    path: "bots/create",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/bots.ts:412 "const bot = await repos.createBot(context.actor, {" \u2014 the bot is made in the caller\'s own Space',
    reason:
      "Its id is the new bot's own; P's bot id is taken, so the owner's create fails on the unique id too (answers 500, not 409).",
  },
  {
    path: "bots/claimEmailAddress",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The test server receives no email, so every caller is refused before the bot is looked up (400).",
  },
  {
    path: "messaging/installations/start",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/messaging/messaging-installations.ts:54 "where: { id: botId, ...ownBotsWhere(actor.userId) }," — a chosen bot must be the caller\'s own, in a Space they belong to',
    reason:
      "No messaging app installation provider is configured in tests, so every caller is refused before the bot is looked up (400).",
  },
  {
    path: "dozoModelPool/set",
    kind: "unreached",

    verifiedByCode:
      'packages/adapters/src/dozo-model-pool-settings.ts:26 "const connections = await deps.prisma.userModelCredential.findMany({ where: { userId }," — only the caller\'s own connections can be named',
    reason:
      "The world's model connection is a stored row without a working provider, which cannot hand over to another (400).",
  },
  {
    path: "models/setRole",
    kind: "unreached",

    verifiedByCode:
      'packages/db/src/models/model-credentials.ts:21 "export function personalModelIn({ userId, spaceId }: ModelCredentialScope, provider?: string) { return { userId," — a model connection is only ever read for the caller\'s account',
    reason:
      "The world's model connection has no provider set up, so the owner's choice is refused (400).",
  },
  {
    path: "dozoBotModelBackups/set",
    kind: "unreached",

    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The world's model connection has no provider set up, so the owner's backup row is refused (400), as for `models/setRole`.",
  },
  {
    path: "models/probeOpenAiCompatible",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/routes/models.ts:307 "where: { userId: context.actor.userId, provider: OPENAI_COMPATIBLE_PROVIDER_ID }," \u2014 connections are read for the caller\'s own account',
    reason: "Probing needs a reachable base URL, which a test with no network has not (400).",
  },
  {
    path: "models/beginOAuth",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/models/model-credentials.ts:123 "const credential = await deps.prisma.userModelCredential.findFirst({ where: { id: credentialId, userId: actor.userId," — a named connection is looked up by the caller\'s account',
    reason:
      "The world's model connection is not one an outside sign-in can renew (404 for its owner too).",
  },
  {
    path: "models/submitOAuthCode",
    kind: "unreached",

    verifiedByCode:
      'packages/adapters/src/runtime/pi/models/pi-oauth.ts:1000 "return session && session.userId === actor.userId && session.spaceId === actor.spaceId" — a sign-in session answers only the person and Space that began it',
    reason:
      "The world's sign-in session never reached the outside provider, so its owner is told to start again (400).",
  },
  {
    path: "models/saveModelSettings",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/models/model-credentials.ts:413 "const credential = await deps.prisma.userModelCredential.findFirst({ where: { id: input.credentialId, userId: actor.userId }," — the connection is looked up by the caller\'s account',
    reason:
      "The world's model connection holds a placeholder secret the secret store cannot read (500 for its owner too).",
  },
  {
    path: "bots/importCreate",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/routes/bots.ts:330 "createImportedBot( agentImportServices, context.actor, input," \u2014 the import runs as the caller in the caller\'s Space',
    reason:
      "An import needs the files its preview read; a generated selection does not match them (400).",
  },
  {
    path: "capabilities/pluginParts",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/integrations/plugin-installs.ts:447 "const existing = await deps.prisma.capabilityInstall.findFirst({ where: { ...personalOrOrganizationItemIn(actor), id: input.id, kind: "plugin", }, });" — the install is looked up among those of the caller\'s Space and of the caller\'s organization',
    reason:
      "The world's capability is a stored row, not a plugin whose parts were read from a repository (404).",
  },
  {
    path: "mcp/servers/update",
    kind: "unreached",
    variant: "option 0",
    verifiedByCode:
      'apps/api/src/routes/mcp.ts:207 "const existing = await tx.mcpServer.findFirst({ where: { id: input.id, ...managed }, });" — the server is looked up among those of the caller\'s Space and, for an admin, of the organization the caller manages',
    reason: "The generated remote endpoint has no address in a test with no network (400).",
  },
  {
    path: "mcp/oauth/begin",
    kind: "unreached",

    verifiedByCode:
      'packages/adapters/src/mcp/oauth/mcp-oauth.ts:256 "const server = await this.prisma.mcpServer.findFirst({ where: { id: input.serverId, ...mcpServerIn(input), enabled: true, }, }); if (!server) throw new McpOAuthRefusedError("MCP server endpoint is required for OAuth");" — the server is one of the caller\'s own or their organization\'s',
    reason:
      "Beginning a sign-in reaches the tool server's address, which a test with no network has not (400).",
  },
  {
    path: "mcp/oauth/complete",
    kind: "unreached",

    verifiedByCode:
      "packages/adapters/src/mcp/oauth/mcp-oauth.ts:461 \"const session = await this.prisma.mcpOAuthSession.findFirst({ where: { id: input.sessionId, spaceId: input.spaceId, userId: input.userId,\" — the sign-in session is the caller's own, in the caller's Space",
    reason: "The world's sign-in session holds a placeholder the server cannot open (400).",
  },
  {
    path: "messaging/link/start",
    kind: "unreached",

    verifiedByCode:
      'packages/db/src/messaging/messaging.ts:217 "space: { memberships: { some: { userId } } }, OR: [ { userId }, { conversationMode: "private"," — the bot must be in a Space the caller is in, and the caller\'s own or a private one they may use (`messagingLinkableBotsWhere`)',
    reason:
      "The world already linked the bot to a messaging identity, so its owner is told to unlink it first (400).",
  },
  {
    path: "dozoFeedback/send",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/dozo-feedback.ts:73 "where: { userId: actor.userId, spaceId: actor.spaceId, status: "failed"," — named runs are read only among the caller\'s own',
    reason: "Feedback needs a receiving address and mail, which tests do not set up (404).",
  },
  {
    path: "dozoAdmin/stopComputer",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason: "A server admin's procedure: no person in the world is a server admin (403).",
  },
  {
    path: "connections/revoke",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/integrations/connection-ownership.ts:45 "const row = await db.connection.findFirst({ where: { id, ...connectionIn(actor) } });" — the connection is one of the caller\'s own or of their organization (`requireConnectionOrganization` then checks they manage it)',
    reason: "Revoking reaches the connection's provider, which tests do not configure (400).",
  },
  ...[
    "credentialProviders/createPairing",
    "credentialProviders/sync",
    "credentialProviders/saveLogin",
  ].map(
    (path): IsolationExemption => ({
      path,
      kind: "unreached",
      verifiedByCode:
        'packages/adapters/src/credential-providers/credential-provider-store.ts:70 "where: { userId, spaceId: null, kind }," — a password manager connection is read from the caller\'s own account',
      reason:
        "No password manager provider is configured in tests, so every caller is refused before the connection is looked up (404).",
    }),
  ),
  {
    path: "bots/update",
    kind: "unreached",
    variant: "modelCredentialId",
    verifiedByCode:
      'packages/db/src/models/model-credentials.ts:323 "where: { id: credentialId, ...personalModelIn(scope, provider), }," — the connection is one of the caller\'s own',
    reason:
      "The handler found the owner's model connection; the world's connection reaches no endpoint that lists models, so the generated model is refused after that (400 \"Unknown model for that provider\").",
  },
  {
    path: "messaging/installations/remove",
    kind: "unreached",

    verifiedByCode:
      'packages/adapters/src/messaging/messaging-installations.ts:314 "where: { id, userId: actor.userId }, }); if (installation) await this.removeOwned(installation);" — only the caller\'s own workspace is found and removed',
    reason:
      "No messaging app installation provider is configured in tests, so every caller is refused before the installation is looked up (400).",
  },
  {
    path: "messaging/installations/setBot",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/messaging/messaging-installations.ts:285 "where: { id, userId: actor.userId, space: { memberships: { some: { userId: actor.userId } } }, }," — the workspace is looked up under the caller\'s own account',
    reason:
      "No messaging app installation provider is configured in tests, so every caller is refused before the installation is looked up (400).",
  },
  {
    path: "computer/restoreHomeVersion",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler found the bot and its computer in the caller's Space; the world's computer keeps no earlier versions of its home, so the owner is refused after that (400).",
  },
  {
    path: "connections/complete",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/integrations/connection-ownership.ts:45 "const row = await db.connection.findFirst({ where: { id, ...connectionIn(actor) } });" — the connection is one of the caller\'s own or of their organization (`requireConnectionOrganization` then checks they manage it)',
    reason:
      "The handler found the owner's connection; the world's connection names a connector no provider serves in tests, so completing it is refused after that (400).",
  },
  {
    path: "mcp/servers/connect",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/mcp-server-accounts.ts:355 "where: { id: account.id, ...personalOrOrganizationItemIn(actor), userId: actor.userId, enabled: true, }," — a named server account must be the caller\'s own; the generated address is refused before any new server is matched',
    reason:
      "The generated server address names a host that does not exist, so every caller is refused when the address is checked (400), before any stored server is looked up.",
  },
  {
    path: "mcp/servers/createForBots",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/mcp.ts:145 "where: { spaceId: owner.spaceId, id: { in: requested } }," — the bots named are looked up in the caller\'s Space (`chooseMcpServerBots`)',
    reason:
      "The generated server address names a host that does not exist, so every caller is refused when the address is checked (400), before the bots are looked up.",
  },
  {
    path: "mcp/servers/addAccount",
    kind: "unreached",
    verifiedByCode:
      "apps/api/src/routes/mcp-server-accounts.ts:109 \"const ownParent = { id: input.id, ...personalOrOrganizationItemIn(actor), userId: actor.userId, };\" — the server is looked up among the caller's own in the caller's Space or organization, before its address is checked",
    reason:
      "The handler found the owner's server; its address names a host that does not exist in a test with no network, so the new account is refused when that address is checked (400).",
  },
  {
    path: "mail/send",
    kind: "unreached",
    verifiedByCode:
      "packages/adapters/src/providers/mail/bot/bot-mail-provider.ts:448 \"where: { id: mailboxId, spaceId: actor.spaceId, userId: actor.userId, archivedAt: null, },\" — the mailbox is a bot of the caller's own in the caller's Space; the email replied to is then read for that bot only",
    reason:
      "The handler found the owner's mailbox; no outgoing email is configured in tests, so the send is refused before the email replied to is looked up (400).",
  },
  {
    path: "mcp/servers/save",
    kind: "unreached",
    verifiedByCode:
      "apps/api/src/routes/mcp.ts:239 \"const existing = await tx.mcpServer.findFirst({ where: { id: input.id, ...managed }, });\" — the server is found among those available in the caller's Space and, for an admin, the organization's",
    reason:
      "The handler found the owner's server; the generated address names a host that does not exist, so the save is refused when the address is checked (400).",
  },
  {
    path: "meetingCalendar/begin",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetingCalendar/select",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetingCalendar/skip",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetingCalendar/removeSeries",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetings/ask",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/meetings/meeting-service.ts:786 "where: { id, spaceId: actor.spaceId, userId: actor.userId }," — a meeting is read only by the person whose it is, in that Space',
    reason:
      "The handler read the owner's meeting transcript; answering needs a connected model, which the world's owner has none of for this (400).",
  },
  {
    path: "meetings/join",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/meetings/meeting-service.ts:777 "where: { id: botId, spaceId: actor.spaceId, archivedAt: null }," — the bot is looked up in the caller\'s Space',
    reason:
      "Meetings are not enabled for any Space in tests, so every caller is refused before the bot is looked up (403).",
  },
  {
    path: "models/setBackups",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/models/model-credentials.ts:21 "export function personalModelIn({ userId, spaceId }: ModelCredentialScope, provider?: string) { return { userId," — a model connection is only ever read for the caller\'s account',
    reason:
      "The world's model connection is a stored row the generated provider does not match, so its owner is told to connect that provider first (400).",
  },
  {
    path: "models/replaceFallback",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/models/model-credentials.ts:21 "export function personalModelIn({ userId, spaceId }: ModelCredentialScope, provider?: string) { return { userId," — a model connection is only ever read for the caller\'s account',
    reason:
      "The world's model connection is a stored row the generated provider does not match, so its owner is told to connect that provider first (400). The change itself is to the caller's own model settings only.",
  },
  {
    path: "mcp/servers/tools",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/integrations/mcp-servers.ts:645 "const server = await deps.prisma.mcpServer.findFirst({ where: { id, ...personalOrManagedOrganizationItemIn(" — the server is looked up among the caller\'s own and those of the organization the caller manages, before it is asked for its tools',
    reason:
      "The handler found the owner's server; its address names a host that does not exist in a test with no network, so asking it for its tools fails for its owner too (503).",
  },
  {
    path: "threads/skipImage",
    kind: "unreached",
    variant: "groupId",
    verifiedByCode:
      'packages/db/src/spaces/groups.ts:451 "async getGroupTarget(actor: Actor, groupId: string) { const group = await prisma.chatGroup.findFirst({ where: { id: groupId, spaceId: actor.spaceId," — the group is read only in the caller\'s Space',
    reason:
      "The owner's picture is in the bot's main chat, none in the group's, so it is not found for its owner either (404); the botId input reaches it.",
  },
  {
    path: "threads/skipImage",
    kind: "unreached",
    variant: "chatBotId+chatId",
    verifiedByCode:
      'apps/api/src/threads/thread-images.ts:22 "const message = await tx.message.findFirst({ where: { id: input.messageId, threadId: target.threadId, role: "user", authorUserId: actor.userId, }," — the message is one the caller wrote, in the chat resolved for the caller',
    reason:
      "The owner's picture is in the bot's main chat, none in the extra chat, so it is not found for its owner either (404); the botId input reaches it.",
  },
  {
    path: "threads/skipImage",
    kind: "unreached",
    variant: "botId+sideThreadId",
    verifiedByCode:
      'apps/api/src/threads/thread-images.ts:22 "const message = await tx.message.findFirst({ where: { id: input.messageId, threadId: target.threadId, role: "user", authorUserId: actor.userId, }," — the message is one the caller wrote, in the chat resolved for the caller',
    reason:
      "The owner's picture is in the bot's main chat, none in the side chat, so it is not found for its owner either (404); the botId input reaches it.",
  },
  {
    path: "voice/connect",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/models/model-credentials.ts:21 "export function personalModelIn({ userId, spaceId }: ModelCredentialScope, provider?: string) { return { userId," — a model connection is only ever read for the caller\'s account',
    reason:
      "The generated voice provider is not one the catalog knows, so every caller is refused before the model connection is looked up (400).",
  },
  {
    path: "organizations/members/remove",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/spaces/organization-members.ts:176 "where: { organizationId, userId, role: { not: GUEST_ROLE }, organization: LIVE_ORGANIZATION }," — the caller\'s own role in the named organization decides (`requireOrganizationManager`)',
    reason:
      "The only person of the owner's organization the inputs can name is the owner, who cannot remove themselves (403).",
  },
  {
    path: "organizations/members/setRole",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/spaces/organization-members.ts:176 "where: { organizationId, userId, role: { not: GUEST_ROLE }, organization: LIVE_ORGANIZATION }," — the caller\'s own role in the named organization decides (`requireOrganizationManager`)',
    reason:
      "The handler found the organization and the caller's role in it; the only person the inputs can name is its owner, whose role cannot change (400).",
  },
  {
    path: "pageReviews/draft",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-collaboration.ts:47 "where: { id: pageId, OR: ownerOnly ? [owner] : [owner, reviewWhere(userId)] }," — the page is found only for its owner or a reader it was shared with',
    reason:
      "The handler found the owner's page; the request id names no revision draft, as the world has none (404).",
  },
  {
    path: "pageReviews/publish",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-collaboration.ts:47 "where: { id: pageId, OR: ownerOnly ? [owner] : [owner, reviewWhere(userId)] }," — the page is found only for its owner or a reader it was shared with',
    reason:
      "The handler found the owner's page; the request id names no revision draft, as the world has none (404).",
  },
  {
    path: "pageReviews/image",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-collaboration.ts:47 "where: { id: pageId, OR: ownerOnly ? [owner] : [owner, reviewWhere(userId)] }," — the page is found only for its owner or a reader it was shared with',
    reason:
      "The handler found the owner's page; the image id names no picture of that version, as the world's page has none (404).",
  },
  {
    path: "pages/readSource",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-collaboration.ts:64 "where: { id: pageId, OR: ownerOnly ? [owner] : [owner, reviewWhere(userId)] }," — the page is found only for its owner or a reader it was shared with',
    reason:
      "The handler found the owner's page; the world's page declares no live source, so its owner is refused with the same code as a foreigner (403 PAGE_SOURCE_FORBIDDEN).",
  },
  {
    path: "threads/retry",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler resolved the owner's chat; the world's run did not fail, so it cannot be retried (409), and it is not a run of the extra chat or the group at all (404).",
  },
  {
    path: "dozoChatContext/compact",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler resolved the owner's chat; the world's chat has nothing after its summary to compact, so its owner is refused (400 dozo_nothing_to_compact).",
  },
  {
    path: "bots/shareTemplate",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/bots/bot-template-shares.ts:62 "where: { id: botId, spaceId: actor.spaceId," — the bot is found only in the caller\'s Space, and only its maker may share it',
    reason:
      "A conflict for the owner too (409): the world names no server admin to review a shared bot, and the generated fingerprint is not the one the owner's sharing state would give.",
  },
  {
    path: "bots/reviewTemplateShare",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/auth/admins.ts:80 "if (!(await isAdmin(deps, userId))) throw new ORPCError("FORBIDDEN", { message: "Admins only" });" — every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403). Its id names a share request, a server-wide record; the generator fills it with the bot's id.",
  },
  ...["threads/send", "threads/sendWithRoutines"].map(
    (path): IsolationExemption => ({
      path,
      kind: "unreached",
      variant: "pointSources",
      verifiedByCode:
        'apps/api/src/threads/point-chat.ts:41 "where: { id: threadId, spaceId, memberBotId: botId, }, select: { memberUserId: true }, }); if ( thread?.memberUserId !== userId ||" — what was picked on screen goes only to the caller\'s own private chat with the bot',
      reason:
        "The bot's main chat is not a private one of its person's, so its owner is refused too (400); the other inputs reach the chat without it.",
    }),
  ),
  ...["groupId", "chatBotId+chatId", "botId+sideThreadId"].map(
    (variant): IsolationExemption => ({
      path: "threads/createReplyPage",
      kind: "unreached",
      variant,
      verifiedByCode:
        'apps/api/src/content/reply-page.ts:59 "where: { threadId, id: messageId, role: "bot" }," — the answer is looked up in the chat resolved for the caller',
      reason:
        "The bot's answer is in its main chat, none in this one, so it is not found for its owner either (404); the botId input reaches it.",
    }),
  ),
  {
    path: "threads/addCartItem",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/threads/thread-cart.ts:108 "const where = { id: input.messageId, threadId };" — the message is looked up in the chat resolved for the caller',
    reason:
      "The handler found the owner's message; it lists no product to buy, so the owner is refused after that (400).",
  },
  {
    path: "spaces/members/setEnrollment",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/spaces/space-members.ts:103 "where: { spaceId_userId: { spaceId: ref.spaceId, userId: ref.userId } }," — only the owner of the Space the input names gets past (`requireSpaceOwner`)',
    reason:
      "P is its organization's default Space, which every member joins by itself, so its owner is told the setting is not available for it.",
  },
  {
    path: "bots/distribute",
    kind: "unreached",
    verifiedByCode:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: quotes the source line as it is written
      'packages/db/src/bots/member-threads.ts:271 "WHERE id = ${botId} AND "spaceId" = ${actor.spaceId} FOR UPDATE" — the bot is looked up in the caller\'s Space (`lockBotForSettings`)',
    reason:
      "The handler found the owner's bot; the person named is already in the Space, so the owner is told that sharing changed (409).",
  },
  {
    path: "computer/keepAwake",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler found the owner's bot and its computer; the tests' computers do not bill while they run, so a timed wake is unavailable for the owner too (400).",
  },
  {
    path: "routines/runFromPage",
    kind: "unreached",
    verifiedByCode:
      "apps/api/src/content/page-routine-action.ts:42 \"where: { id: input.routineId, botId: page.botId, spaceId: actor.spaceId, userId: actor.userId, },\" — the routine must be the caller's own, of the bot of the caller's own page",
    reason:
      "The handler found the owner's page and routine; the generated input does not carry the routine as the page last showed it, so the owner is told it changed (409).",
  },
  {
    path: "meetingCalendar/autoJoin",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/meetings/calendar/calendar-authorization.ts:48 "const connection = await this.options.prisma.meetingCalendarConnection.findFirst({ where: { spaceId, userId }," — only the caller\'s own calendar connection is changed',
    reason:
      "No calendar provider is configured in tests, so every caller is refused before the connection is read (404).",
  },
  {
    path: "meetingCalendar/connectAccount",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-repository.ts:571 "async getBot(actor: Actor, botId: string, options: { includeArchived?: boolean } = {}) { const row = await prisma.bot.findFirst({ where: { id: botId, spaceId: actor.spaceId," — the bot is read only in the caller\'s Space',
    reason:
      "The handler found the owner's bot; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "mcp/servers/createInSpaces",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/spaces/name-claims.ts:28 "where: { userId: actor.userId, spaceId: { in: spaceIds }, space: { deletingAt: null } }," — every Space named must be one the caller is a member of (`assertOwnSpaces`)',
    reason:
      "The generated server address names a host that does not exist, so every caller is refused when the address is checked (400), before the Spaces are looked up.",
  },
  {
    path: "mcp/servers/organizationTools",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/integrations/mcp-servers.ts:691 "where: { id: input.id, organizationId, revision: input.expectedRevision }," — only a server of the organization the caller manages is changed',
    reason:
      "P's server is the owner's own, not the organization's, so the owner is told it changed too (409).",
  },
  {
    path: "messaging/personal/save",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/messaging/personal-linq-installations.ts:222 "if (existing && (existing.userId !== actor.userId || existing.provider !== input.provider)) {" — an existing line is changed only by the person whose it is',
    reason:
      "Personal messaging lines are not configured in tests, so every caller is refused before the line is looked up (400).",
  },
  {
    path: "messaging/personal/remove",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/messaging/personal-linq-installations.ts:304 "where: { id, userId: actor.userId, provider: { in: [...PERSONAL_LINQ_PROVIDERS] }, }," — only the caller\'s own line is found',
    reason:
      "Personal messaging lines are not configured in tests, so every caller is refused before the line is looked up (400).",
  },
];
