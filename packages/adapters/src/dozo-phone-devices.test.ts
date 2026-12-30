import { PAIRED_DEVICE_KIND } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { withHostComputerScreen } from "./computers/host/host-computer-device.js";
import {
  deviceOffers,
  parseDeviceCapabilities,
  readDeviceCapabilities,
} from "./dozo-device-capabilities.js";
import { offerPhoneTools, phoneRoute } from "./dozo-phone.js";
import { PHONE_TOOL_NAMES } from "./dozo-phone.tool-definition.js";
import type { UserDeviceHub } from "./dozo-user-device-gateway.js";
import {
  UserDeviceOfflineError,
  UserDevices,
  userDeviceForwardSecret,
} from "./dozo-user-device-gateway.js";
import type { RunContext } from "./runs/assembly/run-context.js";

type Device = {
  id: string;
  userId: string;
  kind: string;
  name: string;
  platform: string;
  createdAt: Date;
  revokedAt: Date | null;
};
type Where = {
  id?: string;
  userId?: string;
  kind?: string;
  revokedAt?: null;
  platform?: { in?: string[]; notIn?: string[] };
};

/** Paired devices, their connections and what each declared, filtered as Postgres would. */
function fakePrisma() {
  const devices: Device[] = [];
  const connections = new Map<string, { connectedAt: Date; heartbeatAt: Date }>();
  const capabilities = new Map<string, string[]>();
  /** When each kind was last turned on, by device and kind. */
  const since = new Map<string, Date>();
  const matches = (device: Device, where: Where = {}) =>
    (where.id === undefined || device.id === where.id) &&
    (where.userId === undefined || device.userId === where.userId) &&
    (where.kind === undefined || device.kind === where.kind) &&
    (where.revokedAt !== null || device.revokedAt === null) &&
    (!where.platform?.in || where.platform.in.includes(device.platform)) &&
    !where.platform?.notIn?.includes(device.platform);
  const live = (
    where: { heartbeatAt: { gt: Date }; device: Where; deviceId?: string },
    orderBy?: { device?: { createdAt?: string } }[],
  ) =>
    [...connections]
      .filter(([id]) => where.deviceId === undefined || id === where.deviceId)
      .filter(([, row]) => row.heartbeatAt > where.heartbeatAt.gt)
      .map(([deviceId, row]) => ({
        deviceId,
        ...row,
        device: devices.find((d) => d.id === deviceId)!,
      }))
      .filter((row) => matches(row.device, where.device))
      .sort((a, b) =>
        orderBy?.[0]?.device?.createdAt === "asc"
          ? a.device.createdAt.getTime() - b.device.createdAt.getTime() ||
            a.deviceId.localeCompare(b.deviceId)
          : b.connectedAt.getTime() - a.connectedAt.getTime(),
      );
  const prisma = {
    userDevice: {
      findMany: async ({ where, orderBy }: { where: Where; orderBy: { createdAt: string } }) =>
        devices
          .filter((device) => matches(device, where))
          .sort((a, b) =>
            orderBy.createdAt === "asc"
              ? a.createdAt.getTime() - b.createdAt.getTime()
              : b.createdAt.getTime() - a.createdAt.getTime(),
          )
          .map((device) => ({
            ...device,
            connections: connections.has(device.id) ? [{ deviceId: device.id }] : [],
          })),
    },
    userDeviceConnection: {
      findFirst: async ({
        where,
        orderBy,
      }: {
        where: Parameters<typeof live>[0];
        orderBy: Parameters<typeof live>[1];
      }) => live(where, orderBy)[0] ?? null,
      findMany: async ({ where }: { where: Parameters<typeof live>[0] }) => live(where),
    },
    $queryRaw: async (strings: TemplateStringsArray, deviceId: string, capability?: string) => {
      if (strings.join("?").includes("dozo_device_capability_since")) {
        const on = since.get(`${deviceId}:${capability}`);
        return on ? [{ since: on }] : [];
      }
      const declared = capabilities.get(deviceId);
      return declared ? [{ capabilities: declared }] : [];
    },
  };
  let clock = Date.parse("2026-11-01T00:00:00Z");
  const pair = (
    id: string,
    platform: string,
    userId = "user-1",
    kind: string = PAIRED_DEVICE_KIND.computer,
  ) => {
    clock += 60_000;
    devices.push({
      id,
      userId,
      kind,
      name: id,
      platform,
      createdAt: new Date(clock),
      revokedAt: null,
    });
  };
  const connect = (id: string, declared?: string[]) => {
    clock += 1_000;
    connections.set(id, { connectedAt: new Date(clock), heartbeatAt: new Date() });
    if (declared) capabilities.set(id, declared);
  };
  const gateway = new UserDevices({
    prisma: prisma as unknown as PrismaClient,
    forwardSecret: userDeviceForwardSecret("k"),
    hub: {
      holds: () => true,
      async *frames({ deviceId }: { deviceId: string }) {
        yield { value: deviceId };
        yield { done: true };
      },
    } as unknown as UserDeviceHub,
  });
  return { since, prisma: prisma as unknown as PrismaClient, devices, pair, connect, gateway };
}

describe("a phone among the user's devices", () => {
  it("is never the computer, even when it connected after the desktop", async () => {
    const { pair, connect, gateway } = fakePrisma();
    pair("mac", "darwin");
    pair("phone", "ios");
    connect("mac", ["shell", "screen"]);
    connect("phone", ["calendar"]);
    expect(await gateway.connected("user-1")).toEqual({
      deviceId: "mac",
      name: "mac",
      platform: "darwin",
      capabilities: ["shell", "screen"],
    });
  });

  it("leaves no computer when only a phone is connected", async () => {
    const { pair, connect, gateway } = fakePrisma();
    pair("phone", "android");
    connect("phone", ["calendar"]);
    expect(await gateway.connected("user-1")).toBeNull();
  });

  it("keeps no computer's approval: pairedSince counts computers only", async () => {
    const { pair, devices, gateway } = fakePrisma();
    pair("phone", "ios");
    expect(await gateway.pairedSince("user-1")).toBeNull();
    pair("mac", "darwin");
    expect(await gateway.pairedSince("user-1")).toEqual(devices[1]!.createdAt);
  });

  it("answers for the computer asked about, never for another one", async () => {
    const { pair, connect, devices, gateway } = fakePrisma();
    pair("mac", "darwin");
    pair("pc", "win32");
    pair("phone", "ios");
    connect("mac", ["shell"]);
    connect("phone", ["calendar"]);
    expect(await gateway.connected("user-1", "mac")).toMatchObject({ deviceId: "mac" });
    expect(await gateway.connected("user-1", "pc")).toBeNull();
    expect(await gateway.connected("user-1", "phone")).toBeNull();
    // An approval older than the chosen computer's own pairing does not count for it.
    expect(await gateway.pairedSince("user-1", "pc")).toEqual(devices[1]!.createdAt);
    expect(await gateway.pairedSince("user-1", "phone")).toBeNull();
    expect(await gateway.pairedSince("user-2", "mac")).toBeNull();
  });

  it("is not listed among the computers", async () => {
    const { pair, connect, gateway } = fakePrisma();
    pair("mac", "darwin");
    pair("phone", "ios");
    connect("phone", ["calendar"]);
    expect(await gateway.list("user-1")).toEqual([
      { deviceId: "mac", name: "mac", platform: "darwin", connected: false, bound: false },
    ]);
  });

  it("never uses a mobile pairing for a socket or an existing approval", async () => {
    const { pair, connect, gateway } = fakePrisma();
    pair("mobile", "android", "user-1", PAIRED_DEVICE_KIND.mobile);
    pair("mislabeled", "darwin", "user-1", PAIRED_DEVICE_KIND.mobile);
    connect("mobile", ["calendar"]);
    connect("mislabeled", ["shell"]);
    expect(await gateway.connected("user-1")).toBeNull();
    expect(await gateway.connectedPhone("user-1", "calendar")).toBeNull();
    expect(await gateway.pairedSince("user-1", "mislabeled")).toBeNull();
    expect(await gateway.list("user-1")).toEqual([]);
  });

  it("binds and routes to the earliest paired computer and isolates phone requests", async () => {
    const { pair, connect, gateway } = fakePrisma();
    pair("phone", "ios");
    pair("mac", "darwin");
    pair("pc", "win32");
    connect("mac", ["shell"]);
    connect("pc", ["screen"]);
    connect("phone", ["location"]);
    expect(await gateway.connected("user-1")).toMatchObject({ deviceId: "mac" });
    expect(await gateway.list("user-1")).toMatchObject([
      { deviceId: "pc", connected: true, bound: false },
      { deviceId: "mac", connected: true, bound: true },
    ]);
    const request = async (phone: boolean, id?: string) => {
      const results = [];
      const stream = gateway.request<string>(
        "user-1",
        phone
          ? { botId: "bot", method: "phoneLocation", precision: "approximate" }
          : { botId: "bot", method: "isRunning" },
        new AbortController().signal,
        id,
      );
      for await (const id of stream) results.push(id);
      return results;
    };
    await expect(request(false)).resolves.toEqual(["mac"]);
    await expect(request(false, "pc")).resolves.toEqual(["pc"]);
    await expect(request(true, "phone")).resolves.toEqual(["phone"]);
    await expect(request(false, "phone")).rejects.toBeInstanceOf(UserDeviceOfflineError);
    await expect(request(true, "mac")).rejects.toBeInstanceOf(UserDeviceOfflineError);
    await expect(request(true)).rejects.toBeInstanceOf(UserDeviceOfflineError);
  });

  it("is the phone a run reads, only while connected and declaring what it is asked for", async () => {
    const { pair, connect, devices, gateway, since } = fakePrisma();
    pair("mac", "darwin");
    connect("mac", ["shell", "calendar"]);
    // A computer that declares a calendar is still no phone.
    expect(await gateway.connectedPhone("user-1", "calendar")).toBeNull();
    pair("phone", "ios");
    expect(await gateway.connectedPhone("user-1", "calendar")).toBeNull();
    connect("phone", []);
    expect(await gateway.connectedPhone("user-1", "calendar")).toBeNull();
    connect("phone", ["calendar"]);
    const pairedAt = devices[1]!.createdAt;
    // Turned on before this server recorded when: since the pairing.
    expect(await gateway.connectedPhone("user-1", "calendar")).toEqual({
      deviceId: "phone",
      pairedAt,
      onSince: pairedAt,
    });
    // Turned on again after the pairing: since then, for that kind only.
    const later = new Date(pairedAt.getTime() + 60_000);
    since.set("phone:calendar", later);
    connect("phone", ["calendar", "contacts"]);
    expect(await gateway.connectedPhone("user-1", "calendar")).toMatchObject({ onSince: later });
    expect(await gateway.connectedPhone("user-1", "contacts")).toMatchObject({
      onSince: pairedAt,
    });
    // A record older than the pairing (another pairing's) never moves it back.
    since.set("phone:contacts", new Date(pairedAt.getTime() - 60_000));
    expect(await gateway.connectedPhone("user-1", "contacts")).toMatchObject({
      onSince: pairedAt,
    });
    expect(await gateway.connectedPhone("user-2", "calendar")).toBeNull();
    devices[1]!.revokedAt = new Date();
    expect(await gateway.connectedPhone("user-1", "calendar")).toBeNull();
  });
});

describe("reminders on an Android phone", () => {
  const declared = ["calendar", "calendar-write", "reminders", "reminders-write"];
  const run = (gateway: unknown) =>
    ({
      source: { userComputerOwner: "user-1" },
      deps: { userDevices: gateway, prisma: { spaceMember: { findFirst: async () => null } } },
      thread: { id: "t", spaceId: "space-1", groupId: null },
    }) as unknown as RunContext;

  it("is never the phone for them, even when it declared them; an iPhone is", async () => {
    const { pair, connect, gateway, prisma } = fakePrisma();
    pair("droid", "android");
    connect("droid", declared);
    expect(await gateway.connectedPhone("user-1", "calendar")).toMatchObject({ deviceId: "droid" });
    expect(await gateway.connectedPhone("user-1", "calendar-write")).toMatchObject({
      deviceId: "droid",
    });
    expect(await gateway.connectedPhone("user-1", "reminders")).toBeNull();
    expect(await gateway.connectedPhone("user-1", "reminders-write")).toBeNull();
    expect(await readDeviceCapabilities(prisma, "droid", "android")).toEqual([
      "calendar",
      "calendar-write",
    ]);
    expect(await phoneRoute(run(gateway), "reminders-write")).toBeUndefined();
    const offered = async () => {
      const disabled = new Set(PHONE_TOOL_NAMES);
      await offerPhoneTools(
        {
          prisma: { spaceMember: { findFirst: async () => null }, $queryRaw: async () => [] },
          userDevices: gateway,
        } as never,
        { botId: "b", threadId: "t" },
        { spaceId: "space-1" },
        "user-1",
        disabled,
        null,
      );
      return PHONE_TOOL_NAMES.filter((name) => !disabled.has(name));
    };
    expect(await offered()).not.toContain("phone_reminders_read");
    expect(await offered()).not.toContain("phone_reminder_create");
    expect(await offered()).toContain("phone_calendar_create");
    pair("iphone", "ios");
    connect("iphone", declared);
    expect(await offered()).toContain("phone_reminders_read");
    expect(await offered()).toContain("phone_reminder_create");
    expect(await phoneRoute(run(gateway), "reminders")).toMatchObject({ deviceId: "iphone" });
  });
});

describe("on the desktop app's own server", () => {
  it("still reaches the user's phone through the gateway that adds this computer", async () => {
    const { pair, connect, gateway } = fakePrisma();
    pair("phone", "ios");
    connect("phone", ["calendar"]);
    const wrapped = withHostComputerScreen(gateway, {
      prisma: {} as PrismaClient,
      sandboxKind: "docker",
      url: "http://127.0.0.1:9",
      token: "t",
    });
    expect(wrapped).not.toBe(gateway);
    const ctx = {
      source: { userComputerOwner: "user-1" },
      deps: { userDevices: wrapped, prisma: { spaceMember: { findFirst: async () => null } } },
      thread: { id: "t", spaceId: "space-1", groupId: null },
    } as unknown as RunContext;
    expect(await phoneRoute(ctx, "calendar")).toMatchObject({ deviceId: "phone", owner: "user-1" });
  });
});

describe("what a phone declares", () => {
  it("is nothing without a row, and never a computer's capability", async () => {
    const { prisma, pair, connect } = fakePrisma();
    pair("phone", "ios");
    expect(await readDeviceCapabilities(prisma, "phone", "ios")).toEqual([]);
    connect("phone", ["shell", "screen", "browser", "calendar"]);
    expect(await readDeviceCapabilities(prisma, "phone", "ios")).toEqual(["calendar"]);
    // A computer keeps upstream's default and never offers a calendar.
    expect(await readDeviceCapabilities(prisma, "mac", "darwin")).toEqual(["shell"]);
    expect(await readDeviceCapabilities(prisma, "phone", "darwin")).toEqual([
      "shell",
      "screen",
      "browser",
    ]);
    connect("phone", ["location", "contacts", "calendar"]);
    expect(await readDeviceCapabilities(prisma, "phone", "ios")).toEqual([
      "calendar",
      "contacts",
      "location",
    ]);
    expect(parseDeviceCapabilities("calendar, Contacts,location,nfc")).toEqual([
      "calendar",
      "contacts",
      "location",
    ]);
    expect(parseDeviceCapabilities("")).toEqual([]);
  });

  it("may declare reading reminders and writing events and reminders, each on its own", async () => {
    const { prisma, pair, connect } = fakePrisma();
    pair("phone", "ios");
    connect("phone", ["reminders-write", "calendar-write", "reminders", "shell"]);
    expect(await readDeviceCapabilities(prisma, "phone", "ios")).toEqual([
      "reminders",
      "calendar-write",
      "reminders-write",
    ]);
    expect(await readDeviceCapabilities(prisma, "phone", "darwin")).toEqual(["shell"]);
    expect(parseDeviceCapabilities("Calendar-Write, reminders ,reminders-delete")).toEqual([
      "reminders",
      "calendar-write",
    ]);
  });

  it("offers none of the computer's tools, whatever it declares", () => {
    const phone = { deviceId: "p", name: "Phone", platform: "android" };
    expect(deviceOffers({ ...phone, capabilities: ["shell", "screen", "browser"] })).toEqual({
      shell: false,
      screen: false,
      browser: false,
    });
    expect(deviceOffers(phone)).toEqual({ shell: false, screen: false, browser: false });
  });
});
