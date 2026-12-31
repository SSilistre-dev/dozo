import { SandboxAllowanceUsedError } from "@rakazo/adapter-kit";
import type { SkillPlaybook, TeachRecordingEvent } from "@rakazo/core";
import { buildPlaybookFromRecording, ClientError, typedValuesFromRecording } from "@rakazo/core";
import { IsolationError } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const allowance = vi.hoisted(() => ({ usedUp: vi.fn(async () => false) }));
const upstream = vi.hoisted(() => ({
  start: vi.fn(async () => ({ id: "skill-1" })),
  updateDraft: vi.fn(async () => ({ id: "skill-1", status: "saved" })),
  list: vi.fn(async () => ["listed"]),
  get: vi.fn(async () => "got"),
  remove: vi.fn(async () => ({ ok: true as const })),
}));
const rejected = vi.hoisted(() => vi.fn(async (_db: unknown, _skill: unknown) => true));

vi.mock("@rakazo/adapters", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sandboxAllowanceUsedUp: allowance.usedUp,
  rejectSkillSuggestion: rejected,
}));
/** The database each upstream service was made with: the remove of a suggestion makes one on its transaction. */
const upstreamDbs = vi.hoisted(() => [] as unknown[]);
vi.mock("./bots/taught-skills.js", () => ({
  createTaughtSkillsService: (deps: { prisma: unknown }) => {
    upstreamDbs.push(deps.prisma);
    return upstream;
  },
}));
const reported = vi.hoisted(() => vi.fn());
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  reportJsonColumnOnce: reported,
}));

const {
  createTaughtSkillsService,
  forgetOldTeachTyping,
  FORGET_PAGE,
  SKILL_CHANGED,
  SKILL_NOT_DRAFT,
  TEACH_RECORDING_UNREADABLE,
} = await import("./dozo-taught-skills.js");

const actor = { userId: "ada", spaceId: "space-1", email: "ada@example.test" } as never;

function setup(
  computer: Record<string, unknown> | null,
  provisionKind?: () => Promise<string>,
  bot: Record<string, unknown> = {},
  own: Record<string, unknown> | null = null,
) {
  const runs = { updateManyAndReturn: vi.fn() };
  const prisma = {
    bot: {
      findUnique: vi.fn(async () => ({ id: "bot-1", spaceId: "space-1", computer, ...bot })),
    },
    thread: { findUnique: vi.fn(async () => null) },
    computer: { findUnique: vi.fn(async () => own) },
    run: runs,
  };
  const service = createTaughtSkillsService({
    prisma,
    sandbox: { provisionKind },
  } as never);
  return { service, prisma, runs };
}

const stopped = {
  spaceId: "space-1",
  kind: "docker",
  homeKey: "home-1",
  state: "stopped",
  providerRef: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  allowance.usedUp.mockResolvedValue(false);
});

describe("start", () => {
  it("refuses a plan with no computer time left before anything is cancelled", async () => {
    allowance.usedUp.mockResolvedValue(true);
    const { service, runs } = setup(stopped, async () => "cloud");
    await expect(service.start(actor, "bot-1", "Sign in")).rejects.toBeInstanceOf(
      SandboxAllowanceUsedError,
    );
    expect(allowance.usedUp).toHaveBeenCalledWith(expect.anything(), {
      spaceId: "space-1",
      kind: "cloud",
    });
    expect(upstream.start).not.toHaveBeenCalled();
    expect(runs.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("starts as upstream does when time is left, the computer runs or there is none", async () => {
    await setup(stopped).service.start(actor, "bot-1", "Sign in");
    expect(allowance.usedUp).toHaveBeenCalledWith(expect.anything(), {
      spaceId: "space-1",
      kind: "docker",
    });
    allowance.usedUp.mockResolvedValue(true);
    await setup({ ...stopped, state: "running", providerRef: "ref" }).service.start(
      actor,
      "bot-1",
      "Sign in",
    );
    await setup(null).service.start(actor, "bot-1", "Sign in");
    expect(upstream.start).toHaveBeenCalledTimes(3);
    expect(allowance.usedUp).toHaveBeenCalledOnce();
  });

  it("checks the person's own computer on a private bot, not the bot's", async () => {
    allowance.usedUp.mockResolvedValue(true);
    const running = { ...stopped, state: "running", providerRef: "ref" };
    const privately = { conversationMode: "private" };
    await expect(
      setup(running, undefined, privately, stopped).service.start(actor, "bot-1", "Sign in"),
    ).rejects.toBeInstanceOf(SandboxAllowanceUsedError);
    await setup(stopped, undefined, privately, running).service.start(actor, "bot-1", "Sign in");
    expect(upstream.start).toHaveBeenCalledOnce();
  });

  it("leaves a bot of another Space to upstream's own refusal", async () => {
    allowance.usedUp.mockResolvedValue(true);
    await setup(stopped, undefined, { spaceId: "space-2" }).service.start(actor, "bot-1", "x");
    expect(allowance.usedUp).not.toHaveBeenCalled();
    expect(upstream.start).toHaveBeenCalledOnce();
  });
});

const at = "2026-01-01T00:00:00.000Z";
const typing = (text: string): TeachRecordingEvent[] =>
  [...text].map((key) => ({ at, kind: "key", key }));
const events: TeachRecordingEvent[] = [
  ...typing("ali@example.test"),
  { at, kind: "key", key: "Tab" },
  ...typing("hunter2"),
  { at, kind: "key", key: "Tab" },
  { at, kind: "clipboard", sensitive: true },
];
const playbook = buildPlaybookFromRecording("Sign in", events);
const member = { userId: "bob", spaceId: "space-1", email: "bob@example.test" } as never;

/** A draft whose recording was never scrubbed (drafted by an older release), and its values. */
function saving(
  options: {
    skill?: Record<string, unknown>;
    bot?: Record<string, unknown>;
    stored?: Record<string, unknown> | null;
    cards?: Array<{ id: string; blocks: unknown[] }>;
    events?: Array<{ id: string; payload: unknown }>;
  } = {},
) {
  const skill = {
    id: "skill-1",
    spaceId: "space-1",
    userId: "ada",
    botId: "bot-1",
    name: "",
    goal: "Sign in",
    status: "draft",
    playbook,
    recording: {
      events,
      snapshots: [{ at, summary: "ali@example.test - Inbox - Mail" }],
      controlLeaseId: "lease-1",
    },
    ...options.skill,
  };
  const stored =
    options.stored === null
      ? null
      : {
          skillId: "skill-1",
          spaceId: "space-1",
          userId: "ada",
          values: JSON.stringify(typedValuesFromRecording(events)),
          suggestions: null,
          due: false,
          ...options.stored,
        };
  const steps: string[] = [];
  // The bot's shared chat, and each member's own with it.
  const thread = {
    findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => ({
      id: where.botId ? "thread-1" : "thread-own",
    })),
  };
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    steps.push("update");
    return { ...skill, ...data };
  });
  const tx = {
    $executeRaw: vi.fn(async () => {
      steps.push("lock");
      return 1;
    }),
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      // The values are forgotten past row security: any save forgets them.
      if (/current_setting|set_config/.test(strings.join("?"))) return [{}];
      if (strings.join("?").includes("FROM events")) {
        return (options.events ?? []).map((event) => ({ id: event.id }));
      }
      expect(strings.join("?")).toContain('DELETE FROM "dozo_teach_values"');
      steps.push("forget values");
      return stored ? [stored] : [];
    }),
    taughtSkill: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; spaceId: string } }) =>
        where.id === skill.id && where.spaceId === skill.spaceId ? skill : null,
      ),
      update,
    },
    bot: {
      findFirst: vi.fn(async () => ({ id: "bot-1", userId: "ada", ...options.bot })),
    },
    thread,
    message: { findMany: vi.fn(async () => options.cards ?? []) },
    event: {
      findMany: vi.fn(async () => options.events ?? []),
      update: vi.fn(async () => ({})),
    },
  };
  const append = vi.fn(async () => undefined);
  const prisma = {
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => {
      const result = await work(tx);
      steps.push("commit");
      return result;
    }),
    thread,
  };
  upstream.updateDraft.mockImplementation(async () => {
    steps.push("card");
    return { id: "skill-1", status: "saved" };
  });
  const service = createTaughtSkillsService({ prisma, events: { append } } as never);
  const written = () =>
    update.mock.calls[0]![0].data as {
      userId: string;
      status: string;
      name: string;
      playbook: SkillPlaybook;
      recording: { events: TeachRecordingEvent[]; snapshots: Array<{ summary: string }> };
    };
  return { service, steps, written, append, update, tx };
}

describe("save", () => {
  it("applies the decisions, forgets the values and scrubs the recording in one transaction", async () => {
    const { service, steps, written, append } = saving();
    const saved = await service.save(actor, "skill-1", "Sign in", {
      playbook,
      decisions: {
        "{{value 1}}": { action: "fixed" },
        "{{value 2}}": { action: "hidden", name: "password" },
      },
    });
    expect(saved).toEqual({ id: "skill-1", status: "saved" });
    expect(steps).toEqual(["lock", "forget values", "update", "commit", "card"]);
    const data = written();
    expect(data).toMatchObject({ userId: "ada", status: "saved", name: "Sign in" });
    expect(data.playbook.steps).toEqual([
      'Type the text "ali@example.test".',
      "Press key: Tab.",
      "Type {{password}}.",
      "Press key: Tab.",
      "Type {{value_3}}.",
    ]);
    expect(data.playbook.inputs).toEqual(["Sign in", "password (secret)", "value_3 (secret)"]);
    expect(JSON.stringify(data)).not.toContain("hunter2");
    expect(data.recording.events.filter((event) => event.key?.length === 1)).toEqual([]);
    expect(data.recording).toMatchObject({
      controlLeaseId: "lease-1",
      snapshots: [{ at, summary: "Mail" }],
      dozoScrubbed: true,
    });
    // The card and the thread follow the commit with what was saved.
    expect(upstream.updateDraft).toHaveBeenCalledWith(actor, "skill-1", {
      name: "Sign in",
      playbook: data.playbook,
    });
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "skill.saved",
        threadId: "thread-1",
        payload: { skillId: "skill-1", name: "Sign in" },
      }),
    );
  });

  it("makes every undecided value an input when saved without decisions", async () => {
    const { service, written } = saving({ skill: { name: "Old" } });
    await service.save(actor, "skill-1");
    expect(written().name).toBe("Old");
    expect(written().playbook.inputs).toEqual([
      "Sign in",
      "value_1",
      "value_2",
      "value_3 (secret)",
    ]);
  });

  it("refuses to keep a protected value as text, and writes nothing", async () => {
    const { service, update } = saving();
    await expect(
      service.save(actor, "skill-1", undefined, {
        playbook,
        decisions: { "{{value 3}}": { action: "fixed" } },
      }),
    ).rejects.toBeInstanceOf(ClientError);
    expect(update).not.toHaveBeenCalled();
    expect(upstream.updateDraft).not.toHaveBeenCalled();
  });

  it("lets someone else save without decisions, without the recording, values forgotten", async () => {
    const { service, steps, written } = saving();
    await expect(
      service.save(member, "skill-1", undefined, {
        playbook,
        decisions: { "{{value 1}}": { action: "fixed" } },
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await service.save(member, "skill-1");
    expect(steps).toContain("forget values");
    expect(written()).toMatchObject({ userId: "bob", playbook });
    expect(written().recording).toEqual({ events: [], snapshots: [] });
  });

  it("tells only its teacher's own chat about a skill taught on their own computer", async () => {
    const { service, append } = saving({
      skill: { memberUserId: "ada" },
      bot: { userId: "maker", conversationMode: "private" },
    });
    await service.save(actor, "skill-1");
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thread-own" }));
  });

  it("refuses someone who may not edit the bot, and writes nothing", async () => {
    for (const [skill, bot, refusal] of [
      [{}, { spaceRole: "user" }, { kind: "FORBIDDEN" }],
      [{}, { conversationMode: "private" }, { kind: "FORBIDDEN" }],
      [{}, { access: "selected" }, IsolationError],
      [{ status: "saved" }, { spaceRole: "user" }, { kind: "FORBIDDEN" }],
    ] as const) {
      const { service, update, tx } = saving({ skill, bot });
      const save =
        "status" in skill
          ? service.decideSavedValues(member, "skill-1", { steps: [], decisions: {} })
          : service.save(member, "skill-1");
      if (refusal === IsolationError) await expect(save).rejects.toBeInstanceOf(IsolationError);
      else await expect(save).rejects.toMatchObject(refusal);
      expect(update).not.toHaveBeenCalled();
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    }
  });

  it("refuses decisions for a saved skill, and saves one without them", async () => {
    const decided = {
      playbook,
      decisions: { "{{value 1}}": { action: "variable" as const, name: "email" } },
    };
    await expect(
      saving({ skill: { status: "saved" } }).service.save(actor, "skill-1", undefined, decided),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: SKILL_NOT_DRAFT });
    const saved = saving({ skill: { status: "saved" } });
    await saved.service.save(actor, "skill-1");
    expect(saved.written().playbook).toEqual(playbook);
  });

  it("ignores values that are due or another person's", async () => {
    for (const stored of [{ due: true }, { userId: "bob" }]) {
      const { service, written } = saving({ stored });
      await service.save(actor, "skill-1");
      expect(written().playbook).toEqual(playbook);
    }
    const none = saving({ stored: null });
    await none.service.save(actor, "skill-1");
    expect(none.written().playbook).toEqual(playbook);
  });

  it("refuses a recording and a skill of another Space", async () => {
    await expect(
      saving({ skill: { status: "recording" } }).service.save(actor, "skill-1"),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(
      saving({ skill: { spaceId: "space-2" } }).service.save(actor, "skill-1"),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("says what each kept click hit and keeps no picture, label or window of the rest", async () => {
    const click = (x: number, y: number): TeachRecordingEvent => ({
      at,
      kind: "pointer",
      x,
      y,
      type: "click",
    });
    // Clicks at 0 (before the email), 18 (before hunter2), 27 (before the protected paste), 29.
    const clicked: TeachRecordingEvent[] = [
      click(10, 20),
      ...events.slice(0, 17),
      click(30, 40),
      ...events.slice(17, 25),
      click(50, 60),
      events[25]!,
      click(70, 80),
    ];
    const clickedPlaybook = buildPlaybookFromRecording("Sign in", clicked);
    const window = "Sign in – Browser";
    const { service, written } = saving({
      skill: {
        playbook: clickedPlaybook,
        recording: {
          events: clicked,
          snapshots: [],
          dozoTargets: [0, 18, 27, 29].map((eventIndex) => ({ eventIndex, window })),
        },
      },
      stored: {
        values: JSON.stringify(typedValuesFromRecording(clicked)),
        targets: JSON.stringify([0, 18, 29].map((eventIndex) => ({ eventIndex, image: "AAAA" }))),
      },
    });
    await service.save(actor, "skill-1", "Sign in", {
      playbook: clickedPlaybook,
      decisions: { "{{value 2}}": { action: "hidden", name: "password" } },
      removedTargets: ["29"],
      labels: { "0": "Email field", "18": "Password field", "29": "Done" },
    });
    expect(written().playbook.steps.filter((step) => step.includes("near"))).toEqual([
      `Click "Email field" in "${window}" (near 10, 20).`,
    ]);
    expect(written().playbook.steps).toContain("Click left button at (30, 40).");
    expect(written().playbook.steps).toContain("Click left button at (50, 60).");
    expect(written().playbook.steps).toContain("Click left button at (70, 80).");
    expect(written().recording).not.toHaveProperty("dozoTargets");
  });

  it("refuses a label for a click with no picture kept, and writes nothing", async () => {
    const pictured = { targets: JSON.stringify([{ eventIndex: 0, image: "AAAA" }]) };
    for (const [who, labels] of [
      [actor, { "5": "Password field" }],
      [member, { "0": "Email field" }],
    ] as const) {
      const { service, update } = saving({ stored: pictured });
      await expect(
        service.save(who, "skill-1", "Sign in", { playbook, decisions: {}, labels }),
      ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
      expect(update).not.toHaveBeenCalled();
    }
  });

  it("refuses, as the person can act on, a recording not in its shape, and writes nothing", async () => {
    const broken = { events: [null, { kind: 7 }], snapshots: [] };
    const { service, update } = saving({ skill: { recording: broken } });
    await expect(service.save(actor, "skill-1")).rejects.toMatchObject({
      kind: "CONFLICT",
      code: TEACH_RECORDING_UNREADABLE,
    });
    expect(update).not.toHaveBeenCalled();
    // Someone else gets the skill without the recording, so it is never read.
    const other = saving({ skill: { recording: broken } });
    await other.service.save(member, "skill-1");
    expect(other.written().recording).toEqual({ events: [], snapshots: [] });
  });

  it("leaves a recording forgotten when drafted as it is", async () => {
    const forgotten = { events: [], snapshots: [{ at, summary: "Mail" }], dozoScrubbed: true };
    const { service, written } = saving({ skill: { recording: forgotten } });
    await service.save(actor, "skill-1");
    expect(written().recording).toEqual(forgotten);
  });

  it("keeps upstream's other procedures", () => {
    expect(setup(null).service.updateDraft).toBe(upstream.updateDraft);
  });
});

describe("remove", () => {
  const skill = (id: string, name: string, goal: string, status = "draft") => ({
    id,
    botId: "bot-1",
    spaceId: "space-1",
    name,
    goal,
    status,
  });
  const skills: Record<string, Record<string, unknown>> = {
    "skill-1": skill("skill-1", "Weekly report", "g"),
    "skill-2": skill("skill-2", "", "Sort the inbox", "saved"),
    "skill-3": skill("skill-3", "Sign in", "g", "recording"),
  };
  const service = (prisma: Record<string, unknown>) =>
    createTaughtSkillsService({ prisma } as never);
  const prisma = () => {
    const tx = { name: "tx" };
    const order: string[] = [];
    return {
      tx,
      order,
      taughtSkill: {
        findFirst: vi.fn(async ({ where }: { where: { id: string; spaceId: string } }) =>
          where.spaceId === "space-1" ? (skills[where.id] ?? null) : null,
        ),
      },
      $transaction: vi.fn(async (work: (db: unknown) => unknown) => {
        order.push("begin");
        try {
          return await work(tx);
        } finally {
          order.push("end");
        }
      }),
    };
  };

  it("deletes a draft or saved skill and turns it down in one transaction", async () => {
    const db = prisma();
    rejected.mockImplementation(async () => {
      db.order.push("reject");
      return true;
    });
    upstream.remove.mockImplementation(async () => {
      db.order.push("delete");
      return { ok: true as const };
    });
    expect(await service(db).remove(actor, "skill-1")).toEqual({ ok: true });
    expect(db.order).toEqual(["begin", "reject", "delete", "end"]);
    // The delete ran on a service made with the transaction.
    expect(upstreamDbs.at(-1)).toBe(db.tx);
    expect(upstream.remove).toHaveBeenCalledWith(actor, "skill-1");
    expect(db.taughtSkill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "skill-1", spaceId: "space-1" } }),
    );
    expect(rejected).toHaveBeenCalledExactlyOnceWith(db.tx, {
      id: "skill-1",
      botId: "bot-1",
      spaceId: "space-1",
      name: "Weekly report",
    });
    // A skill without a name is turned down by the name its card shows.
    await service(db).remove(actor, "skill-2");
    expect(rejected).toHaveBeenLastCalledWith(
      db.tx,
      expect.objectContaining({ name: "Sort the inbox" }),
    );
  });

  it("fails the whole transaction when the delete fails, so nothing is turned down alone", async () => {
    const db = prisma();
    upstream.remove.mockRejectedValueOnce(new Error("database down"));
    await expect(service(db).remove(actor, "skill-1")).rejects.toThrow("database down");
    expect(db.$transaction).toHaveBeenCalledOnce();
  });

  it("ends a live recording as upstream does, turning nothing down, and refuses another Space's", async () => {
    const db = prisma();
    upstream.remove.mockResolvedValueOnce({ ok: true });
    expect(await service(db).remove(actor, "skill-3")).toEqual({ ok: true });
    expect(db.$transaction).not.toHaveBeenCalled();
    await expect(service(db).remove(actor, "gone")).rejects.toBeInstanceOf(IsolationError);
    expect(rejected).not.toHaveBeenCalled();
  });
});

describe("forgetOldTeachTyping", () => {
  /** Skills as the previous release left them, by id, and what the forgetting wrote. */
  function old(rows: Record<string, Record<string, unknown> | null>, found = Object.keys(rows)) {
    const written: Array<{ id: unknown; recording: Record<string, unknown> }> = [];
    const steps: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...params: unknown[]) => {
        if (!strings.join("?").includes("FOR UPDATE")) throw new Error("expected skill lock");
        const [id] = params[2] as string[];
        steps.push(`lock ${id}`);
        return [{ id }];
      }),
      $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...params: unknown[]) => {
        written.push({ id: params[1], recording: JSON.parse(params[0] as string) });
        return 1;
      }),
      taughtSkill: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows[where.id]),
      },
    };
    const prisma = {
      $queryRaw: vi.fn(async () => found.map((id) => ({ id }))),
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work({ ...tx })),
    };
    return { prisma, written, steps };
  }

  const left = {
    status: "draft",
    recording: {
      events: [...events, { at, kind: "snapshot", summary: "hunter2 - Search - Browser" }],
      snapshots: [
        { at, summary: "hunter2 - Search - Browser" },
        { at, summary: "hunter2" },
      ],
      controlLeaseId: "lease-1",
      dozoSuggestions: {},
    },
  };

  it("keeps one event per typed run and only application names, under the row lock", async () => {
    const { prisma, written, steps } = old({ "skill-1": left });
    expect(await forgetOldTeachTyping(prisma as never, { spaceId: "space-1" })).toEqual({
      looked: 1,
      last: "skill-1",
    });
    expect(steps).toEqual(["lock skill-1"]);
    expect(written).toHaveLength(1);
    const [{ id, recording }] = written as [(typeof written)[number]];
    expect(id).toBe("skill-1");
    expect(JSON.stringify(recording)).not.toMatch(/hunter2|ali@example/);
    expect(recording).toMatchObject({
      snapshots: [{ at, summary: "Browser" }],
      controlLeaseId: "lease-1",
      dozoScrubbed: true,
    });
    expect(recording).not.toHaveProperty("dozoSuggestions");
    expect(buildPlaybookFromRecording("x", recording.events as never).steps).toEqual(
      buildPlaybookFromRecording("x", left.recording.events as never).steps,
    );
    // Only skills of the scope that still hold something, a page at a time.
    const [strings, ...params] = prisma.$queryRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const query = strings.join("?");
    expect(query).toContain("status <> 'recording'");
    expect(query).toContain("dozoScrubbed");
    expect(query).toContain("ORDER BY id");
    expect(params).toEqual([null, null, "space-1", "space-1", null, null, null, null, FORGET_PAGE]);
  });

  it("leaves a skill that became live, was forgotten meanwhile or went", async () => {
    const { prisma, written } = old({
      a: { ...left, status: "recording" },
      b: { ...left, recording: { ...left.recording, dozoScrubbed: true } },
      c: null,
    });
    expect(await forgetOldTeachTyping(prisma as never, {})).toEqual({ looked: 3, last: "c" });
    expect(written).toEqual([]);
  });

  it("reports a recording not in its stored shape and goes on with the next skill", async () => {
    const broken = { ...left, recording: { ...left.recording, snapshots: [{ at, summary: 7 }] } };
    const { prisma, written } = old({ a: broken, b: left });
    expect(await forgetOldTeachTyping(prisma as never, { after: "0" })).toEqual({
      looked: 2,
      last: "b",
    });
    expect(written.map(({ id }) => id)).toEqual(["b"]);
    expect(reported).toHaveBeenCalledWith(expect.any(String), {
      table: "taught_skills",
      column: "recording",
      id: "a",
    });
    // Paged on from the last skill looked at.
    expect((prisma.$queryRaw.mock.calls[0] as unknown[]).slice(7, 9)).toEqual(["0", "0"]);
  });

  it("still reads skills when forgetting fails", async () => {
    const broken = { ...left, recording: { ...left.recording, events: [{ at, kind: "key" }, 3] } };
    const { prisma } = old({ a: broken });
    const service = createTaughtSkillsService({ prisma } as never);
    expect(await service.list(actor, "bot-1")).toEqual(["listed"]);
    prisma.$queryRaw.mockRejectedValueOnce(new Error("database gone"));
    expect(await service.get(actor, "skill-1")).toBe("got");
  });

  it("is what reading skills does first", async () => {
    const { prisma } = old({});
    const service = createTaughtSkillsService({ prisma } as never);
    expect(await service.list(actor, "bot-1")).toEqual(["listed"]);
    expect(await service.get(actor, "skill-1")).toBe("got");
    const scopes = prisma.$queryRaw.mock.calls.map((call) => (call as unknown[]).slice(1, 7));
    expect(scopes).toEqual([
      [null, null, "space-1", "space-1", "bot-1", "bot-1"],
      ["skill-1", "skill-1", "space-1", "space-1", null, null],
    ]);
    expect(upstream.list).toHaveBeenCalledWith(actor, "bot-1");
    expect(upstream.get).toHaveBeenCalledWith(actor, "skill-1");
  });
});

describe("decideSavedValues", () => {
  // A skill an older release saved, with what was typed verbatim in its steps.
  const old = {
    ...playbook,
    inputs: ["Sign in"],
    steps: ['Type "ali@example.test".', "Press key: Tab.", 'Type "hunter2".'],
  };
  const decisions = {
    "{{value 1}}": { action: "variable" as const, name: "email" },
    "{{value 2}}": { action: "hidden" as const, name: "password" },
  };

  it("turns the steps' text into inputs in one transaction, then updates the card", async () => {
    const { service, steps, written } = saving({ skill: { status: "saved", playbook: old } });
    await service.decideSavedValues(actor, "skill-1", { steps: old.steps, decisions });
    expect(steps).toEqual(["lock", "update", "commit", "card"]);
    expect(written().playbook.steps).toEqual([
      "Type {{email}}.",
      "Press key: Tab.",
      "Type {{password}}.",
    ]);
    expect(written().playbook.inputs).toEqual(["Sign in", "email", "password (secret)"]);
    expect(JSON.stringify(written())).not.toContain("hunter2");
    // The teacher keeps the recording, with anything typed in it forgotten.
    expect(written().recording.events.filter((event) => event.key?.length === 1)).toEqual([]);
    expect(upstream.updateDraft).toHaveBeenCalledWith(actor, "skill-1", {
      name: "",
      playbook: written().playbook,
    });
  });

  it("brings the card's earlier copies in the thread's history to the new steps", async () => {
    const card = { kind: "skill_draft", skillId: "skill-1", name: "Old", playbook: old };
    const other = { kind: "skill_draft", skillId: "skill-2", playbook: old };
    const { service, tx, written } = saving({
      skill: { status: "saved", playbook: old },
      cards: [
        { id: "m1", blocks: [{ kind: "text", text: "hi" }, card] },
        { id: "m2", blocks: [{ kind: "text", text: "no card" }] },
      ],
      events: [
        { id: "e1", payload: { messageId: "m1", role: "bot", blocks: [card, other] } },
        { id: "e2", payload: "another shape" },
      ],
    });
    await service.decideSavedValues(actor, "skill-1", { steps: old.steps, decisions });
    expect(tx.event.update).toHaveBeenCalledOnce();
    expect(tx.event.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: {
        payload: {
          messageId: "m1",
          role: "bot",
          blocks: [{ ...card, playbook: written().playbook }, other],
        },
      },
    });
  });

  it("rewrites no history when the thread has no card of the skill", async () => {
    const { service, tx } = saving({
      skill: { status: "saved", playbook: old },
      cards: [{ id: "m2", blocks: [{ kind: "text", text: "no card" }] }],
    });
    await service.decideSavedValues(actor, "skill-1", { steps: old.steps, decisions });
    expect(tx.event.findMany).not.toHaveBeenCalled();
    const none = saving({ skill: { status: "saved", playbook: old } });
    none.tx.thread.findUnique.mockResolvedValueOnce(null as never);
    await none.service.decideSavedValues(actor, "skill-1", { steps: old.steps, decisions });
    expect(none.tx.message.findMany).not.toHaveBeenCalled();
  });

  it("lets any member decide, who then owns it without the recording", async () => {
    const { service, written } = saving({ skill: { status: "saved", playbook: old } });
    await service.decideSavedValues(member, "skill-1", { steps: old.steps, decisions });
    expect(written()).toMatchObject({ userId: "bob" });
    expect(written().recording).toEqual({ events: [], snapshots: [] });
  });

  it("refuses steps that changed since they were read, a draft, and another Space", async () => {
    const changed = saving({ skill: { status: "saved", playbook: old } });
    await expect(
      changed.service.decideSavedValues(actor, "skill-1", { steps: ["Other"], decisions }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: SKILL_CHANGED });
    expect(changed.update).not.toHaveBeenCalled();
    await expect(
      saving({ skill: { playbook: old } }).service.decideSavedValues(actor, "skill-1", {
        steps: old.steps,
        decisions,
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(
      saving({ skill: { spaceId: "space-2" } }).service.decideSavedValues(actor, "skill-1", {
        steps: old.steps,
        decisions,
      }),
    ).rejects.toBeInstanceOf(IsolationError);
  });
});
