import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createCertificate, nextVersion, plan, profiles, submit } from "./ios-release.mjs";

// The App Store Connect side of the unattended release against a stand-in for Apple's API, with
// upstream's real submission code (.github/scripts/app-store-review.mjs): if a sync changes what
// that file exports or asks for, this fails in `make olc`, not in a release. No network.

const APP = "dev.ssilistre.dozo";
const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Apple's side: the app's versions as [version, state] pairs, and every request it was sent.
 * `oldName: false` leaves out the older name of the state. `lag` is how many readings of the
 * versions after a submission still show the state from before it. `refuse` turns the submission
 * down, `lost` takes it and loses the answer, and `deaf` stops answering for the versions once it
 * was accepted.
 */
function appStore(
  versions,
  { oldName = true, lag = 0, refuse = false, lost = false, deaf = false } = {},
) {
  // Apple sends the state under both names; upstream's code reads the older one.
  const states = (state) => ({ appVersionState: state, ...(oldName ? { appStoreState: state } : {}) });
  const store = {
    versions: versions.map(([versionString, state], index) => ({
      id: `V${index}`,
      attributes: { versionString, ...states(state), platform: "IOS" },
    })),
    localizations: [
      { id: "L-en", attributes: {} },
      { id: "L-tr", attributes: {} },
    ],
    calls: [],
  };
  const version = (id) => store.versions.find((entry) => entry.id === id);
  store.request = async (method, url, data) => {
    store.calls.push(`${method} ${url}`);
    const [route, query = ""] = url.split("?");
    const at = `${method} ${route}`;
    // A neighbour by prefix comes back too, as Apple's filter does.
    if (at === "GET /v1/apps")
      return {
        data: [
          { id: "A-other", attributes: { bundleId: `${APP}.other` } },
          { id: "A1", attributes: { bundleId: APP } },
        ],
      };
    if (at === "GET /v1/apps/A1/appStoreVersions") {
      if (store.sent && deaf) throw new Error("GET /v1/apps/A1/appStoreVersions failed with 503");
      if (store.sent && store.sent.readings-- <= 0)
        Object.assign(store.sent.attributes, states("WAITING_FOR_REVIEW"));
      const wanted = new URLSearchParams(query).get("filter[versionString]");
      return {
        data: store.versions.filter((entry) => !wanted || entry.attributes.versionString === wanted),
      };
    }
    if (at === "GET /v1/builds")
      return { data: [{ id: "B1", attributes: { processingState: "VALID" } }] };
    if (at === "POST /v1/appStoreVersions") {
      const made = {
        id: `V${store.versions.length}`,
        attributes: { ...data.attributes, ...states("PREPARE_FOR_SUBMISSION") },
        build: data.relationships.build.data.id,
      };
      store.versions.push(made);
      return { data: made };
    }
    if (method === "PATCH" && route.startsWith("/v1/appStoreVersions/")) {
      Object.assign(version(data.id).attributes, data.attributes);
      version(data.id).build = data.relationships.build.data.id;
      return { data: version(data.id) };
    }
    if (method === "GET" && route.endsWith("/appStoreVersionLocalizations"))
      return { data: store.localizations };
    if (method === "PATCH" && route.startsWith("/v1/appStoreVersionLocalizations/")) {
      Object.assign(
        store.localizations.find((entry) => entry.id === data.id).attributes,
        data.attributes,
      );
      return {};
    }
    if (at === "GET /v1/apps/A1/reviewSubmissions") return { data: [] };
    if (at === "POST /v1/reviewSubmissions") return { data: { id: "S1" } };
    if (at === "POST /v1/reviewSubmissionItems") {
      store.submitted = data.relationships.appStoreVersion.data.id;
      return {};
    }
    if (at === "PATCH /v1/reviewSubmissions/S1" && data.attributes.submitted) {
      if (refuse) throw new Error("PATCH /v1/reviewSubmissions/S1 failed with 409: not ready");
      store.sent = { attributes: version(store.submitted).attributes, readings: lag };
      if (lost) throw new Error("fetch failed");
      return {};
    }
    throw new Error(`the stand-in has no answer for ${at}`);
  };
  return store;
}

describe("the version a release takes", () => {
  it("raises the last number of the live version", async () => {
    assert.equal(nextVersion("1.0.25"), "1.0.26");
    assert.equal(nextVersion("1.9.9"), "1.9.10");
    assert.throws(() => nextVersion("1.0"), /not three numbers/);
    const store = appStore([
      ["1.0.24", "REPLACED_WITH_NEW_VERSION"],
      ["1.0.25", "READY_FOR_DISTRIBUTION"],
    ]);
    assert.deepEqual(await plan(store.request), {
      action: "release",
      version: "1.0.26",
      detail: "1.0.25 is live",
    });
  });

  it("reads the older state field too", async () => {
    const store = appStore([]);
    store.versions.push({ id: "V0", attributes: { versionString: "2.3.4", appStoreState: "READY_FOR_SALE" } });
    assert.equal((await plan(store.request)).version, "2.3.5");
  });

  it("takes a version that is already open instead of making another", async () => {
    const store = appStore([
      ["1.0.25", "READY_FOR_DISTRIBUTION"],
      ["1.1.0", "PREPARE_FOR_SUBMISSION"],
    ]);
    const got = await plan(store.request);
    assert.equal(got.action, "release");
    assert.equal(got.version, "1.1.0");
  });

  it("stops before any build for a version a review draft holds, saying what to clear", async () => {
    const store = appStore([
      ["1.0.25", "READY_FOR_DISTRIBUTION"],
      ["1.0.26", "READY_FOR_REVIEW"],
    ]);
    const got = await plan(store.request);
    assert.equal(got.action, "blocked");
    assert.match(got.detail, /^1\.0\.26 is READY_FOR_REVIEW \(a review draft .* submit that draft or remove the version from it\)$/);
    // Upstream would refuse it after the build: that it still does is why the plan stops here.
    store.request = ((inner) => async (method, url, data) =>
      method === "GET" && url.endsWith("/build") ? { data: { id: "B-other" } } : inner(method, url, data))(store.request);
    await assert.rejects(
      submit(store.request, { version: "1.0.26", buildNumber: "7", notes: "x", sleep: async () => {}, timeoutMs: 1000 }),
      /different build attached/,
    );
  });

  it("does not stack a version on one that is on its way", async () => {
    for (const state of ["WAITING_FOR_REVIEW", "IN_REVIEW", "PENDING_APPLE_RELEASE"]) {
      const store = appStore([
        ["1.0.25", "READY_FOR_DISTRIBUTION"],
        ["1.0.26", state],
      ]);
      assert.deepEqual(await plan(store.request), { action: "wait", detail: `1.0.26 is ${state}` });
    }
  });

  it("stops for a person on a rejection, a withdrawal and any state it does not know", async () => {
    for (const state of ["REJECTED", "METADATA_REJECTED", "INVALID_BINARY", "DEVELOPER_REJECTED", "A_STATE_APPLE_ADDS_LATER"]) {
      const store = appStore([
        ["1.0.25", "READY_FOR_DISTRIBUTION"],
        ["1.0.26", state],
      ]);
      assert.deepEqual(await plan(store.request), { action: "blocked", detail: `1.0.26 is ${state}` });
    }
    // A rejection is louder than a version that waits beside it.
    const both = appStore([
      ["1.0.26", "WAITING_FOR_REVIEW"],
      ["1.0.27", "REJECTED"],
    ]);
    assert.equal((await plan(both.request)).action, "blocked");
  });

  it("stops when nothing is live or the app is not this key's", async () => {
    const none = appStore([["1.0.0", "REMOVED_FROM_SALE"]]);
    assert.equal((await plan(none.request)).action, "blocked");
    await assert.rejects(plan(appStore([]).request, "dev.example.absent"), /sees no App Store Connect app/);
  });
});

describe("the submission", () => {
  it("puts the build on a new version, writes the one What's New text in every language and submits it", async () => {
    const store = appStore([["1.0.25", "READY_FOR_DISTRIBUTION"]]);
    const notes = fs.readFileSync(path.join(here, "store/whats-new.txt"), "utf8").trim();
    const detail = await submit(store.request, {
      version: "1.0.26",
      buildNumber: "2612070617",
      notes,
      sleep: async () => {},
      timeoutMs: 1000,
    });
    assert.deepEqual(detail, { confirmed: true, detail: "1.0.26 is WAITING_FOR_REVIEW" });
    const made = store.versions.find((entry) => entry.attributes.versionString === "1.0.26");
    assert.equal(made.build, "B1");
    assert.equal(made.attributes.releaseType, "AFTER_APPROVAL");
    assert.deepEqual(
      store.localizations.map((entry) => entry.attributes.whatsNew),
      [notes, notes],
    );
    // One sentence, no vendor's name, short enough for every store field.
    assert.match(notes, /^[A-Z][a-z ]{10,80}\.$/);
  });

  it("submits a version that was already open, with this build", async () => {
    const store = appStore([
      ["1.0.25", "READY_FOR_DISTRIBUTION"],
      ["1.0.26", "PREPARE_FOR_SUBMISSION"],
    ]);
    const options = { version: "1.0.26", buildNumber: "7", notes: "x", sleep: async () => {}, timeoutMs: 1000 };
    assert.equal((await submit(store.request, options)).detail, "1.0.26 is WAITING_FOR_REVIEW");
    assert.equal(store.versions.length, 2);
    assert.equal(store.versions[1].build, "B1");
  });

  const options = { version: "1.0.26", buildNumber: "7", notes: "x", timeoutMs: 1000 };
  const live = ["1.0.25", "READY_FOR_DISTRIBUTION"];

  it("submits an open version when Apple leaves out the state's older name, which upstream reads", async () => {
    const store = appStore([live, ["1.0.26", "PREPARE_FOR_SUBMISSION"]], { oldName: false });
    const got = await submit(store.request, { ...options, sleep: async () => {} });
    assert.deepEqual(got, { confirmed: true, detail: "1.0.26 is WAITING_FOR_REVIEW" });
    assert.equal(store.versions[1].build, "B1");
  });

  it("looks again while Apple still shows the state from before the submission", async () => {
    const store = appStore([live], { lag: 3 });
    const waits = [];
    const got = await submit(store.request, { ...options, sleep: async (ms) => waits.push(ms) });
    assert.deepEqual(got, { confirmed: true, detail: "1.0.26 is WAITING_FOR_REVIEW" });
    assert.deepEqual(waits, [10_000, 10_000, 10_000]);
  });

  it("calls an accepted submission released when the look after it never shows it, or fails", async () => {
    const slow = appStore([live], { lag: Infinity });
    const waits = [];
    const got = await submit(slow.request, { ...options, looks: 4, sleep: async (ms) => waits.push(ms) });
    assert.deepEqual(got, { confirmed: false, detail: "1.0.26 is PREPARE_FOR_SUBMISSION" });
    // Bounded: four looks, three waits between them.
    assert.equal(waits.length, 3);
    const deaf = appStore([live], { deaf: true });
    assert.deepEqual(await submit(deaf.request, { ...options, looks: 2, sleep: async () => {} }), {
      confirmed: false,
      detail: "GET /v1/apps/A1/appStoreVersions failed with 503",
    });
  });

  it("calls it released when Apple took the submission and the answer was lost", async () => {
    const store = appStore([live], { lost: true, lag: 2 });
    const got = await submit(store.request, { ...options, sleep: async () => {} });
    assert.deepEqual(got, { confirmed: true, detail: "1.0.26 is WAITING_FOR_REVIEW" });
  });

  it("fails when Apple turned the submission down, after looking as long", async () => {
    const store = appStore([live], { refuse: true });
    const waits = [];
    await assert.rejects(
      submit(store.request, { ...options, looks: 3, sleep: async (ms) => waits.push(ms) }),
      /1\.0\.26 was not submitted \(1\.0\.26 is PREPARE_FOR_SUBMISSION\): PATCH .* failed with 409/,
    );
    assert.equal(waits.length, 2);
  });

  it("fails when nothing was submitted", async () => {
    // A version in a state upstream's code leaves alone: nothing is submitted.
    const store = appStore([
      ["1.0.25", "READY_FOR_DISTRIBUTION"],
      ["1.0.26", "REPLACED_WITH_NEW_VERSION"],
    ]);
    await assert.rejects(
      submit(store.request, { version: "1.0.26", buildNumber: "1", notes: "x", sleep: async () => {}, timeoutMs: 1000 }),
      /1\.0\.26 was not submitted \(1\.0\.26 is REPLACED_WITH_NEW_VERSION\)$/,
    );
    assert.ok(!store.calls.some((call) => call.startsWith("POST /v1/reviewSubmission")));
  });
});

/** The developer portal: certificates by serial, app ids, and the profiles named for a bundle id. */
function portal({ certificates, existing = [] }) {
  const calls = [];
  const state = { calls, existing: [...existing] };
  state.request = async (method, url, data) => {
    calls.push(`${method} ${url.split("?")[0]}`);
    const route = url.split("?")[0];
    if (method === "GET" && route === "/v1/certificates") return { data: certificates };
    if (method === "POST" && route === "/v1/certificates") {
      state.made = data;
      return { data: { id: "C-new", attributes: { serialNumber: "05EED", certificateContent: "ZGVy" } } };
    }
    if (route === "/v1/bundleIds")
      return {
        data: [`${APP}.widgets`, APP, `${APP}.notifications`].map((identifier) => ({
          id: `ID-${identifier}`,
          attributes: { identifier },
        })),
      };
    if (method === "GET" && route === "/v1/profiles") {
      // Apple's name filter also returns names that only contain the one asked for.
      const name = new URLSearchParams(url.split("?")[1]).get("filter[name]");
      return { data: state.existing.filter((entry) => entry.attributes.name.includes(name)) };
    }
    if (method === "DELETE") {
      state.existing = state.existing.filter((entry) => `/v1/profiles/${entry.id}` !== route);
      return {};
    }
    if (method === "POST" && route === "/v1/profiles") {
      state.made = data;
      return { data: { id: "P-new", attributes: { uuid: "uuid-new", profileContent: "bmV3" } } };
    }
    throw new Error(`the stand-in has no answer for ${method} ${route}`);
  };
  return state;
}

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-07T06:00:00Z");
const certificate = (id, serialNumber, days, certificateType = "DISTRIBUTION") => ({
  id,
  attributes: { serialNumber, certificateType, expirationDate: new Date(NOW + days * DAY).toISOString() },
});

describe("the renewal of the distribution certificate", () => {
  it("asks for one of the current certificate's type, or IOS_DISTRIBUTION when the team lacks it", async () => {
    for (const [serial, type] of [["0aaa", "IOS_DISTRIBUTION"], ["7B01CAFE", "DISTRIBUTION"], ["", "IOS_DISTRIBUTION"], ["DEAD", "IOS_DISTRIBUTION"]]) {
      const state = portal({ certificates: [certificate("C-old", "0AAA", 20, "IOS_DISTRIBUTION"), certificate("C1", "7B01CAFE", 200)] });
      const made = await createCertificate(state.request, "-----BEGIN CERTIFICATE REQUEST-----", serial);
      assert.deepEqual(made, { id: "C-new", serial: "5EED", content: "ZGVy" });
      assert.deepEqual(state.made, {
        type: "certificates",
        attributes: { certificateType: type, csrContent: "-----BEGIN CERTIFICATE REQUEST-----" },
      });
    }
  });
});
const profile = (id, bundleId, certificateId, profileState = "ACTIVE", name = `Dozo release ${bundleId}`) => ({
  id,
  attributes: { name, profileState, uuid: `uuid-${id}`, profileContent: "b2xk" },
  relationships: {
    bundleId: { data: { id: `ID-${bundleId}` } },
    certificates: { data: [{ id: certificateId }] },
  },
});

describe("the profiles a signed build needs", () => {
  const certificates = [certificate("C-old", "0AAA", 200), certificate("C1", "7B01CAFE", 200)];

  it("reuses the profile Apple still calls active for this certificate", async () => {
    const state = portal({ certificates, existing: [profile("P1", APP, "C1")] });
    // The keychain prints the serial in another case and with a leading zero.
    const got = await profiles(state.request, [APP], "07b01cafe", { now: NOW });
    assert.deepEqual(got, [{ bundleId: APP, name: `Dozo release ${APP}`, uuid: "uuid-P1", content: "b2xk" }]);
    assert.ok(!state.calls.some((call) => /^(POST|DELETE)/.test(call)));
  });

  it("replaces only its own profile when that is invalid or made with another certificate", async () => {
    for (const stale of [profile("P1", APP, "C1", "INVALID"), profile("P1", APP, "C-old")]) {
      const person = profile("P-person", APP, "C-old", "ACTIVE", `Dozo release ${APP} by hand`);
      const state = portal({ certificates, existing: [stale, person] });
      const got = await profiles(state.request, [APP], "7B01CAFE", { now: NOW });
      assert.equal(got[0].uuid, "uuid-new");
      assert.deepEqual(state.existing.map((entry) => entry.id), ["P-person"]);
      assert.deepEqual(state.made.attributes, { name: `Dozo release ${APP}`, profileType: "IOS_APP_STORE" });
      assert.equal(state.made.relationships.bundleId.data.id, `ID-${APP}`);
      assert.deepEqual(state.made.relationships.certificates.data, [{ type: "certificates", id: "C1" }]);
    }
  });

  it("stops when the keychain's certificate is not the team's any more, or an app id is missing", async () => {
    const state = portal({ certificates });
    await assert.rejects(profiles(state.request, [APP], "DEAD", { now: NOW }), /expired or revoked.*mode renew/);
    assert.ok(!state.calls.some((call) => call.includes("/v1/profiles")));
    await assert.rejects(profiles(state.request, [`${APP}.watchkitapp`], "7B01CAFE", { now: NOW }), /no app id dev\.ssilistre\.dozo\.watchkitapp/);
  });

  it("warns in the last 30 days of the certificate", async () => {
    const warnings = [];
    const warn = (text) => warnings.push(text);
    const soon = portal({ certificates: [certificate("C1", "7B01CAFE", 12)], existing: [profile("P1", APP, "C1")] });
    await profiles(soon.request, [APP], "7B01CAFE", { now: NOW, warn });
    assert.match(warnings.join(), /expires in 12 days/);
    warnings.length = 0;
    const later = portal({ certificates, existing: [profile("P1", APP, "C1")] });
    await profiles(later.request, [APP], "7B01CAFE", { now: NOW, warn });
    assert.deepEqual(warnings, []);
  });
});
