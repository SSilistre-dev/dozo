import { FEATURE_EXEMPTIONS } from "./dozo-isolation-feature-exemptions.js";
import { UNREACHED_EXEMPTIONS } from "./dozo-isolation-unreached-exemptions.js";

/**
 * Procedures the isolation matrix does not call, or calls with a known limit, each with the reason.
 * `input`: the generator cannot build a valid input for it, so it is not swept (the matrix fails
 * once it can, so a stale entry is removed). `side-effect`: calling it would break the test world
 * for the caller itself; allowed only for a procedure that names no target (the matrix fails if
 * its input carries an id). `unreached`: still swept, but the owner's own call with the same input
 * does not get through, so a foreign caller's refusal of it proves nothing; `verifiedByCode` then
 * names the filter that keeps foreigners out (`file:line "fragment" — filter`: the file must
 * hold the fragment exactly once, whitespace aside; the line is only where it stood when written),
 * and the matrix fails once the owner gets through. `no-target`: the listed id `fields`
 * name nothing a person keeps (a catalog entry, the caller's own device), so the target's things
 * cannot fill them. `reached-409`: the owner's call answers a conflict, which is listed rather
 * than counted as getting through, with why the handler found the thing first. `distinguishable`:
 * a known finding, a foreigner can tell an existing foreign id from a never-existing one.
 */
export type IsolationExemption = {
  path: string;
  kind: "input" | "side-effect" | "unreached" | "no-target" | "reached-409" | "distinguishable";
  /** For `unreached` and `reached-409`: the one generated input it covers, by its label. */
  variant?: string;
  /** For `no-target`: the id fields that name nothing of the target's. */
  fields?: string[];
  /** For `unreached`: `file:line "fragment" — filter`; the fragment occurs once in the file. */
  verifiedByCode?: string;
  /**
   * For `reached-409`: whether the conflict depends on the computer's state at that moment
   * (starting, busy, stopped), so a run where the owner's call goes through does not make it stale.
   */
  stateDependent?: true;
  reason: string;
};

export const ISOLATION_EXEMPTIONS: readonly IsolationExemption[] = [
  ...FEATURE_EXEMPTIONS,
  ...UNREACHED_EXEMPTIONS,
  {
    path: "skills/start",
    kind: "reached-409",
    reason:
      "The handler found the bot in the caller's Space; the world's own teaching recording is still active when the owner's sweep starts another (\"A teaching session is already active\").",
  },
  {
    path: "models/connect",
    kind: "no-target",
    fields: ["accountId", "gatewayId", "projectId", "modelId", "enabledModelIds"],
    reason:
      "A provider account's, gateway's and project's ids and model names, as the person types them in from the provider: outside values, not stored records of anyone's; `credentialId` names the target's connection.",
  },
  {
    path: "pages/readSource",
    kind: "no-target",
    fields: ["sourceId"],
    reason:
      "A key of the live declaration inside the page's own stored source, not a record of its own: the page is named by `pageId`, which is the target's.",
  },
  {
    path: "pages/followSource",
    kind: "no-target",
    fields: ["sourceId"],
    reason:
      "A key of the live declaration inside the page's own stored source, not a record of its own: the page is named by `pageId`, which is the target's.",
  },
  {
    path: "pages/readCollection",
    kind: "no-target",
    fields: ["sourceId"],
    reason:
      "A key of the list declaration inside the page's own stored source, not a record of its own: the page is named by `pageId`, which is the target's.",
  },
  {
    path: "pages/writeCollection",
    kind: "no-target",
    fields: ["sourceId"],
    reason:
      "A key of the list declaration inside the page's own stored source, not a record of its own: the page is named by `pageId`, which is the target's.",
  },
  {
    path: "computer/downloadFile",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot and its computer in the caller's Space; a download needs the computer running, which it is not at every point of the owner's sweep (\"Start the computer first\").",
  },
  {
    path: "computer/uploadFile",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot and its computer in the caller's Space; the computer is stopped at that point of the owner's sweep (\"Start the computer first\").",
  },
  {
    path: "organizations/invitations/preview",
    kind: "distinguishable",
    reason:
      "Known finding, by design: an invitation's id is the secret of its link, which only the address it is for receives. Whoever holds an id learns that the invitation exists and is for another address (403 against 404), never which address: the answer does not name it (organization-members.ts, OrganizationInvitationEmailError).",
  },
  {
    path: "organizations/invitations/accept",
    kind: "distinguishable",
    reason:
      "Known finding, by design: an invitation's id is the secret of its link, which only the address it is for receives. Whoever holds an id learns that the invitation exists and is for another address (403 against 404), never which address: the answer does not name it (organization-members.ts, OrganizationInvitationEmailError).",
  },
  {
    path: "bots/create",
    kind: "distinguishable",
    reason:
      "Known finding: a bot's id is the client's own choice, so a foreigner's create with an existing bot's id is a conflict (409, naming neither Space nor owner) while a never-used id makes the bot (200): whether a bot id exists anywhere can be told apart.",
  },
  {
    path: "computer/stop",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot's computer in the caller's Space; it is still busy with the owner's previous call (\"Computer is busy\").",
  },
  {
    path: "computer/reset",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot's computer in the caller's Space; it is still busy with the owner's previous call (\"Computer is busy\").",
  },
  {
    path: "computer/release",
    kind: "reached-409",
    reason:
      'The handler found the bot in the caller\'s Space and its computer; the run the input names is not waiting for an answer from the person ("The bot is no longer waiting").',
  },
  {
    path: "models/finishOAuth",
    kind: "reached-409",
    reason:
      'The handler found the sign-in session by its id, Space and person; the outside sign-in it waits for never finished in tests ("Sign-in has not finished yet").',
  },
  {
    path: "bots/unlinkEmailAddress",
    kind: "reached-409",
    reason:
      "The handler found the bot in this Space and checked ownership. The generated address does not match the reserved one, so the stale confirmation is rejected.",
  },
  {
    path: "bots/restoreInstructions",
    kind: "reached-409",
    reason:
      'The handler found the bot in the caller\'s Space; restoring needs the instructions the client last saw, which a generated input cannot know ("Instructions changed").',
  },
  {
    path: "dozoMessages/edit",
    kind: "reached-409",
    reason:
      "The handler found the message in the bot's chat; only the latest message can be changed (MESSAGE_NOT_REVISABLE).",
  },
  {
    path: "dozoMessages/regenerate",
    kind: "reached-409",
    reason:
      "The handler found the message in the bot's chat; only the latest answer can be made again (MESSAGE_NOT_REVISABLE).",
  },
  {
    path: "threads/answer",
    kind: "reached-409",
    reason:
      'The handler found the message; it is not a prompt still waiting for an answer ("This prompt is no longer awaiting an answer").',
  },
  {
    path: "dozoSiteSessions/signInOnDevice",
    kind: "reached-409",
    reason:
      "The owner's paired device runs the CLI agent but offers no browser. The server requires the exact pairing and refuses to start a browser on another computer.",
  },
  {
    path: "dozoSiteSessions/signIn",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot and its computer in the caller's Space; the computer is stopped at that point of the owner's sweep (\"Start the computer first\").",
  },
  {
    path: "dozoSiteSessions/signOut",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot and its computer in the caller's Space; the computer is stopped at that point of the owner's sweep (\"Start the computer first\").",
  },
  {
    path: "computer/recover",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot's computer in the caller's Space; it is still busy with the owner's previous call (\"Computer is busy\").",
  },
  {
    path: "computer/update",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot's computer in the caller's Space; it is still busy with the owner's previous call (\"Computer is busy\").",
  },
  {
    path: "externalConversations/answer",
    kind: "reached-409",
    reason:
      'The handler found the conversation\'s chat for the member who linked it (`ownThread`); no run of that chat waits for an answer, so the owner is told the prompt no longer awaits one ("This prompt is no longer awaiting an answer").',
  },
  {
    path: "agentSkills/update",
    kind: "reached-409",
    reason:
      "The handler found the skill in the caller's Space; the generated new name is taken by the skill the owner's own create made earlier in the sweep.",
  },
  {
    path: "dozoAdmin/accessGrants/update",
    kind: "no-target",
    fields: ["id"],
    reason:
      "An access grant: a server-wide record a server admin keeps for an email address, owned by no Space or person in the world.",
  },
  {
    path: "dozoAdmin/accessGrants/delete",
    kind: "no-target",
    fields: ["id"],
    reason:
      "An access grant: a server-wide record a server admin keeps for an email address, owned by no Space or person in the world.",
  },
  {
    path: "accessGrants/revoke",
    kind: "no-target",
    fields: ["id"],
    reason:
      "An access grant: a server-wide record a server admin keeps for an email address, owned by no Space or person in the world.",
  },
  {
    path: "marketplace/review",
    kind: "no-target",
    fields: ["id"],
    reason:
      "A plugin submission to the server's marketplace: a server-wide record only a server admin reviews, owned by no Space or person in the world.",
  },
  {
    path: "pageApps/remove",
    kind: "no-target",
    fields: ["appId"],
    reason:
      "An installed page app, which exists only once its owner's device holds the token issued at install, so no record of the target's fills it. The delete is filtered by the caller's own user id and answers the same for any id, so a foreign id removes nothing and tells nothing.",
  },
  {
    path: "dozoCliAccounts/saveAgent",
    kind: "no-target",
    fields: ["id"],
    reason:
      "A person's own agent, which exists only on a server the desktop app runs on that person's computer and that serves only them; the test world's server is not one, so no target has one. Every read and write of one is filtered by the caller's own user id.",
  },
  {
    path: "dozoCliAccounts/removeAgent",
    kind: "no-target",
    fields: ["id"],
    reason:
      "A person's own agent, which exists only on a server the desktop app runs on that person's computer and that serves only them; the test world's server is not one, so no target has one. Every read and write of one is filtered by the caller's own user id.",
  },
  {
    path: "dozoTeach/removeTarget",
    kind: "no-target",
    fields: ["targetId"],
    reason:
      "The number of one click's picture inside the taught skill that `skillId` names; `skillId` is filled with the target's skill, so the target is named through it.",
  },
  {
    path: "models/setMedia",
    kind: "no-target",
    fields: ["modelId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's; `credentialId` names the target's connection.",
  },
  {
    path: "spacePolicy/save",
    kind: "no-target",
    fields: ["modelId"],
    reason:
      "A model's name in a provider's catalog, the one every bot in the caller's Space runs: the policy is the Space owner's own row, saved only for the caller's own Space.",
  },
  {
    path: "models/deployment/update",
    kind: "no-target",
    fields: ["modelId"],
    reason:
      "A model's name in a provider's catalog, for the server's own default model: a server-wide setting an admin keeps, owned by no Space or person in the world.",
  },
  {
    path: "mcp/servers/createForBots",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id the person types in for a tool server: an outside provider's value, not a stored record; `botIds` name the target's bots.",
  },
  {
    path: "mcp/servers/save",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id the person types in for a tool server: an outside provider's value, not a stored record; `id` names the target's server.",
  },
  {
    path: "threads/nativeCalendarClaim",
    kind: "no-target",
    fields: ["id", "attemptId"],
    reason:
      "`attemptId` is made up by the phone for one try; `id` is a request for the calendar of the caller's own phone, bound to one native session of that phone and to a running chat of the caller's: the world signs in on the web, which has no native session, so no request can exist (apps/api/src/routes/threads.ts, calendarDevice).",
  },
  {
    path: "threads/nativeCalendarResult",
    kind: "no-target",
    fields: ["id", "attemptId"],
    reason:
      "`attemptId` is made up by the phone for one try; `id` is a request for the calendar of the caller's own phone, bound to one native session of that phone and to a running chat of the caller's: the world signs in on the web, which has no native session, so no request can exist (apps/api/src/routes/threads.ts, calendarDevice).",
  },
  {
    path: "devices/result",
    kind: "no-target",
    fields: ["invocationId"],
    reason:
      "A bot's request to the caller's own paired phone, answered by that phone with its own credential (`deviceToken`), bound to the native sign-in that paired it: the world signs in on the web and pairs no phone, so no request can exist. The request is looked up under the phone the credential names (`submitDeviceResult`, packages/adapters/src/devices/execution/device-invocations.ts).",
  },
  {
    path: "meetingCalendar/select",
    kind: "no-target",
    fields: ["eventId"],
    reason:
      "An event of the person's connected outside calendar, named by the calendar provider's own id, not a stored record; `botId` names the target's bot, looked up first.",
  },
  {
    path: "meetingCalendar/skip",
    kind: "no-target",
    fields: ["eventId"],
    reason:
      "An event of the person's connected outside calendar, named by the calendar provider's own id, not a stored record; `botId` names the target's bot, looked up first.",
  },
  {
    path: "meetingCalendar/removeSeries",
    kind: "no-target",
    fields: ["eventId"],
    reason:
      "An event of the person's connected outside calendar, named by the calendar provider's own id, not a stored record; `botId` names the target's bot, looked up first.",
  },
  {
    path: "pageReviews/comment",
    kind: "no-target",
    fields: ["submissionId"],
    reason:
      "A random id the client makes up for one comment submission, so a repeat is told from a new one; it names nothing stored until the comment exists, and `pageId` names the target's page.",
  },
  {
    path: "pageReviews/draft",
    kind: "no-target",
    fields: ["requestId"],
    reason:
      "A revision request of a comment on the page that `pageId` names, looked up under that page; `pageId` is filled with the target's page, so the target is named through it. A request needs a model to draft it, which the world has none of.",
  },
  {
    path: "pageReviews/publish",
    kind: "no-target",
    fields: ["requestId"],
    reason:
      "A revision request of a comment on the page that `pageId` names, looked up under that page; `pageId` is filled with the target's page, so the target is named through it. A request needs a model to draft it, which the world has none of.",
  },
  {
    path: "pageReviews/image",
    kind: "no-target",
    fields: ["imageId"],
    reason:
      "A picture of the page version that `pageId` and `version` name, looked up under that version; `pageId` is filled with the target's page, so the target is named through it. A picture needs stored bytes the world has none of.",
  },
  {
    path: "models/setRole",
    kind: "no-target",
    fields: ["modelId", "creditOfferingId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's. A hosted-credit offering is one the server's own configuration lists, not a stored record of anyone's.",
  },
  {
    path: "models/replaceFallback",
    kind: "no-target",
    fields: ["modelId", "creditOfferingId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's; `credentialId` names the target's connection. A hosted-credit offering is one the server's own configuration lists, not a stored record of anyone's.",
  },
  {
    path: "mcp/defaultClients/save",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id a server admin types in for a provider, kept in the server's own settings: an outside provider's value, owned by no Space or person in the world.",
  },
  {
    path: "models/setBackups",
    kind: "no-target",
    fields: ["modelId", "creditOfferingId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's. A hosted-credit offering is one the server's own configuration lists, not a stored record of anyone's.",
  },
  {
    path: "dozoBotModelBackups/set",
    kind: "no-target",
    fields: ["modelId", "creditOfferingId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's; `botId` names the target's bot and `credentialId` the target's connection. A hosted-credit offering is one the server's own configuration lists, not a stored record of anyone's.",
  },
  {
    path: "models/beginOAuth",
    kind: "no-target",
    fields: ["modelId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's.",
  },
  {
    path: "models/setDefault",
    kind: "no-target",
    fields: ["modelId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's.",
  },
  {
    path: "models/saveModelSettings",
    kind: "no-target",
    fields: ["modelId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's.",
  },
  {
    path: "routines/create",
    kind: "no-target",
    fields: ["modelId", "accountId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's; and a connected app trigger account: the world configures no trigger provider, so it holds none of anyone's to fill it with, and the route takes only an account of the caller's own in the caller's Space (assertAppTriggerSubscriptions in apps/api/src/routes/routines.ts).",
  },
  {
    path: "routines/update",
    kind: "no-target",
    fields: ["modelId", "accountId"],
    reason:
      "A model's name in a provider's catalog (what to run), not a stored record of anyone's; and a connected app trigger account: the world configures no trigger provider, so it holds none of anyone's to fill it with, and the route takes only an account of the caller's own in the caller's Space (assertAppTriggerSubscriptions in apps/api/src/routes/routines.ts).",
  },
  {
    path: "bots/update",
    kind: "no-target",
    fields: ["voiceId", "modelId"],
    reason:
      "A voice and a model by their names in a provider's catalog, not stored records of anyone's; `botId` names the target's bot.",
  },
  {
    path: "voice/connect",
    kind: "no-target",
    fields: ["voiceId"],
    reason: "A voice by its name in the voice provider's catalog, not a stored record of anyone's.",
  },
  {
    path: "voice/setVoice",
    kind: "no-target",
    fields: ["voiceId"],
    reason: "A voice by its name in the voice provider's catalog, not a stored record of anyone's.",
  },
  {
    path: "voice/prepare",
    kind: "no-target",
    fields: ["voiceId"],
    reason: "A voice by its name in the voice provider's catalog, not a stored record of anyone's.",
  },
  {
    path: "bots/createFromTemplate",
    kind: "no-target",
    fields: ["templateId"],
    reason: "A bot template's slug from the server's built-in template catalog.",
  },
  {
    path: "computer/releaseInterrupted",
    kind: "no-target",
    fields: ["id"],
    reason:
      "An interrupted computer job's id; the handler answers FORBIDDEN to every caller before it reads its input (apps/api/src/routes/computer.ts, releaseInterrupted).",
  },
  {
    path: "mcp/servers/create",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id the person types in for a tool server: an outside provider's value, not a stored record.",
  },
  {
    path: "mcp/servers/update",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id the person types in for a tool server: an outside provider's value, not a stored record.",
  },
  {
    path: "mcp/servers/addAccount",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id the person types in for the new account: an outside provider's value, not a stored record; `id` names the target's server.",
  },
  {
    path: "collections/create",
    kind: "no-target",
    fields: ["id", "groupByFieldId", "sortByFieldId", "visibleFieldIds"],
    reason:
      "The ids of the new collection's own fields, options and views, which the person makes up inside the input (packages/contracts/src/artifacts/collections.ts): keys within one collection, not stored records; `targetCollectionId` names the target's collection.",
  },
  {
    path: "collections/update",
    kind: "no-target",
    fields: ["id", "groupByFieldId", "sortByFieldId", "visibleFieldIds"],
    reason:
      "The ids of the collection's own fields, options and views, which the person makes up inside the input (packages/contracts/src/artifacts/collections.ts): keys within one collection, not stored records; `collectionId` and `targetCollectionId` name the target's collection.",
  },
  {
    path: "onboarding/choose",
    kind: "no-target",
    fields: ["optionId"],
    reason: "One of onboarding's fixed choices, from the server's own list.",
  },
  {
    path: "onboarding/appConnected",
    kind: "no-target",
    fields: ["connectorId"],
    reason:
      "An app's id in the integrations catalog (the product's catalog data), not a stored record of anyone's.",
  },
  {
    path: "connections/catalog",
    kind: "no-target",
    fields: ["connectorId"],
    reason:
      "An app's id in the integrations catalog (the product's catalog data), not a stored record of anyone's.",
  },
  {
    path: "connections/begin",
    kind: "no-target",
    fields: ["connectorId"],
    reason:
      "An app's id in the integrations catalog (the product's catalog data), not a stored record of anyone's.",
  },
  {
    path: "connections/tools",
    kind: "no-target",
    fields: ["connectorId"],
    reason:
      "An app's id in the integrations catalog (the product's catalog data), not a stored record of anyone's.",
  },
  {
    path: "connections/beginForOrganization",
    kind: "no-target",
    fields: ["connectorId"],
    reason:
      "An app's id in the integrations catalog (the product's catalog data), not a stored record of anyone's.",
  },
  {
    path: "mcp/servers/createForOrganization",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id the person types in for a tool server: an outside provider's value, not a stored record.",
  },
  {
    path: "models/organizationConnections/create",
    kind: "no-target",
    fields: ["accountId", "gatewayId", "projectId", "modelId", "enabledModelIds", "credentialId"],
    reason:
      "A provider account's, gateway's and project's ids and model names, as the admin types them in from the provider: outside values, not stored records of anyone's. `credentialId` is `z.never()`: the input refuses any value, as a new organization connection never reuses a person's own.",
  },
  {
    path: "notifications/registerCallPush",
    kind: "no-target",
    fields: ["deviceId", "voipAppId"],
    reason:
      "The caller's own phone's id, which the phone makes up and sends to register itself, and the id of the app build it runs.",
  },
  {
    path: "aiConsent/allow",
    kind: "reached-409",
    reason:
      "The handler read the page's review settings as the caller first (aiConsentStatus with the page id, which only the page's owner or a reviewer passes); the generated scope and version are not the ones that review showed (\"AI data sharing changed. Review it again.\").",
  },
  {
    path: "aiConsent/decline",
    kind: "reached-409",
    reason:
      "The handler read the page's review settings as the caller first (aiConsentStatus with the page id, which only the page's owner or a reviewer passes); the generated scope, version and recipient keys are not the ones that review showed (\"AI data sharing changed. Review it again.\").",
  },
  {
    path: "organizations/invitations/accept",
    kind: "reached-409",
    reason:
      'The handler found the invitation, which is to the owner\'s own address; the owner is already a member of the organization it invites to ("They are already a member").',
  },
  {
    path: "pageReviews/grant",
    kind: "reached-409",
    reason:
      'The handler found the page as its owner (reviewAccess); the world\'s page is not shared with specific people, so nobody can be added ("Choose Specific people before adding someone").',
  },

  {
    path: "threads/answerToolQuestion",
    kind: "reached-409",
    reason:
      "The handler resolved the chat for the caller (resolveThreadTarget) and looked for the message's question in it; the world's message holds no open question (\"This question is no longer open\").",
  },
  {
    path: "mcp/servers/createInSpaces",
    kind: "no-target",
    fields: ["clientId"],
    reason:
      "The OAuth client id the person types in for a tool server: an outside provider's value, not a stored record; `spaceIds` name the target's Space.",
  },
  {
    path: "analytics/changelog",
    kind: "no-target",
    fields: ["entryId"],
    reason: "An entry of the product's changelog, which ships in the code: no record of anyone's.",
  },
  {
    path: "preferences/update",
    kind: "no-target",
    fields: ["dismissChangelogIds"],
    reason:
      "Entries of the product's changelog, which ships in the code: only its own ids are kept, on the caller's own preferences.",
  },
  {
    path: "voice/lookupVoice",
    kind: "no-target",
    fields: ["voiceId"],
    reason:
      "A voice's id in the voice provider's own catalog, read with the caller's own voice connection: an outside value, not a stored record.",
  },
  {
    path: "botAvatars/createDesigner",
    kind: "no-target",
    fields: ["requestId"],
    reason:
      "An id the client makes up so a repeat finds the bot its first request made; it is looked up together with the caller's own id (apps/api/src/routes/bot-avatars.ts), so another person's names nothing.",
  },
  {
    path: "capabilities/deviceFlow/begin",
    kind: "no-target",
    fields: ["presetId"],
    reason: "A sign-in preset of the product's own catalog, not a stored record of anyone's.",
  },
  {
    path: "threads/answer",
    kind: "no-target",
    fields: ["approvalEffectId", "selectedIds"],
    reason:
      "The approval the client saw, compared only with the card the message holds (packages/db/src/threads/thread-ask.ts), and the options picked on a multiple-choice card, keys of that card's own options; `messageId` and `runId` name the card, in the chat resolved for the caller.",
  },
  {
    path: "externalConversations/answer",
    kind: "no-target",
    fields: ["approvalEffectId", "selectedIds"],
    reason:
      "The approval the client saw, compared only with the card the message holds (packages/db/src/threads/thread-ask.ts), and the options picked on a multiple-choice card, keys of that card's own options; the card is found in the conversation of the member who linked it.",
  },
  {
    path: "computer/restart",
    kind: "reached-409",
    stateDependent: true,
    reason:
      "The handler found the bot's computer in the caller's Space; it can still be busy with the owner's previous call (\"Computer is busy\").",
  },
];
