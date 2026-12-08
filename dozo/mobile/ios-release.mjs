#!/usr/bin/env node
/**
 * The App Store Connect side of the unattended iOS release (release-ci.sh, build.sh archive).
 *
 *   node ios-release.mjs plan
 *       What a release may do now, as three lines: action=release|wait|blocked, version=, detail=.
 *   node ios-release.mjs profiles <certificate serial> <directory> <bundle id>...
 *       An App Store provisioning profile for each bundle id, made with that distribution
 *       certificate: <directory>/<uuid>.mobileprovision, and one "<bundle id>\t<profile name>"
 *       line each.
 *   node ios-release.mjs submit <version> <build number>
 *       Waits for the uploaded build, puts it on the App Store version with the What's New text of
 *       store/whats-new.txt in every language of the listing, and submits it for review, released
 *       when approved. Exit 3 when it was submitted and App Store Connect did not show it waiting
 *       for review within two minutes: released, and worth a look.
 *   node ios-release.mjs certificates | certificate <current serial> <csr file> <der file> | revoke <id>
 *       The renewal of the distribution certificate (ios-cert.sh): the team's distribution
 *       certificates, one "<id>\t<serial>\t<type>\t<expiry>" line each; a new one of the current
 *       one's type made from the CSR, its DER written to the file and "<id>\t<serial>" printed;
 *       revoking one.
 *
 * Environment: DOZO_ASC_KEY_ID, DOZO_ASC_ISSUER_ID and DOZO_ASC_KEY_P8 (the .p8 file's path).
 * The token, the client and the submission are upstream's (.github/scripts/app-store-review.mjs).
 * Exit 0, or 2 with one line saying why. No value of the key is ever printed.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appStoreClient, submitForReview } from "../../.github/scripts/app-store-review.mjs";
import { DOZO_ID } from "./check-config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The version customers have. */
const LIVE = new Set(["READY_FOR_DISTRIBUTION", "READY_FOR_SALE"]);
/** On its way to customers with nothing left to do: a second version is never stacked on it. */
const WAITING = new Set([
  "WAITING_FOR_REVIEW",
  "IN_REVIEW",
  "ACCEPTED",
  "PENDING_APPLE_RELEASE",
  "PENDING_DEVELOPER_RELEASE",
  "PROCESSING_FOR_DISTRIBUTION",
  "PROCESSING_FOR_APP_STORE",
]);
/** Created and not yet sent: the release takes this version instead of making another. */
const OPEN = new Set(["PREPARE_FOR_SUBMISSION"]);
/**
 * Needs a person, and what to do. A version in a review draft carries that draft's build, and the
 * submission refuses to change it, so a release would build for an hour and then stop, every run.
 */
const HINTS = {
  READY_FOR_REVIEW:
    "a review draft in App Store Connect holds it with a build of its own: submit that draft or remove the version from it",
};
/** History. Every state not named in one of the four sets needs a person (a rejection, say). */
const PAST = new Set([
  "REPLACED_WITH_NEW_VERSION",
  "REMOVED_FROM_SALE",
  "DEVELOPER_REMOVED_FROM_SALE",
  "NOT_APPLICABLE",
]);

async function all(request, first) {
  const out = [];
  for (let next = first; next; ) {
    const page = await request("GET", next);
    out.push(...page.data);
    next = page.links?.next;
  }
  return out;
}

async function appFor(request, bundleId) {
  const apps = await all(request, `/v1/apps?filter[bundleId]=${bundleId}&limit=200`);
  const app = apps.find((candidate) => candidate.attributes.bundleId === bundleId);
  if (!app) throw new Error(`this key sees no App Store Connect app with the bundle id ${bundleId}`);
  return app;
}

/** 1.0.25 -> 1.0.26. */
export function nextVersion(version) {
  const parts = version.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^\d+$/.test(part)))
    throw new Error(`the live version ${JSON.stringify(version)} is not three numbers`);
  return [parts[0], parts[1], Number(parts[2]) + 1].join(".");
}

/** The app's versions as { version, state }, under whichever name Apple sends the state. */
async function versionsOf(request, app) {
  return (
    await all(request, `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=200`)
  ).map(({ attributes }) => ({
    version: attributes.versionString,
    state: attributes.appVersionState ?? attributes.appStoreState,
  }));
}

/** What the App Store's versions allow: { action, version?, detail }. */
export async function plan(request, bundleId = DOZO_ID) {
  const versions = await versionsOf(request, await appFor(request, bundleId));
  const said = ({ version, state }) =>
    `${version} is ${state}${HINTS[state] ? ` (${HINTS[state]})` : ""}`;
  const stuck = versions.filter(
    ({ state }) => ![LIVE, WAITING, OPEN, PAST].some((set) => set.has(state)),
  );
  if (stuck.length) return { action: "blocked", detail: stuck.map(said).join(", ") };
  const waiting = versions.filter(({ state }) => WAITING.has(state));
  if (waiting.length) return { action: "wait", detail: waiting.map(said).join(", ") };
  const live = versions.find(({ state }) => LIVE.has(state));
  if (!live)
    return { action: "blocked", detail: "no version is live, so the next one cannot be counted" };
  const open = versions.find(({ state }) => OPEN.has(state));
  if (open) return { action: "release", version: open.version, detail: `${said(open)}, reused` };
  return {
    action: "release",
    version: nextVersion(live.version),
    detail: `${live.version} is live`,
  };
}

const serialOf = (text) => text.replace(/^0+/, "").toUpperCase();

/** The team's distribution certificates: [{ id, serial, type, expires }]. */
export async function certificates(request) {
  return (
    await all(request, "/v1/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=200")
  ).map(({ id, attributes }) => ({
    id,
    serial: serialOf(attributes.serialNumber ?? ""),
    type: attributes.certificateType,
    expires: attributes.expirationDate,
  }));
}

/**
 * A new distribution certificate for a CSR (its PEM text), of the type of the one with `serial`
 * (IOS_DISTRIBUTION when the team holds no such one): { id, serial, content } (content: DER, base64).
 */
export async function createCertificate(request, csr, serial) {
  const current = (await certificates(request)).find((entry) => entry.serial === serialOf(serial));
  const { data } = await request("POST", "/v1/certificates", {
    type: "certificates",
    attributes: { certificateType: current?.type ?? "IOS_DISTRIBUTION", csrContent: csr },
  });
  return {
    id: data.id,
    serial: serialOf(data.attributes.serialNumber ?? ""),
    content: data.attributes.certificateContent,
  };
}

/**
 * One App Store profile per bundle id, carrying the distribution certificate with that serial:
 * [{ bundleId, name, uuid, content }] (content is the file, base64). A profile is reused while
 * Apple calls it active for this certificate; one of ours that is not is replaced. `warn` hears
 * about a certificate close to its end.
 */
export async function profiles(request, bundleIds, serial, { now = Date.now(), warn } = {}) {
  const certificate = (await certificates(request)).find(
    (entry) => entry.serial === serialOf(serial),
  );
  if (!certificate)
    throw new Error(
      "the distribution certificate in the keychain is not one the team holds (expired or revoked): run the dozo-ios-cert workflow with mode renew",
    );
  const days = Math.floor((Date.parse(certificate.expires) - now) / 86_400_000);
  if (days < 30)
    warn?.(
      `the distribution certificate expires in ${days} days and the dozo-ios-cert workflow has not renewed it: look at its last run`,
    );

  const out = [];
  for (const bundleId of bundleIds) {
    const ids = await all(request, `/v1/bundleIds?filter[identifier]=${bundleId}&limit=200`);
    const id = ids.find(({ attributes }) => attributes.identifier === bundleId);
    if (!id)
      throw new Error(`the team has no app id ${bundleId}: register it in the developer portal`);
    const name = `Dozo release ${bundleId}`;
    const ours = (
      await all(
        request,
        `/v1/profiles?filter[name]=${encodeURIComponent(name)}&filter[profileType]=IOS_APP_STORE&include=bundleId,certificates&limit=200`,
      )
    ).filter(({ attributes }) => attributes.name === name);
    let profile = ours.find(
      ({ attributes, relationships }) =>
        attributes.profileState === "ACTIVE" &&
        relationships?.bundleId?.data?.id === id.id &&
        relationships?.certificates?.data?.some((entry) => entry.id === certificate.id),
    );
    if (!profile) {
      for (const stale of ours) await request("DELETE", `/v1/profiles/${stale.id}`);
      profile = (
        await request("POST", "/v1/profiles", {
          type: "profiles",
          attributes: { name, profileType: "IOS_APP_STORE" },
          relationships: {
            bundleId: { data: { type: "bundleIds", id: id.id } },
            certificates: { data: [{ type: "certificates", id: certificate.id }] },
          },
        })
      ).data;
    }
    out.push({
      bundleId,
      name,
      uuid: profile.attributes.uuid,
      content: profile.attributes.profileContent,
    });
  }
  return out;
}

/**
 * Submits with upstream's code, then looks whether the version is on its way. Once the submission
 * itself was accepted the release went out, whatever the look says: Apple's state can lag, and a
 * run that then called itself failed would release the same commit again as the next version. So
 * the look is repeated (`looks` times, ten seconds apart) and only reports: { confirmed, detail }.
 * A request to submit that failed may still have been taken (an answer that was lost): the look
 * is repeated then too, and a version seen on its way is a release. It throws when nothing was
 * submitted.
 */
export async function submit(
  request,
  { version, buildNumber, notes, sleep, timeoutMs, looks = 12 },
) {
  const app = await appFor(request, DOZO_ID);
  let asked = false;
  let sent = false;
  // Upstream's file is used as it is; two things happen on the way through. It reads a version's
  // state only under the older name, and with that name missing it returns without submitting:
  // the newer name fills in (the states it acts on are spelled the same under both). And the
  // request that submits is noted when it goes out (asked) and when Apple accepted it (sent).
  const watched = async (method, path, data) => {
    const submits =
      method === "PATCH" &&
      path.startsWith("/v1/reviewSubmissions/") &&
      data?.attributes?.submitted === true;
    if (submits) asked = true;
    const answer = await request(method, path, data);
    if (method === "GET" && path.startsWith(`/v1/apps/${app.id}/appStoreVersions`))
      for (const { attributes } of answer.data ?? [])
        attributes.appStoreState ??= attributes.appVersionState;
    if (submits) sent = true;
    return answer;
  };
  let failure;
  try {
    await submitForReview(watched, {
      appId: app.id,
      version,
      buildNumber,
      notes,
      sleep,
      timeoutMs,
    });
  } catch (error) {
    failure = error;
  }
  let seen;
  for (let look = 1; ; look++) {
    try {
      const found = (await versionsOf(request, app)).find((entry) => entry.version === version);
      seen = found ? `${version} is ${found.state}` : `${version} is not listed`;
      if (found && WAITING.has(found.state)) return { confirmed: true, detail: seen };
    } catch (error) {
      seen = error.message;
    }
    if (!asked || look >= looks) break;
    await sleep(10_000);
  }
  if (sent) return { confirmed: false, detail: seen };
  throw new Error(
    `${version} was not submitted (${seen})${failure ? `: ${failure.message}` : ""}`,
  );
}

const isMain = () => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const [command, ...args] = process.argv.slice(2);
  const env = (name) => {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  try {
    const request = appStoreClient({
      keyId: env("DOZO_ASC_KEY_ID"),
      issuerId: env("DOZO_ASC_ISSUER_ID"),
      privateKey: fs.readFileSync(env("DOZO_ASC_KEY_P8"), "utf8"),
    });
    if (command === "plan" && args.length === 0) {
      const { action, version = "", detail } = await plan(request);
      console.log(`action=${action}\nversion=${version}\ndetail=${detail}`);
    } else if (command === "profiles" && args.length >= 3) {
      const [serial, directory, ...bundleIds] = args;
      const made = await profiles(request, bundleIds, serial, {
        warn: (text) => console.error(`::warning title=dozo-mobile-ios::${text}`),
      });
      for (const { bundleId, name, uuid, content } of made) {
        fs.writeFileSync(
          path.join(directory, `${uuid}.mobileprovision`),
          Buffer.from(content, "base64"),
        );
        console.log(`${bundleId}\t${name}`);
      }
    } else if (command === "submit" && args.length === 2) {
      const [version, buildNumber] = args;
      const { confirmed, detail } = await submit(request, {
        version,
        buildNumber,
        notes: fs.readFileSync(path.join(here, "store/whats-new.txt"), "utf8").trim(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        timeoutMs: 45 * 60_000,
      });
      console.log(`[ios-release] submitted; ${detail}`);
      if (!confirmed) process.exit(3);
    } else if (command === "certificates" && args.length === 0) {
      for (const { id, serial, type, expires } of await certificates(request))
        console.log(`${id}\t${serial}\t${type}\t${expires}`);
    } else if (command === "certificate" && args.length === 3) {
      const [serial, csrFile, derFile] = args;
      const made = await createCertificate(request, fs.readFileSync(csrFile, "utf8"), serial);
      fs.writeFileSync(derFile, Buffer.from(made.content, "base64"));
      console.log(`${made.id}\t${made.serial}`);
    } else if (command === "revoke" && args.length === 1) {
      await request("DELETE", `/v1/certificates/${encodeURIComponent(args[0])}`);
    } else {
      console.error(
        "usage: ios-release.mjs plan | profiles <serial> <dir> <bundle id>... | submit <version> <build> | certificates | certificate <current serial> <csr file> <der file> | revoke <certificate id>",
      );
      process.exit(64);
    }
  } catch (error) {
    console.error(`[ios-release] FAILED: ${error.message}`);
    process.exit(2);
  }
}
