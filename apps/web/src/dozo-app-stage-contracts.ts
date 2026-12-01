// A stage of the app's chunk (dozo-app.tsx): the request and message contracts its first screen
// needs, whose schemas take a long while to build, evaluated in a task of their own before the rest.
// One name from each such module keeps the whole module in this stage.
export {
  AgentImportNeedSchema,
  BotSecretName,
  FLEET_TOOL_NAMES,
  GroupMemberSchema,
  McpTransportSchema,
  MeetingPlatformSchema,
  MemoryScopeSchema,
  MessageRole,
  OutgoingDraftValues,
  PAGE_ABILITIES,
  PAGE_STATE_MAX_BYTES,
  PageVersionNumber,
  ROUTINE_MENTION_BATCH_MAX,
  ROUTINE_WATCH_KINDS,
  SpaceBotSchema,
  TEAM_CHAT_RULES_MAX_LENGTH,
  TOOL_QUESTION_MESSAGE_MAX,
} from "@rakazo/contracts";
