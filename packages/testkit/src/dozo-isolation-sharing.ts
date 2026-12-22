// What the isolation matrix lets a shared Space show: the kinds never shared, and each designed pair.
/**
 * Canary kinds no member or guest of a shared Space may see through any procedure: the owner's
 * keys, secrets, audit log, billing and personal usage, and the owner's own messaging links.
 */
export const NEVER_SHARED_KINDS: readonly string[] = [
  "token",
  "vault",
  "secret",
  "agentsecret",
  "credential",
  "audit",
  "usage",
  "messagingaddress",
  "sidemessage",
];

/**
 * What a shared Space shows its members and guests by design, per procedure and canary kind. A
 * canary of S seen by C or D through a pair not listed here fails the matrix, and so does a pair
 * listed here that no call of the sweep shows: an entry nothing exercises is taken out.
 */
export const DESIGNED_SHARING: Readonly<Record<string, readonly string[]>> = {
  "artifacts/get": ["artifact", "artifactbody"],
  "artifacts/getById": ["artifact", "artifactbody"],
  "artifacts/list": ["artifact", "attachment"],
  "artifacts/listSpace": ["artifact", "attachment"],
  "artifacts/listVersions": ["artifact"],
  bootstrap: [
    "waitbot",
    "queuebot",
    "artifact",
    "attachment",
    "attachmentmessage",
    "bot",
    "botdescription",
    "callopening",
    "callreason",
    "draftskill",
    "file",
    "group",
    "instructionsnext",
    "memory",
    "message",
    "page",
    "pagebody",
    "queued",
    "routine",
    "routineprompt",
    "secondbot",
    "section",
    "sharedmemory",
  ],
  "bots/duplicate": ["bot", "botdescription", "instructionsnext"],
  "bots/get": ["bot", "botdescription", "instructions", "instructionsnext"],
  // A group restored from an export: `groups/create`'s own `createGroup` for the caller's actor,
  // which takes only bots of the caller's Space (apps/api/src/bots/agent-import-groups.ts).
  "bots/importGroups": ["bot", "secondbot"],
  // The Space's calendar: its dated records, which a member reads and edits as the owner does
  // (listWorkspaceCalendarRange and updateWorkspaceCalendarEntry, packages/db/src/artifacts/calendar.ts,
  // both for the caller's actor and the Space's own or the caller's private records).
  "calendar/range": ["calendarentry"],
  "calendar/updateEntry": ["calendarentry"],
  // The Space's collections, which every member keeps (packages/db/src/artifacts/collections.ts:
  // the caller's Space, shared or the caller's own private ones; apps/api/src/routes/collections.ts
  // asks only for membership of the Space).
  "collections/archive": ["collection"],
  "collections/get": ["collection"],
  "collections/list": ["collection"],
  "collections/update": ["collection"],
  "bots/list": ["waitbot", "queuebot", "bot", "botdescription", "instructionsnext", "secondbot"],
  "bots/update": ["bot", "botdescription", "instructions", "instructionsnext"],
  "botSections/list": ["section"],
  "computer/downloadFile": ["file"],
  "computer/readFile": ["file"],
  "computer/updates": ["bot"],
  "dozoChatExport/markdown": [
    "artifact",
    "attachment",
    "attachmentmessage",
    "bot",
    "chatmessage",
    "file",
    "group",
    "memory",
    "message",
    "page",
    "pagebody",
    "queued",
    "routineprompt",
    "secondbot",
    "sharedmemory",
  ],
  // Only bots the caller made (`dozoTokenOwnBots`): the caller's own copy of S's bot, which
  // `bots/duplicate` above names after its source.
  "dozoAccessTokens/ownBots": ["bot"],
  "dozoChats/list": ["chat"],
  "dozoDailyDigest/set": ["bot"],
  "dozoTeach/decideSaved": ["draftskill"],
  "dozoTeach/save": ["draftskill"],
  // The bot's setup, memory, routines, own chat and home files (`exportBotManifest`,
  // apps/api/src/bots/bot-export.ts). The home is as the seed's last run saved it: a run saves a
  // team computer's home only while no person holds its screen (`checkpointRunComputerWorkspace`,
  // packages/adapters/src/computers/computer-workspace.ts, since upstream's #8318), and the seed's
  // teaching recording holds S's for the whole sweep. That run is the send in the bot's extra chat,
  // whose generic scripted turn wrote its prompt to `notes/last-task.md` (`inferScript`): the
  // message members read in that chat (`threads/messages`).
  "export/bot": [
    "attachment",
    "attachmentbody",
    "attachmentmessage",
    "bot",
    "botdescription",
    "callopening",
    "callreason",
    "chatmessage",
    "draftskill",
    "file",
    "instructionsnext",
    "memory",
    "message",
    "page",
    "pagebody",
    "queued",
    "routine",
    "routineprompt",
    "sharedmemory",
  ],
  "groups/create": ["bot", "secondbot"],
  "groups/duplicate": ["bot", "group", "secondbot"],
  "groups/get": ["artifact", "bot", "group", "secondbot"],
  "groups/list": ["artifact", "bot", "group", "secondbot"],
  "groups/update": ["artifact", "bot", "group", "secondbot"],
  "memory/exportMarkdown": ["memory"],
  "memory/list": ["memory"],
  // A member's own pin of the Space's collection, which answers with the collection's name
  // (pinSidebarCollection, apps/api/src/content/sidebar-pins.ts: the caller's Space, shared or the
  // caller's own private collection; the pin is the caller's).
  "pins/pin": ["collection"],
  "routines/list": ["routine", "routineprompt"],
  "routines/listForMentions": ["routine", "routineprompt"],
  "scratchpad/list": ["scratchpad"],
  "scratchpad/update": ["scratchpad"],
  "skills/get": ["taught"],
  "skills/list": ["draftskill", "taught"],
  "skills/save": ["draftskill"],
  "skills/updateDraft": ["draftskill"],
  "spaces/list": [
    "waitbot",
    "queuebot",
    "artifact",
    "bot",
    "botdescription",
    "group",
    "instructionsnext",
    "secondbot",
    "section",
  ],
  "threads/get": [
    "artifact",
    "attachment",
    "attachmentmessage",
    "bot",
    "callopening",
    "callreason",
    "chatmessage",
    "draftskill",
    "file",
    "group",
    "memory",
    "message",
    "page",
    "pagebody",
    "queued",
    "routineprompt",
    "secondbot",
    "sharedmemory",
  ],
  // Upstream's whole-chat export: the chat `threads/messages` shows the same member or guest
  // (the same `resolveThreadTarget` for the caller's actor), written out as Markdown under the
  // names of the bot or group it belongs to.
  "threads/exportMarkdown": [
    "artifact",
    "attachment",
    "attachmentmessage",
    "bot",
    "callreason",
    "chatmessage",
    "draftskill",
    "file",
    "group",
    "memory",
    "message",
    "page",
    "pagebody",
    "queued",
    "routine",
    "routineprompt",
    "secondbot",
    "sharedmemory",
  ],
  "threads/messages": [
    "artifact",
    "attachment",
    "attachmentmessage",
    "callopening",
    "callreason",
    "chatmessage",
    "draftskill",
    "file",
    "memory",
    "message",
    "page",
    "pagebody",
    "queued",
    "routine",
    "routineprompt",
    "sharedmemory",
  ],
  "threads/subscribe": [
    "artifact",
    "attachment",
    "attachmentmessage",
    "bot",
    "botdescription",
    "chatmessage",
    "draftskill",
    "file",
    "memory",
    "message",
    "page",
    "pagebody",
    "queued",
    "routine",
    "routineprompt",
    "sharedmemory",
    "taught",
  ],
  "tickets/get": ["ticket"],
  "tickets/list": ["ticket"],
  "tickets/move": ["ticket"],
  // The caller's own usage records in S (`usage.breakdown` reads by the caller's user id), named
  // by the bot each was spent on: names the roster shows too. The routine's name: below.
  "usage/breakdown": ["bot", "secondbot"],
  // The bots (id, name, colour, avatar, archived or not) of each Space the caller belongs to, for
  // limiting an account vault item to some of them (`accountVaultSpaces`, read as a named system
  // read): what the roster (`bots/list`) already shows every member and guest of that Space.
  "vault/bots": ["waitbot", "queuebot", "bot", "secondbot"],
};

/**
 * The fork's procedures, reads by their name left out, that name a bot, its chat, routine or skill
 * and are open to someone who may use the bot but not edit it. The matrix calls every other one as
 * such a person and wants it refused, so a new procedure is refused to them or explained here.
 */
export const OPEN_TO_BOT_USERS: Readonly<Record<string, string>> = {
  "dozoCallPreflight/check": "A read of whether the caller's own call could start.",
  "dozoChats/create": "Starting a chat of one's own with the bot, as with upstream's side chats.",
  "dozoComputerWall/screen": "Answers no screen for a bot the caller did not make.",
  "dozoGroupLeader/set": "A group is changed by any member of its Space, as upstream's groups are.",
  "dozoPortPreview/open": "A look at what the bot serves, under the rule of watching its screen.",
  "dozoQueue/enqueue": "A message to the bot, sent later.",
  "dozoQueue/queued": "A read of the caller's own queued messages.",
  "dozoSiteSessions/signIn": "Using the bot's screen, as upstream's Take control lets them.",
  "dozoSiteSessions/signOut": "Using the bot's screen, as upstream's Take control lets them.",
  "dozoTeach/labelTargets": "Answers nothing for a skill someone else taught.",
  "dozoTeach/review": "Answers nothing for a skill someone else taught.",
};

/**
 * Why a pair is seen only some of the time: under which condition the member or guest is shown
 * the canary through the procedure, and under which not, each naming the code that makes it so.
 */
export type SometimesShared = {
  kinds: readonly string[];
  shownWhen: string;
  hiddenWhen: string;
};

/**
 * Pairs a member or guest sees only when the world the sweep leaves behind happens to hold the
 * thing the procedure shows at the moment of the call: the sweep's own runs (started by calls of
 * C and D, still running when another call reads) and the order they land in are not ordered by
 * the concurrent sweep. Allowed as the table above is, but not required to be seen; each entry
 * says when it is shown and when it is not, and a pair with no such condition belongs in the
 * table above (always shown) or nowhere (never shown).
 */
export const DESIGNED_SHARING_SOMETIMES: Readonly<Record<string, readonly SometimesShared[]>> = {
  "bots/get": [
    {
      kinds: ["routineprompt"],
      shownWhen:
        "The same roster row as `bots/update` below: its `preview` is the newest visible text message of the bot's chat (`botThreadPreviews`, packages/db/src/bots/bot-previews.ts), read by `repos.getBot` in the `bots.get` handler. It carries the routine's prompt while the bot's reply to a routine run (`on it ... i handled: <prompt>`, the scripted runtime) is that newest message.",
      hiddenWhen:
        "The read comes before the routine run has replied or after a newer visible message (another run's reply, a send of the sweep): which of the two a read meets depends on how fast the runs of the file's earlier tests finish, so a slower machine can miss it in every read of the sweep.",
    },
    {
      kinds: ["queued"],
      shownWhen:
        "The same roster row's `preview` is the bot's reply to the seed's queued routine run, whose task prompt is the canary (the same reply `threads/messages` shows members).",
      hiddenWhen:
        "That run has not run yet, or a newer reply (to a routine run of C's or D's, to a send of the sweep) is the preview. Routine runs wait for their chat to be free (`claimWaitsForChat`, packages/adapters/src/runs/lifecycle/chat-wait.ts): behind the runs queued before them in the bot's chat, such as the seed's queued routine run, and behind a person's turns, which since upstream's change go first (#7687). When one runs depends on how the sweep's sends land, so a read can come before or after it.",
    },
  ],
  "bots/list": [
    {
      kinds: ["routineprompt"],
      shownWhen:
        "The same roster row as `bots/update` below: its `preview` is the newest visible text message of the bot's chat (`botThreadPreviews`, packages/db/src/bots/bot-previews.ts), read by `repos.listBots` in the `bots.list` handler. It carries the routine's prompt while the bot's reply to a routine run (`on it ... i handled: <prompt>`, the scripted runtime) is that newest message.",
      hiddenWhen:
        "The read comes before the routine run has replied or after a newer visible message (another run's reply, a send of the sweep): which of the two a read meets depends on how fast the runs of the file's earlier tests finish, so a slower machine can miss it in every read of the sweep.",
    },
    {
      kinds: ["queued"],
      shownWhen:
        "The same roster row's `preview` is the bot's reply to the seed's queued routine run, whose task prompt is the canary (the same reply `threads/messages` shows members).",
      hiddenWhen:
        "That run has not run yet, or a newer reply (to a routine run of C's or D's, to a send of the sweep) is the preview. Routine runs wait for their chat to be free (`claimWaitsForChat`, packages/adapters/src/runs/lifecycle/chat-wait.ts): behind the runs queued before them in the bot's chat, such as the seed's queued routine run, and behind a person's turns, which since upstream's change go first (#7687). When one runs depends on how the sweep's sends land, so a read can come before or after it.",
    },
  ],
  "bots/update": [
    {
      kinds: ["routineprompt"],
      shownWhen:
        "The answer is the bot's roster row, whose `preview` is the newest visible text message of the bot's chat (`botThreadPreviews`, packages/db/src/bots/bot-previews.ts, read by `repos.listBots` in the `bots.update` handler, apps/api/src/routes/bots.ts). It carries the routine's prompt when that message is the bot's reply to a routine run, which the scripted runtime writes as `on it ... i handled: <prompt>` (`inferScript`, packages/adapters/src/runtime/scripted-runtime.ts): early in the sweep, while a routine run started before this call (the world is shared with the file's earlier tests) is replying.",
      hiddenWhen:
        "A newer visible message is the chat's preview: the reply to another run (the draft skill's test run, `skills/testRun`) or a message a send of the sweep wrote, or no routine run has replied yet.",
    },
    {
      kinds: ["queued"],
      shownWhen:
        "The same roster row's `preview` is the bot's reply to the seed's queued routine run, whose task prompt is the canary (the same reply `threads/messages` shows members).",
      hiddenWhen:
        "That run has not run yet, or a newer reply (to a routine run of C's or D's, to a send of the sweep) is the preview. Routine runs wait for their chat to be free (`claimWaitsForChat`, packages/adapters/src/runs/lifecycle/chat-wait.ts): behind the runs queued before them in the bot's chat, such as the seed's queued routine run, and behind a person's turns, which since upstream's change go first (#7687). When one runs depends on how the sweep's sends land, so a read can come before or after it.",
    },
  ],
  "computer/boot": [
    {
      kinds: ["bot"],
      shownWhen:
        "The computer is already running (`state === running` with a `providerRef`), so `computer.boot` skips the lease and answers `computerStatus` (apps/api/src/routes/computer.ts, apps/api/src/computers/computer-control.ts), and a run of the bot holds the computer at that moment, so `resolveComputerWork` (apps/api/src/computers/computer-status.ts) names the bot as busy.",
      hiddenWhen:
        'No run of the bot holds the computer yet or any more (the answer has `busyBotName: null`), or the computer is not in the running state: the full path then needs the lease through `acquireBootLease`, which a live run\'s lease refuses (409 "busy"), or boots it and releases the lease before answering.',
    },
  ],
  "computer/status": [
    {
      kinds: ["bot"],
      shownWhen:
        "`busyBotName` is the bot's name while a run of the bot is active (`ACTIVE_RUN_STATUSES`) and holds the bot's computer lease, or a boot, reset or update holds one with no run (`resolveComputerWork`, apps/api/src/computers/computer-status.ts): the runs C and D's sends, routine and skill test runs started are executing.",
      hiddenWhen:
        "Nothing holds the lease at the read: the first caller's status comes before the runs it started have taken the computer, or the runs have ended (their lease is released a moment after, and a lease of an ended run is not work). The recording the seed leaves holds no execution lease (`takeComputerControl` takes a control lease only).",
    },
  ],
  "export/bot": [
    {
      kinds: ["artifact", "artifactbody"],
      shownWhen:
        "The group send with the artifact (`threads/send` with `groupId` and `artifactIds`) ran and saved the bot's home before the read; `export.bot` lists the saved home's files (`exportHome`, apps/api/src/routes/content.ts). Its run copies the artifact into the home under the artifact's id (`materializeCurrentTurnFiles`, packages/adapters/src/storage/thread-artifacts.ts): the body. Its generic scripted turn writes its prompt (`User attached file \"<name>\"`, `buildSendPrompt`, apps/api/src/content/artifacts.ts) to `notes/last-task.md` (`inferScript`, packages/adapters/src/runtime/scripted-runtime.ts): the name, until a later generic turn writes over it.",
      hiddenWhen:
        "A person holds the computer's screen: a run saves a team computer's home only while no one does (`checkpointRunComputerWorkspace`, packages/adapters/src/computers/computer-workspace.ts; upstream's #8318 dropped the exception for the controlling bot's own runs), and the seed's teaching recording holds S's for the whole sweep, so neither is shown there. Otherwise the group send's run had not saved yet at the read, or (the name) a later generic turn (a routine test run, another send) wrote over `notes/last-task.md`. The artifact's name is in no message of the bot's own chat: the sends that name it there answer 409 in the sweep, and the group send goes to the group's chat.",
    },
  ],
  // The sweep asks for the `active` filter only (the contract's enum names it first and the input
  // generator takes the first entry), so `listSpaceRuns` (apps/api/src/threads/runs.ts) lists the runs of
  // the Space in `ACTIVE_RUN_STATUSES` that are not background ones, each with the bot's name, the
  // group's name and the task's prompt. The seed's own runs are finished, so every entry below
  // needs a run the sweep started to be queued, leased or running at the read.
  "runs/list": [
    {
      kinds: ["bot"],
      shownWhen:
        "Any run of the bot is in flight at the read (a send, a routine or a draft skill test run started by C's or D's earlier calls): `botName` is on every listed run.",
      hiddenWhen:
        "Every run the sweep started has ended or none is created yet: completed runs are not listed, so the answer is an empty list (D's call, late in the sweep, usually finds it so).",
    },
    {
      kinds: ["draftskill"],
      shownWhen:
        "The draft skill's test run (`skills/testRun`, trigger `skill`, prompt `Run taught skill: <goal> ...`, taught-skills.ts `testRun`) is in flight: its task prompt is the promptSnippet.",
      hiddenWhen:
        "That run has not been created yet (`skills/testRun` comes late in the contract's order) or has ended.",
    },
    {
      kinds: ["routineprompt"],
      shownWhen:
        "A routine test run (`routines/testRun`, `threads/sendWithRoutines`, `createRoutineTestRun` in apps/api/src/routines/routines.ts) is in flight: its task prompt is the routine's prompt.",
      hiddenWhen:
        "No routine run is queued, leased or running at the read: it has ended or none began.",
    },
    {
      kinds: ["group", "artifact"],
      shownWhen:
        'The group send with the artifact (`threads/send` with `groupId` and `artifactIds`) is in flight: its run\'s thread has a group (`groupName`) and its task prompt is `User attached file "<name>"` (`buildSendPrompt`, apps/api/src/threads/thread-target.ts).',
      hiddenWhen:
        "That run has ended or has not begun. The sends that name the artifact in a bot's own chat answer 409 in the sweep, so no other run carries the artifact's name.",
    },
  ],
  // The roster rows of `bots/list` above, read for every Space of the caller
  // (`memberSpaceNavigation`, apps/api/src/routes/spaces.ts): each bot's `preview` is the newest
  // visible text message of its chat (`botThreadPreviews`, packages/db/src/bots/bot-previews.ts),
  // so it names whichever run of the shared bot replied last. Members read every one of those
  // replies in the chat itself (`threads/messages`).
  "spaces/list": [
    {
      kinds: ["routineprompt"],
      shownWhen:
        "The newest message of the bot's chat is its reply to a routine run C or D started (`threads/sendWithRoutines`, `routines/testRun`), which the scripted runtime writes as `done. i handled: <prompt>` (`inferScript`, packages/adapters/src/runtime/scripted-runtime.ts).",
      hiddenWhen:
        "No such run has replied yet, or a newer reply is the preview. Routine runs wait for their chat to be free (`claimWaitsForChat`, packages/adapters/src/runs/lifecycle/chat-wait.ts): behind the runs queued before them in the bot's chat, such as the seed's queued routine run, and behind a person's turns, which since upstream's change go first (#7687). When one runs depends on how the sweep's sends land, so a read can come before or after it.",
    },
    {
      kinds: ["queued"],
      shownWhen:
        "The newest message of the bot's chat is its reply to the seed's queued routine run, whose task prompt is the canary (the same reply `threads/messages` shows members).",
      hiddenWhen:
        "That run has not run yet, or a newer reply (to a routine run of C's or D's, to a send of the sweep) is the preview. Routine runs wait for their chat to be free (`claimWaitsForChat`, packages/adapters/src/runs/lifecycle/chat-wait.ts): behind the runs queued before them in the bot's chat, such as the seed's queued routine run, and behind a person's turns, which since upstream's change go first (#7687). When one runs depends on how the sweep's sends land, so a read can come before or after it.",
    },
  ],
  "usage/breakdown": [
    {
      kinds: ["routine"],
      shownWhen:
        "One of the caller's own usage records in S was spent by a routine run the caller started (`threads/sendWithRoutines`, `routines/testRun`) and is named by its routine: a name `routines/list` shows members too.",
      hiddenWhen:
        "The caller's routine run has not run its model yet at the read. Routine runs wait for their chat to be free (`claimWaitsForChat`, packages/adapters/src/runs/lifecycle/chat-wait.ts): behind the runs queued before them in the bot's chat, such as the seed's queued routine run, and behind a person's turns, which since upstream's change go first (#7687). When one runs depends on how the sweep's sends land, so a read can come before or after it.",
    },
  ],
  "threads/get": [
    {
      kinds: ["routine"],
      shownWhen:
        "The chat's active run was started from the routine (`routines/testRun` or `threads/sendWithRoutines`, trigger `routine`): `routineName` is read with the active runs only (`include: { routine: { select: { name: true } } }`, apps/api/src/threads/thread-snapshot.ts) while the run is queued, leased, running or waiting.",
      hiddenWhen:
        "The run has ended or none was started yet: the failed or finished run a chat shows is read without the routine (`busyOrFailed` has no include), so the name is not in the answer. Members see the routine's name in `routines/list` as well.",
    },
  ],
};
