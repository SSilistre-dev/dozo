import { describe, expect, it } from "vitest";
import { ISOLATION_EXEMPTIONS } from "./dozo-isolation-exemptions.js";
import { FEATURE_EXEMPTIONS } from "./dozo-isolation-feature-exemptions.js";
import {
  AUTH_ENDPOINT_DATA,
  AUTH_ENDPOINT_EXEMPTIONS,
  HTTP_ROUTE_EXEMPTIONS,
  ROUTE_DATA,
} from "./dozo-isolation-http-exemptions.js";
import {
  DESIGNED_SHARING,
  DESIGNED_SHARING_SOMETIMES,
  NEVER_SHARED_KINDS,
  OPEN_TO_BOT_USERS,
} from "./dozo-isolation-sharing.js";
import { UNREACHED_EXEMPTIONS } from "./dozo-isolation-unreached-exemptions.js";

// The isolation matrix and the HTTP sweep read these ledgers against a database
// (dozo-isolation-*.postgres.test.ts); a row that cannot mean anything is caught here, offline.

const repeated = (keys: string[]) => keys.filter((key, at) => keys.indexOf(key) !== at);

describe("isolation exemptions", () => {
  it("list each case once, with a reason", () => {
    const keys = ISOLATION_EXEMPTIONS.map(
      (row) => `${row.path} ${row.kind} ${row.variant ?? ""} ${(row.fields ?? []).join(",")}`,
    );
    expect(repeated(keys)).toEqual([]);
    expect(ISOLATION_EXEMPTIONS.filter((row) => !row.reason.trim())).toEqual([]);
    expect(
      ISOLATION_EXEMPTIONS.filter((row) => row.kind === "no-target" && !row.fields?.length),
    ).toEqual([]);
  });

  it("hold the feature and unreached lists, and each unreached row names the code that keeps foreigners out", () => {
    for (const row of [...FEATURE_EXEMPTIONS, ...UNREACHED_EXEMPTIONS])
      expect(ISOLATION_EXEMPTIONS).toContain(row);
    expect(
      UNREACHED_EXEMPTIONS.filter(
        (row) => row.kind !== "unreached" || !/^\S+:\d+ ".+" — .+/s.test(row.verifiedByCode ?? ""),
      ),
    ).toEqual([]);
  });
});

describe("HTTP route ledgers", () => {
  it("list each route once per ledger, with a reason, and say whose credential an owner's call uses", () => {
    for (const ledger of [
      HTTP_ROUTE_EXEMPTIONS,
      AUTH_ENDPOINT_EXEMPTIONS,
      ROUTE_DATA,
      AUTH_ENDPOINT_DATA,
    ]) {
      expect(repeated(ledger.map((row) => row.route))).toEqual([]);
      expect(ledger.filter((row) => !row.reason.trim())).toEqual([]);
    }
    expect(
      [...ROUTE_DATA, ...AUTH_ENDPOINT_DATA].filter(
        (row) => (row.kind === "owner-data" || row.kind === "own-account") && !row.owner,
      ),
    ).toEqual([]);
  });
});

describe("designed sharing", () => {
  it("says why each procedure is open to someone who may not edit the bot", () => {
    expect(Object.entries(OPEN_TO_BOT_USERS).filter(([, reason]) => !reason.trim())).toEqual([]);
  });

  it("never allows a kind that is never shared, and says when a sometimes-shown pair shows", () => {
    const never = new Set(NEVER_SHARED_KINDS);
    const allowed = [
      ...Object.values(DESIGNED_SHARING).flat(),
      ...Object.values(DESIGNED_SHARING_SOMETIMES).flatMap((rows) =>
        rows.flatMap((row) => row.kinds),
      ),
    ];
    expect(allowed.filter((kind) => never.has(kind))).toEqual([]);
    expect(
      Object.values(DESIGNED_SHARING_SOMETIMES)
        .flat()
        .filter((row) => !row.kinds.length || !row.shownWhen.trim() || !row.hiddenWhen.trim()),
    ).toEqual([]);
  });
});
