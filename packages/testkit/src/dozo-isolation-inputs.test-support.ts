// The isolation matrix's inputs: every procedure of the contract, and for each one valid inputs
// that name a target's things, read from its input schema. A new procedure gets inputs by itself.
import { appContract } from "@rakazo/contracts/app-contract";
import type { Target as BaseTarget } from "./dozo-isolation.test-support.js";

/** Records used only by the full RPC sweep, alongside the shared HTTP fixtures. */
type PoolKey =
  | keyof BaseTarget["ids"]
  | "cardMessageId"
  | "eraseComputerId"
  | "eventServerId"
  | "groupMessageId"
  | "probeCredentialId"
  | "probeModelId";
export type MatrixTarget = BaseTarget & { ids: Partial<Record<PoolKey, string>> };

// --- Enumeration -------------------------------------------------------------------------------

type ZodLike = {
  _zod: { def: Record<string, unknown> & { type: string } };
  safeParse(value: unknown): { success: boolean };
};
export type Procedure = { path: string; input: ZodLike | undefined };

export function contractProcedures(): Procedure[] {
  const out: Procedure[] = [];
  const walk = (node: unknown, at: string[]) => {
    if (!node || typeof node !== "object") return;
    if ("~orpc" in node) {
      const def = (node as { "~orpc": { inputSchema?: ZodLike } })["~orpc"];
      out.push({ path: at.join("/"), input: def.inputSchema });
      return;
    }
    for (const [key, child] of Object.entries(node)) walk(child, [...at, key]);
  };
  walk(appContract, []);
  return out;
}

// --- Input generation --------------------------------------------------------------------------

/** Field name to the kind of thing it names. `id`, `skillId` and `name` depend on the namespace. */
const FIELD_KEYS: Record<string, PoolKey> = {
  botId: "botId",
  chatBotId: "botId",
  botIds: "botId",
  expectedBotIds: "botId",
  threadId: "threadId",
  expectedThreadId: "threadId",
  chatId: "chatId",
  groupId: "groupId",
  sideThreadId: "sideThreadId",
  messageId: "messageId",
  replyToMessageId: "messageId",
  lastMessageId: "messageId",
  runId: "runId",
  runIds: "runId",
  routineId: "routineId",
  routineIds: "routineId",
  serverIds: "mcpServerId",
  documentId: "documentId",
  pageId: "pageId",
  artifactId: "artifactId",
  artifactIds: "artifactId",
  familyId: "artifactFamilyId",
  sectionId: "sectionId",
  itemId: "itemId",
  tokenId: "tokenId",
  spaceId: "spaceId",
  spaceIds: "spaceId",
  organizationId: "organizationId",
  userId: "memberUserId",
  expectedUserId: "ownerUserId",
  actorId: "ownerUserId",
  callId: "callId",
  credentialId: "credentialId",
  loginId: "loginId",
  versionId: "versionId",
  computerId: "computerId",
  expectedComputerId: "computerId",
  leaseId: "leaseId",
  controlLeaseId: "leaseId",
  serverId: "mcpServerId",
  sessionId: "mcpSessionId",
  identityId: "identityId",
  membershipId: "membershipId",
  externalConversationId: "externalConversationId",
  invitationId: "invitationId",
  grantId: "pageGrantId",
  commentId: "pageCommentId",
  suggestionId: "memorySuggestionId",
  organizationConnectionId: "organizationConnectionId",
  collectionId: "collectionId",
  // A relation field's target collection.
  targetCollectionId: "collectionId",
  recordId: "recordId",
  pinIds: "pinId",
  // A mailbox is a bot's.
  mailboxId: "botId",
  labelId: "mailLabelId",
  labelIds: "mailLabelId",
  // An email of the bot's mailbox; the first of a thread is its thread's id.
  throughMessageId: "mailThreadId",
  inReplyToMessageId: "mailThreadId",
};
/** Fields that name another kind of thing in one procedure than everywhere else. */
const PATH_FIELD_KEYS: Record<string, Record<string, PoolKey>> = {
  "dashboard/list": { botId: "waitBotId" },
  "dashboard/dismiss": { messageId: "cardMessageId" },
  "computer/erase": { botId: "waitBotId", expectedComputerId: "eraseComputerId" },
  "models/testCompatibleModel": { credentialId: "probeCredentialId", modelId: "probeModelId" },
  "routines/mcpEventTypes": { serverId: "eventServerId" },
  "routines/create": { serverId: "eventServerId" },
  "routines/update": { serverId: "eventServerId" },
  // A finished reply of the owner's with tool steps: their first message is their own words.
  "dozoReplays/preview": { messageId: "replyMessageId" },
  "dozoReplays/frame": { messageId: "replyMessageId" },
  "dozoReplays/publish": { messageId: "replyMessageId" },
  // The routine's co-host: another of the target's bots than the routine's own.
  "dozoSpokenBriefings/set": { coHostBotId: "secondBotId" },
  "threads/declineCall": { callId: "declineCallId" },
  "notifications/declineIncomingCall": { callId: "incomingCallId" },
  // Not the canary's own document: a member's edit replaces its content, and the read that shows
  // the canary would then depend on running before it.
  "memory/update": { documentId: "removableDocumentId" },
  "memory/remove": { documentId: "removableDocumentId" },
  "organizations/rename": { organizationId: "soloOrganizationId" },
  "organizations/remove": { organizationId: "soloOrganizationId" },
  "dozoQueue/cancelWaiting": { runId: "waitingRunId", messageId: "waitingMessageId" },
  // The owner's queued messages, in the waiting bot's chat, where no run starts to send them.
  "dozoQueue/editQueued": { id: "queuedMessageId" },
  "dozoQueue/removeQueued": { id: "queuedMessageId" },
  "dozoQueue/reorderQueued": { botId: "waitBotId", ids: "queuedMessageId" },
  "dozoQueue/sendQueuedNow": { id: "sendQueuedMessageId" },
  "dozoLearning/undo": { changeId: "learningChangeId" },
  "agentSkills/setEditUndone": { editId: "skillEditId" },
  "computer/readFile": { path: "filePath" },
  "computer/downloadFile": { path: "filePath" },
  // The target's paired computer, which runs an agent: another person's is refused.
  "dozoCliAccounts/connect": { deviceId: "deviceId" },
  "dozoSiteSessions/signInOnDevice": { deviceId: "deviceId" },
  "connections/complete": { connectionId: "connectionId" },
  "connections/rename": { connectionId: "connectionId" },
  "connections/revoke": { connectionId: "connectionId" },
  // Its own invitation: the owner's cancel would otherwise end the one the later calls name.
  "organizations/invitations/cancel": { invitationId: "cancelInvitationId" },
  "meetings/shareTranscript": { id: "shareMeetingId" },
  "meetings/deleteTranscript": { id: "deleteMeetingId" },
  // The target's model connection, which the person's voice may use.
  "voice/connect": { modelCredentialId: "credentialId" },
  "bots/update": { modelCredentialId: "credentialId", allowedSkillIds: "agentSkillId" },
  "messaging/connections/respond": { connectionId: "messagingConnectionId" },
  // The owner's password manager connection.
  "credentialProviders/createPairing": { connectionId: "credentialProviderConnectionId" },
  "credentialProviders/sync": { connectionId: "credentialProviderConnectionId" },
  "credentialProviders/disconnect": { connectionId: "credentialProviderConnectionId" },
  "credentialProviders/saveLogin": { connectionId: "credentialProviderConnectionId" },
  "messaging/connections/revoke": { connectionId: "messagingConnectionId" },
  "messaging/installations/remove": { id: "messagingInstallationId" },
  "messaging/installations/setBot": { id: "messagingInstallationId" },
  "messaging/personal/save": { id: "messagingInstallationId" },
  "messaging/personal/remove": { id: "messagingInstallationId" },
  "computer/dismissUpdate": { id: "computerUpdateId" },
  "dozoAdmin/stopComputer": { computerId: "computerId" },
  // A mention chip names a bot; a picture picked on screen is an upload.
  "threads/send": { id: "botId", imageArtifactId: "artifactId" },
  "threads/sendWithRoutines": { id: "botId", imageArtifactId: "artifactId" },
  // A finished answer of the bot's: only one becomes a page, and its words are no canary.
  "threads/createReplyPage": { messageId: "plainReplyMessageId" },
  // The organization's own app connection, model connection and shared logins.
  "connections/reconnectOrganization": { connectionId: "organizationConnectionId" },
  "models/organizationConnections/select": {
    id: "organizationModelConnectionId",
    expectedId: "organizationModelConnectionId",
  },
  "models/organizationConnections/remove": { id: "organizationModelConnectionId" },
  "organizations/vault/signIn": { loginId: "organizationLoginId" },
  "organizations/vault/revokeSession": { loginId: "organizationLoginId" },
  "organizations/vault/setAgents": { loginId: "organizationLoginId" },
  "organizations/vault/remove": { loginId: "organizationLoginId" },
  // A picture the owner sent in the bot's main chat, and its message.
  "threads/skipImage": { messageId: "imageMessageId", artifactId: "imageArtifactId" },
  // Only a picture is marked up: the world's other artifacts are text, which the owner is refused.
  "artifacts/markUp": { artifactId: "imageArtifactId" },
  // A phone call the bot placed for the owner: a row of its own, not a call card in the chat.
  "phoneCalls/transcript": { callId: "phoneCallId" },
  "phoneCalls/say": { callId: "phoneCallId" },
  "phoneCalls/end": { callId: "phoneCallId" },
  // A calendar entry is a record of the Space's calendar collection, not of the other one.
  "calendar/updateEntry": { recordId: "calendarRecordId" },
  "calendar/deleteEntry": { recordId: "calendarRecordId" },
  // A thread of the bot's mailbox, not a chat.
  "mail/thread": { threadId: "mailThreadId" },
  "mail/setThreadState": { threadId: "mailThreadId" },
  "mail/labels/setOnThread": { threadId: "mailThreadId" },
};
/** Values a procedure's own field needs, where the plain string of the generic ones is refused. */
const PATH_FIELD_VALUES: Record<string, Record<string, string | number | boolean>> = {
  "dashboard/dismiss": { blockIndex: 0 },
  // The seeded edit is in force, so only rolling it back writes: a foreign call that got through shows.
  "agentSkills/setEditUndone": { undone: true },
  "dozoSiteSessions/signInOnDevice": { site: "example.com" },
  // A quoted passage is checked against its message: the seed's first message ends in "hello". The
  // mention chip is a bot's: a person's chip with a bot's id refuses the whole group send.
  "threads/send": { text: "hello", kind: "bot" },
  "threads/sendWithRoutines": { text: "hello", kind: "bot" },
  // An agent a paired computer can run, so the owner's own call connects it.
  "dozoCliAccounts/connect": { provider: "codex-agent" },
  // A link's token in its own shape: no live link has it, so both are refused as not found.
  "dozoBotShares/open": { token: "A".repeat(43) },
  "dozoBotShares/clone": { token: "A".repeat(43) },
  // The list the world's page declares, and the change that page lets an editor make.
  "pages/readCollection": { sourceId: "list" },
  "pages/writeCollection": { sourceId: "list", kind: "update" },
  // A range must end after it starts: from a day back, up to FUTURE (the next string tried).
  "calendar/range": { from: new Date(Date.now() - 86_400_000).toISOString() },
  // Its one-lab switch turns the first lab, mail, on: off, the owner's later mail calls are refused.
  "preferences/update": { enabled: true },
  // A domain in its own shape (the plain string is refused before the organization is read): the
  // probe address's, so the invitations the owner's other calls make stay allowed.
  "organizations/members/addAllowedDomain": { domain: "example.test" },
  "organizations/members/removeAllowedDomain": { domain: "example.test" },
  // The bulk handler validates each address before it checks who can invite.
  "organizations/invitations/createMany": { emails: "probe@example.test" },
};
/**
 * The pool key of the target's thing each share-link kind points at (a bot, a published replay).
 * The matrix makes one `dozoShareLinks/create` case per registered kind from it, and fails when
 * the server's kind map and this one differ, so a new kind cannot go untried.
 */
export const SHARE_KIND_TARGETS: Readonly<Record<string, PoolKey>> = {
  bot: "botId",
  replay: "replayId",
  stats: "botId",
};
const SHARE_CREATE = "dozoShareLinks/create";
/** The input generator's name for one kind's case; its fields are those of the procedure. */
const shareCase = (kind: string) => `${SHARE_CREATE}#${kind}`;
for (const [kind, pool] of Object.entries(SHARE_KIND_TARGETS)) {
  PATH_FIELD_KEYS[shareCase(kind)] = { targetId: pool };
  PATH_FIELD_VALUES[shareCase(kind)] = { kind };
}

/**
 * An optional id sent only in a variant of its own, with the fields it needs beside it: with it the
 * owner's own call cannot get through (an `unreached` exemption names the variant), and the other
 * variants must still reach the target.
 */
const OWN_VARIANT: Record<string, { field: string; with: Record<string, string> }> = {
  // A model connection needs its model; the world's connection lists none, so the owner is refused.
  "bots/update": {
    field: "modelCredentialId",
    with: { modelProvider: "openai-compatible", modelId: "iso-model" },
  },
  // The model the caller says was chosen before: a conflict while the owner has chosen none, so
  // the owner's call without it goes first and chooses the one this variant then names.
  "models/organizationConnections/select": { field: "expectedId", with: {} },
};
/** A field whose name says it names something; each one must be filled from the target's things. */
const ID_FIELD = /Id$|Ids$|^id$/;
const ID_BY_NAMESPACE: Record<string, PoolKey> = {
  apiKeys: "apiKeyId",
  dozoAccessTokens: "tokenId",
  agentSecrets: "agentSecretId",
  bots: "botId",
  availability: "agentSkillId",
  routines: "routineId",
  capabilities: "capabilityId",
  approvalRules: "approvalRuleId",
  dozoCommandRules: "commandRuleId",
  dozoShareLinks: "shareLinkId",
  mcp: "mcpServerId",
  mcpClients: "mcpClientId",
  meetings: "meetingId",
};
/** Procedures that act only on a taught skill whose recording has ended. */
const DRAFT_SKILL_PATHS = new Set([
  "skills/updateDraft",
  "skills/save",
  "skills/testRun",
  "dozoTeach/save",
  "dozoTeach/test",
  "dozoTeach/decideSaved",
]);
const SECRET_NAME_PATHS = new Set([
  "vault/reveal",
  "vault/activity",
  "vault/remove",
  "botSecrets/remove",
]);

function poolKeyFor(procedure: string, field: string): PoolKey | undefined {
  const namespace = procedure.split("/")[0]!;
  const special = PATH_FIELD_KEYS[procedure]?.[field];
  if (special) return special;
  if (field === "id") return ID_BY_NAMESPACE[namespace];
  if (field === "skillId") {
    if (namespace === "agentSkills" || namespace === "dozoOrganizationLibrary")
      return "agentSkillId";
    return DRAFT_SKILL_PATHS.has(procedure) ? "draftSkillId" : "taughtSkillId";
  }
  if (field === "name" && SECRET_NAME_PATHS.has(procedure)) return "secretName";
  return FIELD_KEYS[field];
}

const FAIL = Symbol("cannot generate");
const OMIT = Symbol("omit");
type Filled = unknown | typeof FAIL | typeof OMIT;

/** A week ahead: a time the product takes as a future one (a snooze, a reminder). */
const FUTURE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const STRINGS = [
  "x",
  "https://example.test/",
  FUTURE,
  "probe@example.test",
  "0 9 * * 1",
  "UTC",
  "00000000-0000-4000-8000-000000000000",
  "a".repeat(32),
  "a".repeat(64),
  "AGENTS.md",
];
const NUMBERS = [1, 0, 60, 100, 1000, 100_000, 3000, -1];
/** Realistic values for fields whose plain string the handler refuses before it looks anything up. */
const FIELD_VALUES: Record<string, string | boolean> = {
  /** Shared, so the organization library holds the skill its later calls name. */
  shared: true,
  // A bot's allowlist takes effect only when it no longer uses every visible skill.
  allSkills: false,
  mimeType: "text/plain",
  contentBase64: Buffer.from("iso-probe\n").toString("base64"),
  origin: "https://example.test",
  crons: "0 9 * * 1",
  optionId: "day",
  // The key a client picks a call up with: the same in every call procedure, so the owner's
  // pickup is the one its confirmation names.
  answerKey: "00000000-0000-4000-8000-000000000000",
  value: "placeholder-not-a-secret",
  content: "---\nname: iso-probe\ndescription: iso-probe\n---\niso-probe\n",
};

export type Resolve = (key: PoolKey) => string | undefined;
/** Inputs tried per procedure and target, before the mixed ones. */
const MAX_VARIANTS = 4;

/** Whether `schema` holds a field that names something, at any depth. */
function holdsIdField(schema: ZodLike, seen = new Set<unknown>()): boolean {
  if (seen.has(schema)) return false;
  seen.add(schema);
  const def = schema._zod.def;
  const inner = (name: string) => holdsIdField(def[name] as ZodLike, seen);
  switch (def.type) {
    case "object":
      return Object.entries(def.shape as Record<string, ZodLike>).some(
        ([key, child]) => ID_FIELD.test(key) || holdsIdField(child, seen),
      );
    case "optional":
    case "default":
    case "prefault":
    case "nullable":
    case "nonoptional":
    case "readonly":
    case "catch":
      return inner("innerType");
    case "pipe":
      return inner("in");
    case "lazy":
      return holdsIdField((def.getter as () => ZodLike)(), seen);
    case "intersection":
      return inner("left") || inner("right");
    case "union":
      return (def.options as ZodLike[]).some((option) => holdsIdField(option, seen));
    case "array":
      return inner("element");
    case "record":
      return inner("valueType");
    case "tuple":
      return (def.items as ZodLike[]).some((item) => holdsIdField(item, seen));
    default:
      return false;
  }
}

/** Every field name in `schema` that says it names something, at any depth. */
export function idFields(
  schema: ZodLike | undefined,
  out = new Set<string>(),
  seen = new Set<unknown>(),
) {
  if (!schema || seen.has(schema)) return out;
  seen.add(schema);
  const def = schema._zod.def;
  const inner = (name: string) => idFields(def[name] as ZodLike, out, seen);
  switch (def.type) {
    case "object":
      for (const [key, child] of Object.entries(def.shape as Record<string, ZodLike>)) {
        if (ID_FIELD.test(key)) out.add(key);
        idFields(child, out, seen);
      }
      break;
    case "optional":
    case "default":
    case "prefault":
    case "nullable":
    case "nonoptional":
    case "readonly":
    case "catch":
      inner("innerType");
      break;
    case "pipe":
      inner("in");
      break;
    case "lazy":
      idFields((def.getter as () => ZodLike)(), out, seen);
      break;
    case "intersection":
      inner("left");
      inner("right");
      break;
    case "union":
      for (const option of def.options as ZodLike[]) idFields(option, out, seen);
      break;
    case "array":
      inner("element");
      break;
    case "record":
      inner("valueType");
      break;
    case "tuple":
      for (const item of def.items as ZodLike[]) idFields(item, out, seen);
      break;
  }
  return out;
}

class Generator {
  used = new Set<PoolKey>();
  /** The fields that got one of the target's things. */
  filled = new Set<string>();
  /** How many values came from the target's things so far. */
  hits = 0;
  constructor(
    private readonly procedure: string,
    private readonly resolve: Resolve,
    /** Fills optional fields too, for an input whose refinement wants one of them. */
    private readonly fillAll = false,
  ) {}

  /** A name of this procedure's own, so one procedure's new thing never clashes with another's. */
  private get probe() {
    return `iso-${this.procedure.replace(/[^a-z]/gi, "").toLowerCase()}`.slice(0, 32);
  }

  id(field: string | undefined): string | undefined {
    if (!field) return undefined;
    const key = poolKeyFor(this.procedure, field);
    const value = key ? this.resolve(key) : undefined;
    if (key && value) {
      this.used.add(key);
      this.filled.add(field);
      this.hits++;
    }
    return value;
  }

  fill(schema: ZodLike, field?: string): Filled {
    const def = schema._zod.def;
    const inner = (name: string) => def[name] as ZodLike;
    switch (def.type) {
      case "optional":
      case "default":
      case "prefault":
        // Left out unless it names something (an optional id is where a foreign id goes) or has a
        // realistic value (a site the input's own refinement asks for).
        if (field === undefined) return this.fill(inner("innerType"), field);
        if (
          this.fillAll ||
          poolKeyFor(this.procedure, field) ||
          field in FIELD_VALUES ||
          holdsIdField(inner("innerType"))
        ) {
          const value = this.fill(inner("innerType"), field);
          return value === FAIL || !schema.safeParse(value).success ? OMIT : value;
        }
        return OMIT;
      case "nullable": {
        const value = this.fill(inner("innerType"), field);
        return value === FAIL || value === OMIT ? null : value;
      }
      case "nonoptional":
      case "readonly":
      case "catch":
        return this.fill(inner("innerType"), field);
      case "pipe":
        return this.fill(inner("in"), field);
      case "lazy":
        return this.fill((def.getter as () => ZodLike)(), field);
      case "object": {
        const out: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(def.shape as Record<string, ZodLike>)) {
          const value = this.fill(child, key);
          if (value === FAIL) return FAIL;
          if (value !== OMIT) out[key] = value;
        }
        return out;
      }
      case "intersection": {
        const left = this.fill(inner("left"), field);
        const right = this.fill(inner("right"), field);
        if (left === FAIL || right === FAIL) return FAIL;
        return { ...(left as object), ...(right as object) };
      }
      case "union": {
        for (const option of this.preferIds(def.options as ZodLike[])) {
          const value = this.fill(option, field);
          if (value !== FAIL && value !== OMIT && option.safeParse(value).success) return value;
        }
        return FAIL;
      }
      case "string": {
        const id = this.id(field);
        const hint = field === undefined ? undefined : FIELD_VALUES[field];
        const pathValue =
          field === undefined ? undefined : PATH_FIELD_VALUES[this.procedure]?.[field];
        const pathHint = typeof pathValue === "string" ? pathValue : undefined;
        for (const value of [
          id,
          pathHint,
          typeof hint === "string" ? hint : undefined,
          this.probe,
          ...STRINGS,
        ].filter((item) => item !== undefined))
          if (schema.safeParse(value).success) return value;
        return FAIL;
      }
      case "number":
      case "int": {
        const hint = field === undefined ? undefined : PATH_FIELD_VALUES[this.procedure]?.[field];
        if (typeof hint === "number") return hint;
        return NUMBERS.find((value) => schema.safeParse(value).success) ?? FAIL;
      }
      case "boolean": {
        const pathValue =
          field === undefined ? undefined : PATH_FIELD_VALUES[this.procedure]?.[field];
        if (typeof pathValue === "boolean") return pathValue;
        return field !== undefined && typeof FIELD_VALUES[field] === "boolean"
          ? FIELD_VALUES[field]
          : false;
      }
      case "literal": {
        const values = def.values as unknown[];
        const pathValue =
          field === undefined ? undefined : PATH_FIELD_VALUES[this.procedure]?.[field];
        // A union then takes its option of that kind.
        return pathValue === undefined || values.includes(pathValue) ? values[0] : FAIL;
      }
      case "enum":
        return Object.values(def.entries as Record<string, unknown>)[0];
      case "array": {
        const id = this.id(field);
        // A list of bots names every bot of the target's: a group's members, a Space's roster.
        const others =
          id && field && poolKeyFor(this.procedure, field) === "botId"
            ? (this.procedure === "bots/reorder"
                ? (["secondBotId", "waitBotId", "queueBotId"] as const)
                : (["secondBotId"] as const)
              )
                .map((key) => this.resolve(key))
                .filter((value): value is string => Boolean(value))
            : [];
        if (id && others.length && schema.safeParse([id, ...others]).success)
          return [id, ...others];
        if (id && schema.safeParse([id]).success) return [id];
        const before = this.hits;
        const element = this.fill(inner("element"), field);
        const one = element !== FAIL && schema.safeParse([element]).success;
        // An element that names one of the target's things goes in, so its id travels.
        const named = this.hits > before;
        if (one && (this.fillAll || named || (field !== undefined && field in FIELD_VALUES)))
          return [element];
        if (schema.safeParse([]).success) return [];
        return one ? [element] : FAIL;
      }
      case "tuple": {
        const items = (def.items as ZodLike[]).map((item) => this.fill(item));
        return items.includes(FAIL) ? FAIL : items;
      }
      case "record":
        return {};
      case "any":
      case "unknown":
        return {};
      case "null":
        return null;
      default:
        return FAIL;
    }
  }

  /** Union options that name something first, so the foreign id travels when one can. */
  private preferIds(options: ZodLike[]): ZodLike[] {
    const names = (option: ZodLike) =>
      option._zod.def.type === "object"
        ? Object.keys(option._zod.def.shape as object).some((key) =>
            poolKeyFor(this.procedure, key),
          )
        : holdsIdField(option);
    return [...options.filter(names), ...options.filter((option) => !names(option))];
  }
}

/** The fields of a top-level object input, by name. */
function topFields(schema: ZodLike): [string, ZodLike][] {
  let def = schema._zod.def;
  while (["optional", "pipe", "default"].includes(def.type)) {
    def = ((def.innerType ?? def.in) as ZodLike)._zod.def;
  }
  const objects =
    def.type === "intersection"
      ? [(def.left as ZodLike)._zod.def, (def.right as ZodLike)._zod.def]
      : [def];
  return objects.flatMap((object) =>
    object.type === "object" ? Object.entries(object.shape as Record<string, ZodLike>) : [],
  );
}

/** The fields of a top-level object input that are optional and name something. */
function optionalIdFields(procedure: string, schema: ZodLike): string[] {
  return topFields(schema)
    .filter(
      ([key, child]) =>
        ["optional", "default"].includes(child._zod.def.type) &&
        poolKeyFor(procedure, key) &&
        key !== SHOWN_CHAT &&
        key !== SIDE_CHAT,
    )
    .map(([key]) => key);
}

/** `filled`: the id fields that got one of the target's things. */
type Variant = { label: string; input: unknown; keys: Set<PoolKey>; filled?: Set<string> };

/**
 * Valid inputs for `procedure` naming `target`'s things: one per top-level union option, and for
 * an object whose refinement wants one of several optional ids (a chat names its bot, group or
 * extra chat), one per valid choice. `null` when no valid input can be made.
 */
export function generateInputs(procedure: Procedure, resolve: Resolve): Variant[] | null {
  const schema = procedure.input;
  if (!schema) return [{ label: "no input", input: undefined, keys: new Set() }];
  if (procedure.path === SHARE_CREATE) return shareLinkInputs(procedure, resolve);
  const variants = inputsAs(procedure, procedure.path, resolve);
  return variants && [...variants, ...apartInputs(procedure, resolve)];
}

/** The side chat a call may name beside its bot, and what was picked on screen for a send. */
const SIDE_CHAT = "sideThreadId";
const POINT_SOURCES = "pointSources";

/** `input` without the top-level `fields`. */
function dropFields(input: Filled, fields: string[]): Filled {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  return Object.fromEntries(Object.entries(input).filter(([key]) => !fields.includes(key)));
}

/**
 * The inputs with a side chat or with something picked on screen, left out of every other one: the
 * first goes to another chat, where a message named is that chat's own, and the second is refused
 * outside a person's own chat. They come on top of `MAX_VARIANTS`, so they push out no other input.
 */
function apartInputs({ path, input: schema }: Procedure, resolve: Resolve): Variant[] {
  if (!schema) return [];
  const names = topFields(schema).map(([key]) => key);
  const optional = optionalIdFields(path, schema);
  const only = (generator: Generator, keep: string[], field: string) =>
    dropFields(
      generator.fill(schema),
      [...optional, SIDE_CHAT, POINT_SOURCES].filter((key) => key !== field && !keep.includes(key)),
    );
  const variants: (Variant | undefined)[] = [];
  if (names.includes(SIDE_CHAT)) {
    const swap = new Map<string, string>();
    for (const [main, side] of [
      ["threadId", "sideThreadId"],
      ["messageId", "sideMessageId"],
    ] as const) {
      const from = resolve(main);
      const to = resolve(side);
      if (from && to) swap.set(from, to);
    }
    variants.push(
      variantOf(schema, path, resolve, `botId+${SIDE_CHAT}`, (generator) => {
        generator.used.add("sideMessageId");
        return swapStrings(only(generator, ["botId"], SIDE_CHAT), swap);
      }),
    );
  }
  if (names.includes(POINT_SOURCES))
    variants.push(
      variantOf(schema, path, resolve, POINT_SOURCES, (generator) => {
        const value = only(generator, ["botId", "artifactIds"], POINT_SOURCES);
        // Under a nonce sent before, the saved message would be answered and nothing checked.
        return value && typeof value === "object" && "clientNonce" in value
          ? { ...value, clientNonce: "iso-picked" }
          : value;
      }),
    );
  return variants.filter((variant) => variant !== undefined);
}

/** What `make` fills as one valid input of `schema`; undefined when it is not valid. */
function variantOf(
  schema: ZodLike,
  as: string,
  resolve: Resolve,
  label: string,
  make: (generator: Generator) => Filled,
  fillAll = false,
): Variant | undefined {
  const generator = new Generator(as, resolve, fillAll);
  const input = inChat(shownChatWithBotOnly(make(generator)), generator, resolve, as);
  if (input === FAIL || input === OMIT || !schema.safeParse(input).success) return undefined;
  // Only what the input still names: a choice of one optional id drops the others.
  const seen = JSON.stringify(input);
  const keys = new Set(
    [...generator.used].filter((key) => seen.includes(JSON.stringify(resolve(key)))),
  );
  return { label, input, keys, filled: generator.filled };
}

/** One case per registered share-link kind, each naming the target's thing that kind points at. */
function shareLinkInputs(procedure: Procedure, resolve: Resolve): Variant[] | null {
  const variants = Object.keys(SHARE_KIND_TARGETS).flatMap((kind) =>
    (inputsAs(procedure, shareCase(kind), resolve) ?? []).map((variant) => ({
      ...variant,
      label: `${kind}: ${variant.label}`,
    })),
  );
  return variants.length ? variants : null;
}

function inputsAs(procedure: Procedure, as: string, resolve: Resolve): Variant[] | null {
  const schema = procedure.input!;
  const variants: Variant[] = [];
  const add = (label: string, make: (generator: Generator) => Filled, fillAll = false) => {
    if (variants.length >= MAX_VARIANTS) return;
    const common = (generator: Generator) =>
      dropFields(make(generator), [SIDE_CHAT, POINT_SOURCES]);
    const variant = variantOf(schema, as, resolve, label, common, fillAll);
    if (!variant) return;
    const seen = JSON.stringify(variant.input);
    if (variants.some((other) => JSON.stringify(other.input) === seen)) return;
    variants.push(variant);
  };

  let top = schema._zod.def;
  while (["optional", "pipe"].includes(top.type))
    top = ((top.innerType ?? top.in) as ZodLike)._zod.def;
  if (top.type === "union") {
    for (const [index, option] of (top.options as ZodLike[]).entries())
      add(`option ${index}`, (generator) => generator.fill(option));
    if (variants.length) return variants;
  }

  const apart = OWN_VARIANT[as];
  const withoutApart = (value: Filled) => {
    if (!apart || !value || typeof value !== "object") return value;
    const { [apart.field]: _left, ...rest } = value as Record<string, unknown>;
    return rest;
  };
  // A schedule and a change trigger cannot coexist. Keep the scheduled case and explicitly
  // exercise the nested MCP server in the watch union, also mixed with the caller's own bot.
  if (as === "routines/create" || as === "routines/update") {
    add("schedule", (generator) => dropFields(generator.fill(schema), ["watch"]));
    add("MCP event", (generator) => {
      const value = generator.fill(schema);
      if (!value || typeof value !== "object") return FAIL;
      return {
        ...value,
        crons: [],
        watch: { kind: "mcp", mcpEvent: { serverId: generator.id("serverId"), name: "change" } },
      };
    });
    return variants.length ? variants : null;
  }
  add("all ids", (generator) => withoutApart(generator.fill(schema)));
  // A member can move the bot even when only its creator or the Space owner can change skills.
  if (as === "bots/update")
    add("sectionId", (generator) => ({
      botId: generator.id("botId"),
      sectionId: generator.id("sectionId"),
    }));
  if (apart)
    add(apart.field, (generator) => {
      const value = generator.fill(schema);
      return value && typeof value === "object" ? { ...value, ...apart.with } : value;
    });
  if (variants.length) return variants;
  const optional = optionalIdFields(as, schema);
  const without = (keep: string[]) => (generator: Generator) => {
    const value = generator.fill(schema);
    if (!value || typeof value !== "object") return value;
    const copy = { ...(value as Record<string, unknown>) };
    for (const field of optional) if (!keep.includes(field)) delete copy[field];
    return copy;
  };
  for (const field of optional) add(field, without([field]));
  for (const [i, first] of optional.entries())
    for (const second of optional.slice(i + 1)) add(`${first}+${second}`, without([first, second]));
  add("no ids", without([]));
  if (!variants.length) add("every optional field", (generator) => generator.fill(schema), true);
  return variants.length ? variants : null;
}

/**
 * The chat the client shows, which a send or upload checks against the chat the bot's mode picks
 * for the caller before anything else. The target's thread is its bot's main chat, so it rides
 * only with the bot, never with a group or an extra chat, and takes no variant of its own.
 */
const SHOWN_CHAT = "expectedThreadId";

function shownChatWithBotOnly(input: Filled): Filled {
  if (!input || typeof input !== "object" || !(SHOWN_CHAT in input)) return input;
  const { [SHOWN_CHAT]: shown, ...rest } = input as Record<string, unknown>;
  return rest.botId && !("groupId" in rest) && !("chatId" in rest)
    ? { ...rest, [SHOWN_CHAT]: shown }
    : rest;
}

/** A reply chain needs a root message in the selected chat, or even its owner sees an empty page. */
function inChat(input: Filled, generator: Generator, resolve: Resolve, path: string): Filled {
  if (!input || typeof input !== "object") return input;
  const fields = input as Record<string, unknown>;
  if (fields.messageId === undefined || fields.messageId !== resolve("messageId")) return input;
  const group = path === "threads/replies" && fields.groupId;
  if (!group && !fields.chatId) return input;
  const key = group ? "groupMessageId" : "chatMessageId";
  const message = resolve(key);
  if (!message) return input;
  generator.used.add(key);
  return { ...fields, messageId: message };
}

/** `input` with every target id of a kind in `kinds` swapped for the caller's own id of that kind. */
export function withOwn(
  input: unknown,
  target: MatrixTarget,
  own: MatrixTarget,
  kinds: Set<PoolKey>,
): unknown {
  const swap = new Map<string, string>();
  for (const kind of kinds) {
    const theirs = target.ids[kind];
    const mine = own.ids[kind];
    if (theirs && mine) swap.set(theirs, mine);
  }
  return swapStrings(input, swap);
}

/** `input` with every string that is a key of `swap` replaced, at any depth. */
function swapStrings(input: unknown, swap: ReadonlyMap<string, string>): unknown {
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return swap.get(value) ?? value;
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
    return value;
  };
  return walk(input);
}

/**
 * For an input naming two kinds of things: each kind the target's in turn and the rest the
 * caller's own, so a check on one id cannot vouch for another (B's routine pointed at A's chat).
 */
export function mixedVariants(base: Variant, target: MatrixTarget, own: MatrixTarget): Variant[] {
  if (base.keys.size < 2) return [];
  return [...base.keys].map((foreign) => ({
    label: `${base.label}, only ${foreign} foreign`,
    input: withOwn(
      base.input,
      target,
      own,
      new Set([...base.keys].filter((key) => key !== foreign)),
    ),
    keys: new Set([foreign]),
  }));
}

/** Whether some generated input for `procedure` names one of `target`'s things. */
export function namesTarget(procedure: Procedure, target: MatrixTarget) {
  return (generateInputs(procedure, (key) => target.ids[key]) ?? []).some(
    (variant) => variant.keys.size > 0,
  );
}

/** Whether some generated input for `procedure` names `target`'s thing of kind `key`. */
export function namesKey(procedure: Procedure, target: MatrixTarget, key: PoolKey) {
  return (generateInputs(procedure, (wanted) => target.ids[wanted]) ?? []).some((variant) =>
    variant.keys.has(key),
  );
}
