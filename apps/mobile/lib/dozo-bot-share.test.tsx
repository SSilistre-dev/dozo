// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Save = {
  save: (input: never, send: unknown) => Promise<unknown>;
  stale?: unknown[];
  onSaved?: (result: never) => unknown;
  onFailed?: (error: Error) => unknown;
};

const api = vi.hoisted(() => ({
  status: { data: undefined, isError: false } as { data?: unknown; isError: boolean },
  preview: undefined as unknown,
  send: vi.fn(),
  alert: vi.fn(),
  share: vi.fn(),
  push: vi.fn(),
  header: undefined as unknown,
  previewInputs: [] as unknown[],
  statusEnabled: undefined as boolean | undefined,
  previewError: undefined as unknown,
  refetch: vi.fn(),
}));

// The hub's settings rows are other features, tested on their own.
vi.mock("../components/dozo-bot-calls-row", () => ({ DozoBotCallsRow: () => null }));
vi.mock("../components/dozo-bot-trust-row", () => ({ DozoBotTrustRow: () => null }));
vi.mock("../components/dozo-bot-stats-row", () => ({ DozoBotStatsRow: () => null }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
    i18n: { date: (value: Date) => value.toISOString().slice(0, 10) },
  }),
}));
vi.mock("./i18n/i18n", () => ({ useUiLocale: () => "en" }));
vi.mock("./layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: api.push }),
  useLocalSearchParams: () => ({ botId: "bot-1", name: "Ada" }),
}));
vi.mock("../components/ui/load-failure", () => ({
  LoadFailure: ({ message, onRetry }: { message: string; onRetry: () => void }) => (
    <button type="button" onClick={onRetry}>
      {message}
    </button>
  ),
}));
vi.mock("react-native", () => ({
  ActivityIndicator: ({ accessibilityLabel }: { accessibilityLabel: string }) => (
    <progress aria-label={accessibilityLabel} />
  ),
  Alert: { alert: api.alert },
  Share: { share: api.share },
  StyleSheet: { create: <T,>(styles: T) => styles },
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children, style }: { children?: ReactNode; style?: { writingDirection?: string } }) => (
    <p dir={style?.writingDirection}>{children}</p>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children, edges }: { children?: ReactNode; edges?: string[] }) => (
    <div data-edges={edges?.join()}>{children}</div>
  ),
}));
vi.mock("./api/user-error", () => ({
  errorText: (error: Error, fallback: string) => error.message || fallback,
}));
vi.mock("./native/native", () => ({
  native: { label: "label" },
  useThemedStyles: (create: () => unknown) => create(),
}));
vi.mock("./navigation/screen-header", () => ({
  useScreenHeader: (options: unknown) => {
    api.header = options;
  },
}));
vi.mock("./query/query", () => ({
  rpcQuery: (proc: string, input?: unknown) => ({ queryKey: [proc, input] }),
  useSave: (options: Save) => ({
    pending: false,
    run: (input: never) =>
      options
        .save(input, api.send)
        .then((result) => options.onSaved?.(result as never))
        .catch((error: Error) => options.onFailed?.(error)),
  }),
}));
vi.mock("./query/screen-query", () => ({
  useScreenQuery: (read: { queryKey: [string, unknown] }, options?: { enabled?: boolean }) => {
    if (read.queryKey[0] === "dozoBotShares/status") {
      api.statusEnabled = options?.enabled;
      return api.status;
    }
    api.previewInputs.push(read.queryKey[1]);
    return { data: api.preview, error: api.previewError, refetch: api.refetch };
  },
}));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ label, children }: { label?: string; children?: ReactNode }) => (
    <section>
      {label ? <h2>{label}</h2> : null}
      {children}
    </section>
  ),
  SettingsFooter: ({ children }: { children: string }) => <small>{children}</small>,
  SettingsRow: ({
    title,
    onPress,
    destructive,
    disabled,
  }: {
    title: string;
    onPress?: () => void;
    destructive?: boolean;
    disabled?: boolean;
  }) =>
    onPress ? (
      <button type="button" data-destructive={destructive} disabled={disabled} onClick={onPress}>
        {title}
      </button>
    ) : (
      <span>{title}</span>
    ),
  SettingsSwitch: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: boolean;
    onChange: (value: boolean) => void;
  }) => (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={value}
      onClick={() => onChange(!value)}
    >
      {String(value)}
    </button>
  ),
}));

import DozoBotShare from "../app/dozo-bot-share";
import { useDozoBotShareActions } from "../components/dozo-bot-share";
import { useDozoBotActions } from "../components/dozo-extensions";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const buttons = () => [...container.querySelectorAll("button")];
const button = (text: string) => buttons().find((b) => b.textContent === text);

const definition = {
  name: "Ada",
  avatar: { color: null, avatarSet: null },
  instructions: "Be kind.\nBe brief.",
  description: "Helpful",
  routines: [{ name: "Morning", prompt: "Hi", crons: ["0 8 * * *", "0 9 * * 1"] }],
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  api.status = { data: { link: null }, isError: false };
  api.preview = { definition, fingerprint: "f".repeat(64), hasPicture: false };
  api.previewInputs = [];
  api.previewError = undefined;
  api.send.mockReset().mockResolvedValue({ url: "https://example.test/s/x" });
  api.alert.mockReset();
  api.share.mockReset().mockResolvedValue({});
  api.push.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function List({ actions }: { actions: { id: string; text: string; onPress: () => void }[] }) {
  return (
    <>
      {actions.map((action) => (
        <button type="button" key={action.id} onClick={action.onPress}>
          {action.text}
        </button>
      ))}
    </>
  );
}
const Actions = () => <List actions={useDozoBotShareActions("bot-1", "Ada")} />;
const ExtensionActions = () => <List actions={useDozoBotActions("bot-1", "Ada")} />;

describe("bot share action", () => {
  it("is hidden when the status read fails or has not answered", async () => {
    api.status = { data: undefined, isError: true };
    await act(async () => root.render(<Actions />));
    expect(buttons()).toHaveLength(0);
    api.status = { data: undefined, isError: false };
    await act(async () => root.render(<Actions />));
    expect(buttons()).toHaveLength(0);
    expect(api.statusEnabled).toBe(true);
  });

  it("reads nothing in a group chat's header, which has no bot", async () => {
    const NoBot = () => <List actions={useDozoBotShareActions("", "")} />;
    await act(async () => root.render(<NoBot />));
    expect(api.statusEnabled).toBe(false);
  });

  it("opens the share screen for an owner, through the bot actions", async () => {
    await act(async () => root.render(<ExtensionActions />));
    expect(buttons().map((b) => b.textContent)).toEqual(["Share link"]);
    await act(async () => buttons()[0]?.click());
    expect(api.push).toHaveBeenCalledWith({
      pathname: "/dozo-bot-share",
      params: { botId: "bot-1", name: "Ada" },
    });
  });
});

describe("bot share screen", () => {
  const render = () => act(async () => root.render(<DozoBotShare />));

  it("shows exactly the text that becomes public and leaves out empty fields", async () => {
    await render();
    expect(api.header).toEqual({ title: "Share link" });
    const text = container.textContent ?? "";
    for (const part of [
      "Ada",
      "Instructions",
      "Be kind.\nBe brief.",
      "How other bots see it",
      "Helpful",
      "Routines",
      "Morning",
      "Every day at 8:00 AM, Every Monday at 9:00 AM",
      "Hi",
      "Anyone with the link can see this and make their own copy.",
      "Create link",
    ])
      expect(text).toContain(part);
    expect(container.querySelector("[role=switch]")).toBeNull();
    expect(button("Revoke link")).toBeUndefined();
    api.preview = {
      definition: { ...definition, description: "", routines: [] },
      fingerprint: "f",
      hasPicture: false,
    };
    await render();
    expect(container.textContent).not.toContain("How other bots see it");
    expect(container.textContent).not.toContain("Routines");
  });

  it("keeps the screen's bottom above the system navigation bar", async () => {
    await render();
    expect(container.querySelector("[data-edges=bottom]")).not.toBeNull();
    api.preview = undefined;
    api.previewError = Object.assign(new Error("Hidden"), { code: "BOT_SHARE_HIDDEN_TEXT" });
    await render();
    expect(container.querySelector("[data-edges=bottom]")).not.toBeNull();
  });

  it("shows each part apart, in its own text direction, the routine prompt included", async () => {
    await render();
    const parts = [...container.querySelectorAll("p[dir=auto]")].map((node) => node.textContent);
    expect(parts).toEqual([
      "Ada",
      "Be kind.\nBe brief.",
      "Helpful",
      "Morning",
      "Every day at 8:00 AM, Every Monday at 9:00 AM",
      "Hi",
    ]);
  });

  it("shows every field whole at its limit", async () => {
    const long = {
      ...definition,
      instructions: `${"i".repeat(19_996)}END1`,
      description: `${"d".repeat(3_996)}END2`,
      routines: Array.from({ length: 10 }, (_, index) => ({
        name: `R${index}`,
        prompt: `${"p".repeat(3_997)}E${index}`.padEnd(4000, "x"),
        crons: ["0 8 * * *"],
      })),
    };
    api.preview = { definition: long, fingerprint: "f".repeat(64), hasPicture: false };
    await render();
    const parts = [...container.querySelectorAll("p[dir=auto]")].map((node) => node.textContent);
    expect(parts).toContain(long.instructions);
    expect(parts).toContain(long.description);
    for (const routine of long.routines) expect(parts).toContain(routine.prompt);
  });

  it("shows that the preview is loading", async () => {
    api.preview = undefined;
    await render();
    expect(container.querySelector("progress")?.getAttribute("aria-label")).toBe("Loading…");
    expect(buttons()).toHaveLength(0);
  });

  it("says why the preview could not be read, with a way to try again", async () => {
    api.preview = undefined;
    api.previewError = new Error("Bot not found");
    await render();
    await act(async () => button("Bot not found")?.click());
    expect(api.refetch).toHaveBeenCalled();
  });

  it("says which field holds hidden text when the preview is refused", async () => {
    api.preview = undefined;
    api.previewError = Object.assign(new Error("Remove hidden characters from the bot's name"), {
      code: "BOT_SHARE_HIDDEN_TEXT",
    });
    await render();
    expect(container.textContent).toBe("Remove hidden characters from the bot's name");
  });

  it("offers the picture only when the bot has one, and previews with the choice", async () => {
    api.preview = { definition, fingerprint: "f".repeat(64), hasPicture: true };
    await render();
    await act(async () => container.querySelector<HTMLElement>("[role=switch]")?.click());
    expect(api.previewInputs.at(-1)).toEqual({ botId: "bot-1", includePicture: true });
    await act(async () => button("Create link")?.click());
    expect(api.send).toHaveBeenCalledWith("dozoBotShares/publish", {
      botId: "bot-1",
      includePicture: true,
      fingerprint: "f".repeat(64),
    });
  });

  it("creates the link with the previewed fingerprint and opens the share sheet", async () => {
    await render();
    await act(async () => button("Create link")?.click());
    expect(api.send).toHaveBeenCalledWith("dozoBotShares/publish", {
      botId: "bot-1",
      includePicture: false,
      fingerprint: "f".repeat(64),
    });
    expect(api.share).toHaveBeenCalledWith({
      url: "https://example.test/s/x",
      message: "https://example.test/s/x",
    });
  });

  it("alerts when publishing or opening the share sheet fails", async () => {
    await render();
    api.send.mockRejectedValue(new Error("Changed"));
    await act(async () => button("Create link")?.click());
    expect(api.alert).toHaveBeenCalledWith("Changed");
    api.send.mockResolvedValue({ url: "https://example.test/s/x" });
    api.share.mockRejectedValue(new Error(""));
    await act(async () => button("Create link")?.click());
    expect(api.alert).toHaveBeenLastCalledWith("Could not share");
  });

  it("with a live link shows its expiry, makes a new link, and revokes after asking", async () => {
    api.status = {
      data: { link: { id: "l1", expiresAt: "2027-02-01T00:00:00.000Z" } },
      isError: false,
    };
    await render();
    expect(container.textContent).toContain("Link expires 2027-02-01");
    expect(button("Create link")).toBeUndefined();
    expect(button("Create new link")).toBeDefined();
    await act(async () => button("Revoke link")?.click());
    expect(api.send).not.toHaveBeenCalled();
    const [title, , actions] = api.alert.mock.calls[0] as [
      string,
      unknown,
      { text: string; style: string; onPress?: () => void }[],
    ];
    expect(title).toBe("Revoke link?");
    expect(actions.map((a) => [a.text, a.style])).toEqual([
      ["Cancel", "cancel"],
      ["Remove", "destructive"],
    ]);
    await act(async () => actions[1]?.onPress?.());
    expect(api.send).toHaveBeenCalledWith("dozoBotShares/revoke", { botId: "bot-1" });
    api.send.mockRejectedValue(new Error("Offline"));
    await act(async () => actions[1]?.onPress?.());
    expect(api.alert).toHaveBeenLastCalledWith("Offline");
  });
});
