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
      'apps/api/src/routes/models.ts:287 "connectModelCredential(context.actor, input, context.signal)" — the connection to replace is looked up for the caller\'s actor',
    reason:
      "The world's model connection is a stored row the generated provider does not match, so its owner is told it is not found (404).",
  },
  {
    path: "connections/reconnectOrganization",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/integrations/connection-complete.ts:375 "const row = await findManagedConnection(deps.prisma, context.actor, connectionId);" — the connection is one of the caller\'s own or of the organization the caller manages',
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
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/rename",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/setPlan",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/endSessions",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/setSuspended",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/deleteUser",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "dozoAdmin/ban",
    kind: "unreached",
    variant: "option 0",
    verifiedByCode:
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403), before the account is looked up.",
  },
  {
    path: "artifacts/get",
    kind: "unreached",
    variant: "groupId",
    verifiedByCode:
      'apps/api/src/routes/content.ts:81 "groupRepos.getGroupTarget(context.actor, input.groupId)" \u2014 the group is looked up in the caller\'s Space',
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
      "apps/api/src/content/artifact-markup.ts:88 \"const original = await findClientArtifact(deps.prisma, actor, {\" \u2014 the picture is looked up in the caller's Space and, named with a group, in that group's chat",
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
      "apps/api/src/routes/threads.ts:288 \"react: authed.threads.react.handler(async ({ context, input }) => { const target = await resolveThreadTarget(deps.prisma, context.actor, input);\" \u2014 the group's chat is resolved in the caller's Space",
    reason:
      "P's messages live in the bot's chats, none in the group's, so the message is not found for its owner either (404); the botId and chat inputs reach it.",
  },
  ...["threads/send", "threads/sendWithRoutines"].map(
    (path): IsolationExemption => ({
      path,
      kind: "unreached",
      variant: "groupId",
      verifiedByCode:
        "apps/api/src/threads/thread-send.ts:41 \"const target = await dozoMeetingTarget( deps.prisma, actor, input, await resolveThreadTarget(deps.prisma, actor, input), );\" \u2014 the group's chat is resolved in the caller's Space",
      reason:
        "The input's only words are a quote of P's message, which lives in the bot's chat, none in the group's: the quote is left out, so the send carries nothing for its owner either (400); the botId input reaches it.",
    }),
  ),
  {
    path: "threads/markUnread",
    kind: "unreached",
    variant: "groupId+messageId",
    verifiedByCode:
      "apps/api/src/routes/threads.ts:639 \"markUnread: authed.threads.markUnread.handler(async ({ context, input }) => { const target = await resolveThreadTarget(deps.prisma, context.actor, input);\" \u2014 the group's chat is resolved in the caller's Space",
    reason:
      "P's messages live in the bot's chats, none in the group's, so the message is not found for its owner either (404); the botId input reaches it.",
  },
  {
    path: "spaces/remove",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/spaces.ts:121 "remove: authed.spaces.remove.handler(({ context, input }) => asMemberOf(deps.prisma, context.actor, input.spaceId" \u2014 only a member of the named Space gets past',
    reason: "P is A's default Space, which cannot be deleted (400).",
  },
  {
    path: "spaces/members/remove",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/spaces.ts:155 "remove: authed.spaces.members.remove.handler(({ context, input }) => asMemberOf(deps.prisma, context.actor, input.spaceId" \u2014 only a member of the named Space gets past',
    reason: "P's only member is A, its owner, who cannot be removed (400).",
  },
  {
    path: "spaces/members/leave",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/spaces.ts:176 "leave: authed.spaces.members.leave.handler(({ context, input }) => asMemberOf(deps.prisma, context.actor, input.spaceId" \u2014 only a member of the named Space gets past',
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
      'apps/api/src/email/bot-email-address.ts:110 "claimEmailAddress: authed.bots.claimEmailAddress.handler(async ({ context, input }) => { const bot = await repos.getBot(context.actor, input.botId);" \u2014 the bot is looked up in the caller\'s Space',
    reason:
      "The test server receives no email, so every caller is refused before the bot is looked up (400).",
  },
  {
    path: "messaging/installations/start",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/messaging.ts:30 "deps.messagingInstallations.start(context.actor, input.botId)" \u2014 the provider gets the caller\'s actor; no provider runs in tests',
    reason:
      "No messaging app installation provider is configured in tests, so every caller is refused before the bot is looked up (400).",
  },
  {
    path: "dozoModelPool/set",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/dozo-model-pool.ts:27 "setDozoModelPool(poolDeps, context.actor.userId, input)" \u2014 the connection is looked up by the caller\'s own account',
    reason:
      "The world's model connection is a stored row without a working provider, which cannot hand over to another (400).",
  },
  {
    path: "models/setRole",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/routes/models.ts:216 "if (primary) await validateRoleChoices(context.actor, role, [primary], reads);" \u2014 the choices are checked against the caller\'s own connections (the backups the same way on the next line)',
    reason:
      "The world's model connection has no provider set up, so the owner's choice is refused (400).",
  },
  {
    path: "dozoBotModelBackups/set",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/dozo-bot-model-backups.ts:21 "set: authed.dozoBotModelBackups.set.handler(async ({ context, input }) => { const bot = await repos.getBot(context.actor, input.botId);" \u2014 the bot is looked up in the caller\'s own Space before anything is read or written',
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
      'apps/api/src/routes/models.ts:376 "const target = await modelConnectionTarget( deps, context.actor," \u2014 the connection is looked up for the caller\'s actor (next lines)',
    reason:
      "The world's model connection is not one an outside sign-in can renew (404 for its owner too).",
  },
  {
    path: "models/submitOAuthCode",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/routes/models.ts:416 ".submit(input.loginId, context.actor" \u2014 the sign-in session is looked up for the caller\'s actor',
    reason:
      "The world's sign-in session never reached the outside provider, so its owner is told to start again (400).",
  },
  {
    path: "models/saveModelSettings",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/routes/models.ts:631 "saveConnectionModelSettings(deps, context.actor, input)" \u2014 the connection is looked up for the caller\'s actor',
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
      "apps/api/src/routes/mcp.ts:440 \"return await mcpOAuth.begin({ ...input, redirectUri: expectedRedirect, spaceId: actor.spaceId, userId: actor.userId, });\" \u2014 the server and session are the caller's Space's",
    reason:
      "Beginning a sign-in reaches the tool server's address, which a test with no network has not (400).",
  },
  {
    path: "mcp/oauth/complete",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/routes/mcp.ts:621 "await mcpOAuth.complete({ ...input, spaceId: context.actor.spaceId," \u2014 the session is looked up in the caller\'s Space',
    reason: "The world's sign-in session holds a placeholder the server cannot open (400).",
  },
  {
    path: "messaging/link/start",
    kind: "unreached",

    verifiedByCode:
      'packages/db/src/messaging/messaging.ts:220 "space: { memberships: { some: { userId } } }," \u2014 the bot must be in a Space the caller is in, and the caller\'s own or a private one (`messagingLinkableBotsWhere`)',
    reason:
      "The world already linked the bot to a messaging identity, so its owner is told to unlink it first (400).",
  },
  {
    path: "dozoFeedback/send",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/dozo-feedback.ts:96 "failedRuns(deps.prisma, context.actor, now(), input.diagnostics.runIds)" \u2014 named runs are read through the caller\'s actor',
    reason: "Feedback needs a receiving address and mail, which tests do not set up (404).",
  },
  {
    path: "dozoAdmin/stopComputer",
    kind: "unreached",

    verifiedByCode:
      'apps/api/src/dozo-admin-scope.ts:38 "await requireAdmin(deps, context.actor.userId);" \u2014 every admin procedure refuses a caller who is not a server admin',
    reason: "A server admin's procedure: no person in the world is a server admin (403).",
  },
  {
    path: "connections/revoke",
    kind: "unreached",

    verifiedByCode:
      "apps/api/src/integrations/connection-flows.ts:540 \"const snapshot = await findManagedConnection(deps.prisma, context.actor, input.connectionId);\" — the connection is the caller's own in the caller's Space, or one of the organization the caller manages",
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
        'apps/api/src/routes/credential-providers.ts:99 "const connection = await loadConnection(store, actor.userId, connectionId);" — the connection is read from the caller\'s own account',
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
      'apps/api/src/routes/messaging.ts:43 "deps.messagingInstallations.remove(context.actor, input.id)" \u2014 the provider gets the caller\'s actor',
    reason:
      "No messaging app installation provider is configured in tests, so every caller is refused before the installation is looked up (400).",
  },
  {
    path: "messaging/installations/setBot",
    kind: "unreached",
    verifiedByCode:
      "apps/api/src/routes/messaging.ts:59 \"deps.messagingInstallations.setBot(context.actor, input.id, input.botId)\" \u2014 the provider gets the caller's actor: the workspace is looked up under the caller's own account and the bot among the caller's own in that workspace's Space",
    reason:
      "No messaging app installation provider is configured in tests, so every caller is refused before the installation is looked up (400).",
  },
  {
    path: "computer/restoreHomeVersion",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/computer.ts:406 "restoreHomeVersion: authed.computer.restoreHomeVersion.handler(async ({ context, input }) => { const computer = (await getComputerBot(deps, context.actor, input.botId)).computer;" — the bot is read for the caller\'s actor (`repos.getBot` in `getComputerBot`) before anything else',
    reason:
      "The handler found the bot and its computer in the caller's Space; the world's computer keeps no earlier versions of its home, so the owner is refused after that (400).",
  },
  {
    path: "connections/complete",
    kind: "unreached",
    verifiedByCode:
      "apps/api/src/integrations/connection-complete.ts:45 \"const existing = await findManagedConnection(deps.prisma, context.actor, input.connectionId);\" — the connection is the caller's own in the caller's Space, or one of the organization the caller manages",
    reason:
      "The handler found the owner's connection; the world's connection names a connector no provider serves in tests, so completing it is refused after that (400).",
  },
  {
    path: "mcp/servers/connect",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/integrations/mcp-servers.ts:116 "throw new ConnectionSetupError("Connector URL host could not be found", { cause: error });" — the generated address is refused for every caller before any server row is read; the rows it then reads are availableInSpace(actor)',
    reason:
      "The generated server address names a host that does not exist, so every caller is refused when the address is checked (400), before any stored server is looked up.",
  },
  {
    path: "mcp/servers/createForBots",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/mcp.ts:71 "if (botIds) await chooseMcpServerBots(tx, actor, row.id, botIds);" — the bots are chosen as the caller\'s actor, after the address check',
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
      'apps/api/src/meetings/calendar/calendar-routes.ts:45 "async ({ context: { actor, sessionId }, input }) => { await repos.getBot(actor, input.botId); return configured().authorization.begin(" — the bot is read for the caller\'s actor first',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetingCalendar/select",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/meetings/calendar/calendar-routes.ts:72 "select: authed.meetingCalendar.select.handler(async ({ context: { actor }, input }) => { await repos.getBot(actor, input.botId);" — the bot is read for the caller\'s actor first',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetingCalendar/skip",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/meetings/calendar/calendar-routes.ts:47 "await repos.getBot(actor, input.botId); await configured().updateSelection(actor, input.botId, input.eventId, "skip");" — the bot is read for the caller\'s actor first',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetingCalendar/removeSeries",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/meetings/calendar/calendar-routes.ts:47 "await repos.getBot(actor, input.botId); await configured().updateSelection(actor, input.botId, input.eventId, "removeSeries");" — the bot is read for the caller\'s actor first',
    reason:
      "The handler found the bot in the caller's Space; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "meetings/ask",
    kind: "unreached",
    verifiedByCode:
      "apps/api/src/meetings/meeting-routes.ts:8 \"const { turns, botId } = await requireMeetings().transcript(context.actor, input.id);\" — the meeting's transcript is read for the caller's actor first",
    reason:
      "The handler read the owner's meeting transcript; answering needs a connected model, which the world's owner has none of for this (400).",
  },
  {
    path: "meetings/join",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/meetings/meeting-routes.ts:20 "requireMeetings().join(context.actor, input.botId, input.url, input.shareTranscript)" — the meeting service gets the caller\'s actor',
    reason:
      "Meetings are not enabled for any Space in tests, so every caller is refused before the bot is looked up (403).",
  },
  {
    path: "models/setBackups",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/context.ts:94 "throw new ORPCError("BAD_REQUEST", { message: "Connect that model provider first" });" — the connection is looked up with findConnectedModelCredential for the caller\'s actor just above',
    reason:
      "The world's model connection is a stored row the generated provider does not match, so its owner is told to connect that provider first (400).",
  },
  {
    path: "models/replaceFallback",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/context.ts:579 "throw new ORPCError("BAD_REQUEST", { message: "Connect that model provider first" });" — the connection is looked up with findConnectedModelCredential for the caller\'s actor just above',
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
      "apps/api/src/routes/threads.ts:364 \"skipImage: authed.threads.skipImage.handler(async ({ context, input }) => { const { actor } = context; const target = await resolveThreadTarget(deps.prisma, actor, input);\" — the group's chat is resolved in the caller's Space",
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
    path: "models/setMedia",
    kind: "unreached",
    verifiedByCode:
      'packages/adapters/src/media/media-model-choices.ts:144 "const connection = (await mediaConnections(prisma, target)).find( (item) => item.id === choice.credentialId, );" — the connection is found among the caller\'s own',
    reason:
      "The world's model connection offers no media models, so its owner is told the model is not available on it (400).",
  },
  {
    path: "voice/connect",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/calls/voice.ts:147 "if (!isVoiceProviderId(input.provider)) { throw new ORPCError("BAD_REQUEST", { message: "Unknown voice provider." }); } const previous =" — the generated provider is refused for every caller before the model connection is read; resolveVoiceKey then reads it by the caller\'s user id',
    reason:
      "The generated voice provider is not one the catalog knows, so every caller is refused before the model connection is looked up (400).",
  },
  {
    path: "organizations/members/remove",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/spaces/organization-members.ts:81 "if (input.memberUserId === input.userId) throw new OrganizationAdminRequiredError();" — removing oneself is refused; anyone else goes through requireManager, which reads the caller\'s own role in the organization',
    reason:
      "The only person of the owner's organization the inputs can name is the owner, who cannot remove themselves (403).",
  },
  {
    path: "organizations/members/setRole",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/spaces/organization-members.ts:81 "if (target === "owner") throw new OrganizationOwnerUnchangeableError();" — reached only after requireManager read the caller\'s own role in the organization',
    reason:
      "The handler found the organization and the caller's role in it; the only person the inputs can name is its owner, whose role cannot change (400).",
  },
  {
    path: "pageReviews/draft",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-collaboration.ts:47 "where: { id: pageId, OR: ownerOnly ? [owner] : [owner, reviewWhere(userId)] }," — the page is found only for its owner or a reviewer it was granted to',
    reason:
      "The handler found the owner's page; the request id names no revision draft, as the world has none (404).",
  },
  {
    path: "pageReviews/publish",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-collaboration.ts:47 "where: { id: pageId, OR: ownerOnly ? [owner] : [owner, reviewWhere(userId)] }," — the page is found only for its owner or a reviewer it was granted to',
    reason:
      "The handler found the owner's page; the request id names no revision draft, as the world has none (404).",
  },
  {
    path: "pageReviews/image",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-collaboration.ts:47 "where: { id: pageId, OR: ownerOnly ? [owner] : [owner, reviewWhere(userId)] }," — the page is found only for its owner or a reviewer it was granted to',
    reason:
      "The handler found the owner's page; the image id names no picture of that version, as the world's page has none (404).",
  },
  {
    path: "pages/readSource",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/content/page-source.ts:70 "const stored = await readPageReview(prisma, viewer, input.pageId, async (tx, access) => {" — the page is read through reviewAccess, which finds it only for its owner or a reviewer it was granted to',
    reason:
      "The handler found the owner's page; the world's page declares no live source, so its owner is refused with the same code as a foreigner (403 PAGE_SOURCE_FORBIDDEN).",
  },
  {
    path: "threads/retry",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/threads.ts:371 "retry: authed.threads.retry.handler(async ({ context, input }) => { const { actor } = context; const target = await resolveThreadTarget(deps.prisma, actor, input);" — the chat is resolved for the caller\'s actor first',
    reason:
      "The handler resolved the owner's chat; the world's run did not fail, so it cannot be retried (409), and it is not a run of the extra chat or the group at all (404).",
  },
  {
    path: "dozoChatContext/compact",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/dozo-chat-context.ts:155 "const target = await resolveThreadTarget( deps.prisma, actor," — the chat is resolved for the caller\'s actor first',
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
      'apps/api/src/routes/bot-templates.ts:52 "reviewTemplateShare: authed.bots.reviewTemplateShare.handler(async ({ context, input }) => { await requireAdmin(deps, context.actor.userId);" — only a server admin reviews a shared bot',
    reason:
      "A server admin's procedure: no person in the world is a server admin, so the owner is refused at the admin check too (403). Its id names a share request, a server-wide record; the generator fills it with the bot's id.",
  },
  ...["threads/send", "threads/sendWithRoutines"].map(
    (path): IsolationExemption => ({
      path,
      kind: "unreached",
      variant: "pointSources",
      verifiedByCode:
        'apps/api/src/threads/point-chat.ts:42 "where: { id: threadId, spaceId, memberBotId: botId, }, select: { memberUserId: true }," — what was picked on screen goes only to the caller\'s own private chat with the bot, after the chat itself is resolved for the caller',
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
      'packages/db/src/spaces/space-enrollment.ts:44 "await requireSpaceOwner(tx, input); const [space]" — only the owner of the Space the input names gets past this, before the Space is read',
    reason:
      "P is its organization's default Space, which every member joins by itself, so its owner is told the setting is not available for it.",
  },
  {
    path: "bots/distribute",
    kind: "unreached",
    verifiedByCode:
      'packages/db/src/bots/bot-access.ts:319 "const bot = await lockBotForSettings(tx, actor, input.botId); if (!added" — the bot is looked up in the caller\'s Space, once the caller is known to own the Space and to manage its organization',
    reason:
      "The handler found the owner's bot; the person named is already in the Space, so the owner is told that sharing changed (409).",
  },
  {
    path: "computer/keepAwake",
    kind: "unreached",
    verifiedByCode:
      "apps/api/src/computers/computer-control.ts:706 \"const bot = await getComputerBot(deps, actor, input.botId); await assertCanChangeBot(deps.prisma, actor, bot); const { computer } = bot; if (!computer || computer.id !== input.computerId)\" — the bot is looked up in the caller's Space, for someone who may change it, and the computer must be that bot's",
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
      'packages/adapters/src/meetings/calendar/calendar-service.ts:193 "const connection = await this.authorization.connection(actor); if (!connection?.externalCalendarId || connection.disconnecting) throw new ClientError("CONFLICT", "Connect a calendar first."); const backup" — only the caller\'s own calendar connection is changed',
    reason:
      "No calendar provider is configured in tests, so every caller is refused before the connection is read (404).",
  },
  {
    path: "meetingCalendar/connectAccount",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/meetings/calendar/calendar-routes.ts:77 "connectAccount: authed.meetingCalendar.connectAccount.handler( async ({ context: { actor }, input }) => { await repos.getBot(actor, input.botId);" — the bot is looked up in the caller\'s Space first',
    reason:
      "The handler found the owner's bot; no calendar provider is configured in tests, so the owner is refused after that (404).",
  },
  {
    path: "mcp/servers/createInSpaces",
    kind: "unreached",
    verifiedByCode:
      'apps/api/src/routes/mcp.ts:198 "await assertOwnSpaces(tx, actor, spaceIds);" — every Space named must be one the caller is a member of',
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
