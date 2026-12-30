// Temporary hands-on tour of the Android app (branch tmp/mobile-tour only, never merged).
// The real API on 0.0.0.0:3110 with the scripted runtime, seeded through its own RPC; the app on
// the emulator signs in to http://10.0.2.2:3110 as a custom server. One part per job: its steps
// are Maestro flows from ./flows and adb actions between them. Every step leaves a screenshot;
// a failed flow also leaves Maestro's debug output and the view hierarchy. A step's failure does
// not stop the part. Usage: tsx tour.mts <part> <out-dir>, DOZO_WORKSPACE and DATABASE_URL set.
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP_ID = "dev.ssilistre.dozo";
const API_PORT = 3110;
const API = `http://127.0.0.1:${API_PORT}`;
const PASSWORD = "owner-password-123";
const A = "owner@example.test";
const B = "member@example.test";

// biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
const workspace = path.resolve(process.env.DOZO_WORKSPACE ?? "");
const part = process.argv[2] ?? "auth";
const out = path.resolve(process.argv[3] ?? "tour-out");
const flows = path.join(path.dirname(fileURLToPath(import.meta.url)), "flows");
const say = (line: string) => process.stdout.write(`[tour] ${line}\n`);
const from = (file: string) => pathToFileURL(path.join(workspace, file)).href;
let n = 0;
let ownerCookie = "";
// biome-ignore lint/suspicious/noExplicitAny: temporary tour script
let server: any;
// biome-ignore lint/suspicious/noExplicitAny: temporary tour script
let startServer: () => any = () => undefined;
async function stopServer() {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}
const results: string[] = [];
// biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
const IOS = process.env.TOUR_IOS === "1";
const vars: Record<string, string> = {
  API_URL: API,
  BAD_URL: "http://127.0.0.1:3999",
  EMAIL: A,
  PASSWORD,
};

// Never block: the server answering the phone runs in this same process.
function run(cmd: string, args: string[], timeout: number, opts: { cwd?: string } = {}) {
  return new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 256 * 1024 * 1024, encoding: "buffer", ...opts }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ status: code, stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8") });
    });
  });
}
function adb(...args: string[]) {
  return run("adb", args, 60_000);
}

async function shot(name: string) {
  const file = path.join(out, `${String(n).padStart(2, "0")}-${name}.png`);
  if (IOS) await run("xcrun", ["simctl", "io", "booted", "screenshot", file], 60_000);
  else
    await new Promise<void>((resolve) =>
      execFile("adb", ["exec-out", "screencap", "-p"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, async (_e, buf) => {
        await writeFile(file, buf);
        resolve();
      }),
    );
}

async function flow(name: string) {
  n += 1;
  const tag = `${String(n).padStart(2, "0")}-${name}`;
  const args = ["test", "--no-ansi", "--flatten-debug-output", "--debug-output"];
  args.push(path.join(out, "maestro", tag));
  for (const [key, value] of Object.entries(vars)) args.push("-e", `${key}=${value}`);
  args.push(path.join(flows, `${name}.yaml`));
  const started = Date.now();
  const result = await run("maestro", args, 600_000, { cwd: out });
  const ok = result.status === 0;
  const secs = Math.round((Date.now() - started) / 1000);
  await writeFile(path.join(out, `${tag}.log`), `${result.stdout}\n${result.stderr}`);
  await shot(name);
  if (!ok) {
    const tree = await run("maestro", ["hierarchy", "--compact"], 120_000);
    await writeFile(path.join(out, `${tag}.hierarchy.txt`), tree.stdout ?? "");
  }
  const line = `${ok ? "PASS" : "FAIL"} ${tag} (${secs} s)`;
  results.push(line);
  say(line);
  if (!ok) say((result.stdout ?? "").split("\n").filter((l) => /FAILED|Assertion|not found|Element/.test(l)).slice(0, 5).join(" | "));
}

/** Several flows in one Maestro run, in order: one driver start instead of one per flow (about a
 * minute each on the macOS runner). A flow Maestro does not report as passed counts as failed. */
async function batch(tag: string, names: string[]) {
  n += 1;
  const id = `${String(n).padStart(2, "0")}-${tag}`;
  const dir = path.join(out, "workspaces", id);
  await cp(flows, dir, { recursive: true });
  const titles = new Map<string, string>();
  for (const file of await readdir(dir)) {
    const text = await readFile(path.join(dir, file), "utf8");
    // iOS asks "Open in Dozo?" for the first link only (ios-sign-in answers it).
    if (IOS && !/^(ios-(sign-in|open-link)|signed-out)/.test(file))
      await writeFile(path.join(dir, file), text.replaceAll('- tapOn:\n    text: "Open"\n    optional: true\n', '- runFlow:\n    when:\n      visible: "Open in .*"\n    commands:\n      - tapOn: "Open"\n'));
    titles.set(file.replace(/\.yaml$/, ""), /^name: (.*)$/m.exec(text)?.[1] ?? "");
  }
  const list = names.map((name) => `  - ${name}.yaml`).join("\n");
  const order = names.map((name) => `    - ${JSON.stringify(titles.get(name) || name)}`).join("\n");
  await writeFile(path.join(dir, "config.yaml"), `flows:\n${list}\nexecutionOrder:\n  continueOnFailure: true\n  flowsOrder:\n${order}\n`);
  const args = ["test", "--no-ansi", "--flatten-debug-output", "--debug-output", path.join(out, "maestro", id)];
  args.push("--format", "junit", "--output", path.join(out, `${id}.xml`));
  for (const [key, value] of Object.entries(vars)) args.push("-e", `${key}=${value}`);
  args.push(dir);
  say(`batch ${id}: ${names.join(" ")}`);
  const result = await run("maestro", args, 45 * 60_000, { cwd: out });
  const text = `${result.stdout}\n${result.stderr}`;
  await writeFile(path.join(out, `${id}.log`), text);
  await shot(tag);
  for (const name of names) {
    const row = text.split("\n").find((line) => line.includes(`] ${titles.get(name)} (`)) ?? "not reported";
    const line = `${row.includes("[Passed]") ? "PASS" : "FAIL"} ${id}/${name} ${row.slice(0, 300)}`;
    results.push(line);
    say(line);
  }
}

/** A fact read from the server, beside what the screen shows. */
async function check(name: string, test: () => Promise<string | true>) {
  const answer = await test().catch((error) => String(error));
  const line = answer === true ? `PASS check ${name}` : `FAIL check ${name}: ${answer}`;
  results.push(line);
  say(line);
}
const labsSaved = () =>
  check("labs saved on the account", async () => {
    const labs = (await post(ownerCookie, "me", undefined)).labs;
    return JSON.stringify(labs) === '["dashboard","mail","calendar"]' || `labs ${JSON.stringify(labs)}`;
  });
/** One card waiting for the owner, for the dashboard. */
const pendingCard = () =>
  post(ownerCookie, "threads/send", { botId: vars.GUARD_ID, text: "Fetch approval card" }).then(
    () => sleep(5000),
    (error) => say(`pending card: ${error}`),
  );
const NEW_SCREENS = ["n02-apps-menu", "n03-dashboard", "n04-mail", "n05-lists", "n06-calendar", "n07-bot-profile", "n08-new-chat-link", "n09-account"];
const THEMES = ["theme-light", "dash-light", "screens-light", "theme-dark", "dash-dark", "screens-dark"];
const DASHBOARD = ["n10-dashboard-back", "n11-dashboard-list-buttons"];
const TURKISH = ["s08-language", "tr-away", "screens-tr"];
const LAST = ["s09-english", "a08-sign-up"];

async function act(name: string, ...cmds: string[][]) {
  for (const cmd of cmds) await adb(...cmd);
  await sleep(2000);
  n += 1;
  await shot(name);
  results.push(`ACT  ${String(n).padStart(2, "0")}-${name}`);
}

type Cookie = string;
// A cold server on a slow runner can let the first writes outlive their transaction: try again.
async function post(cookie: Cookie | undefined, procedure: string, json: unknown, spaceId?: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await postOnce(cookie, procedure, json, spaceId);
    } catch (error) {
      if (attempt >= 4 || !/ 500:/.test(String(error))) throw error;
      say(`${procedure} retry ${attempt}: ${String(error).slice(0, 120)}`);
      await sleep(3000);
    }
  }
}
async function postOnce(cookie: Cookie | undefined, procedure: string, json: unknown, spaceId?: string) {
  const res = await fetch(`${API}/rpc/${procedure}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
      origin: process.env.WEB_ORIGIN ?? "",
      ...(cookie ? { cookie } : {}),
      ...(spaceId ? { "x-rakazo-space-id": spaceId, "x-dozo-space-id": spaceId } : {}),
    },
    body: JSON.stringify({ json }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${procedure} ${res.status}: ${text.slice(0, 300)}`);
  return (JSON.parse(text) as { json: Record<string, unknown> }).json;
}

async function signUp(email: string, name: string): Promise<Cookie> {
  const res = await fetch(`${API}/api/auth/sign-up/email`, {
    method: "POST",
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
    headers: { "content-type": "application/json", origin: process.env.WEB_ORIGIN ?? "" },
    body: JSON.stringify({ email, password: PASSWORD, name }),
  });
  if (!res.ok) throw new Error(`sign-up ${res.status}: ${await res.text()}`);
  return res.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
}

async function seed() {
  const a = await signUp(A, "Owner");
  ownerCookie = a;
  const scout = await post(a, "bots/create", { name: "Scout", instructions: "Answer briefly." });
  const guard = await post(a, "bots/create", { name: "Guard", instructions: "Ask first." });
  vars.SCOUT_ID = String(scout.id);
  vars.GUARD_ID = String(guard.id);
  await post(a, "dozoBotTrust/set", { botId: guard.id, level: "always_ask" }).catch((e) => say(`trust: ${e}`));
  await post(a, "threads/send", { botId: scout.id, text: "Hello Scout" }).catch((e) => say(`send: ${e}`));
  const routine = await post(a, "routines/create", {
    botId: scout.id,
    name: "Morning summary",
    prompt: "Summarize the news.",
    crons: ["0 9 * * 1"],
    timezone: "UTC",
    active: true,
    notify: true,
  }).catch((e) => (say(`routine: ${e}`), { id: "" }));
  vars.ROUTINE_ID = String(routine.id);
  if (part === "cards" || part === "settings") {
    // A second person in a shared Space, with a bot there whose request they start.
    const b = await signUp(B, "Member");
    const team = await post(a, "spaces/create", { name: "Team" });
    vars.TEAM_ID = String(team.id);
    if (part === "cards") {
      // Payment tools are offered only to someone with a connected wallet (the test one here).
      await post(b, "paymentWallet/connect", {});
      for (let i = 0; i < 40; i++) {
        if ((await post(b, "paymentWallet/status", {})).status === "connected") break;
        await sleep(500);
      }
      say(`member wallet: ${(await post(b, "paymentWallet/status", {})).status}`);
    }
    const link = await post(a, "spaces/invites/create", { spaceId: team.id });
    const token = new URL(String(link.url)).pathname.split("/").pop() ?? "";
    await post(b, "spaces/invites/accept", { token });
    const shared = await post(a, "bots/create", { name: "Desk", instructions: "Help." }, String(team.id));
    vars.DESK_ID = String(shared.id);
    await post(a, "dozoBotTrust/set", { botId: shared.id, level: "always_ask" }, String(team.id)).catch((e) => say(`trust: ${e}`));
    if (part === "cards") {
      await post(b, "threads/send", { botId: shared.id, text: "Fetch approval card" }, String(team.id)).catch((e) =>
        say(`member send: ${e}`),
      );
      // A payment the member asks for: only they may allow it (deny-only for the owner).
      const till = await post(a, "bots/create", { name: "Till", instructions: "Pay." }, String(team.id));
      vars.TILL_ID = String(till.id);
      await post(a, "dozoBotTrust/set", { botId: till.id, level: "always_ask" }, String(team.id)).catch(() => undefined);
      await post(b, "threads/send", { botId: till.id, text: "Paid request card" }, String(team.id)).catch((e) =>
        say(`member paid send: ${e}`),
      );
    }
  }
  say(`seeded ${JSON.stringify(vars)}`);
}


// --- iOS: sign in by pairing (no password field, so no "Save Password?" sheet), as pair-e2e.mts does.
const RELAY_PORT = 8787;
const RELAY = `http://127.0.0.1:${RELAY_PORT}`;
let relayKey = "";
// biome-ignore lint/suspicious/noExplicitAny: temporary tour script
let relayHandle: any;
const agents: ReturnType<typeof spawn>[] = [];
function agentProc(args: string[]) {
  const child = spawn(process.execPath, [path.join(workspace, "node_modules/tsx/dist/cli.mjs"), "packages/adapters/src/dozo-relay-agent.ts", ...args], {
    cwd: workspace,
    env: { ...process.env, DOZO_RELAY_AGENT_KEY: relayKey },
    stdio: ["ignore", "pipe", "inherit"],
  });
  agents.push(child);
  return child;
}
function lines(child: ReturnType<typeof spawn>, seen: (e: Record<string, unknown>) => unknown, seconds: number, what: string) {
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${what} in ${seconds} s`)), seconds * 1000);
    createInterface({ input: child.stdout! }).on("line", (line) => {
      say(`agent: ${line.slice(0, 200)}`);
      try {
        const found = seen(JSON.parse(line));
        if (found !== undefined) {
          clearTimeout(timer);
          resolve(found);
        }
      } catch {}
    });
  });
}
async function pairIos() {
  try {
    const state = await mkdtemp(path.join(tmpdir(), "dozo-relay-"));
    const events: Record<string, unknown>[] = [];
    const running = agentProc(["run", "--origin", API, "--state", state]);
    void lines(running, (e) => void events.push(e), 3600, "end");
    const event = async (name: string, channel: string, seconds: number) => {
      for (let i = 0; i < seconds * 2; i++) {
        const found = events.find((e) => e.event === name && e.channel === channel);
        if (found) return found;
        await sleep(500);
      }
      throw new Error(`no ${name}`);
    };
    const offer = (await lines(agentProc(["pair", "--relay", RELAY, "--state", state]), (e) => (e.event === "offer" ? e : undefined), 60, "offer")) as { channel: string; qr: string };
    await event("connected", offer.channel, 60);
    await flow(process.env.TOUR_NOTIFY_PROMPT === "1" ? "launch-plain" : "ios-launch");
    vars.QR = offer.qr;
    await run("xcrun", ["simctl", "openurl", "booted", offer.qr], 60_000);
    await flow("ios-connect");
    await event("approval", offer.channel, 60);
    await lines(agentProc(["approve", "--state", state, "--", offer.channel]), (e) => (e.event === "approved" ? true : undefined), 30, "approved");
    for (const at of [1, 4, 10]) {
      await sleep(at === 1 ? 1000 : at === 4 ? 3000 : 6000);
      n += 1;
      await shot(`after-approve-${at}s`);
      const alive = await run("xcrun", ["simctl", "spawn", "booted", "launchctl", "list"], 30_000);
      say(`after approve ${at} s: app process ${/UIKitApplication:dev\.ssilistre\.dozo/.test(alive.stdout) ? "running" : "gone"}`);
    }
    await flow("ios-signed-in");
  } catch (error) {
    results.push(`FAIL pairing: ${String(error)}`);
    say(`pairing failed: ${String(error)}`);
  }
}

/** A fresh install signed in with the password, ten times; a screenshot 3 and 10 s after Sign in each time. */
async function signInTen() {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
  const app = process.env.TOUR_IOS_APP ?? "";
  for (let i = 1; i <= 10; i++) {
    await run("xcrun", ["simctl", "uninstall", "booted", APP_ID], 60_000);
    // The keychain outlives an uninstall: without this the old session signs the app in.
    await run("xcrun", ["simctl", "keychain", "booted", "reset"], 60_000);
    await run("xcrun", ["simctl", "install", "booted", app], 120_000);
    await flow("ios-password-sign-in");
    await sleep(3000);
    n += 1;
    await shot(`signin-${i}-3s`);
    await sleep(7000);
    n += 1;
    await shot(`signin-${i}-10s`);
  }
}

// --- iOS crash proof: is the app still running after sign-in, a cold start and a cold start
// with its server gone; and how many crash reports did each phase leave.
const REPORTS = path.join(homedir(), "Library/Logs/DiagnosticReports");
async function crashReports() {
  return (await readdir(REPORTS).catch(() => [] as string[])).filter((f) => f.startsWith("Dozo")).length;
}
async function appRunning() {
  const list = await run("xcrun", ["simctl", "spawn", "booted", "launchctl", "list"], 30_000);
  return /UIKitApplication:dev\.ssilistre\.dozo/.test(list.stdout);
}
async function watch(phase: string) {
  const before = await crashReports();
  const seen: string[] = [];
  let waited = 0;
  for (const at of [5, 30, 60, 90]) {
    await sleep((at - waited) * 1000);
    waited = at;
    n += 1;
    await shot(`${phase}-${at}s`);
    seen.push(`${at}s=${(await appRunning()) ? "running" : "gone"}`);
  }
  const line = `PROOF ${phase}: ${seen.join(" ")}; new crash reports ${(await crashReports()) - before}`;
  results.push(line);
  say(line);
}
async function sessions() {
  const sql = `"$(ls -d "$(brew --prefix)"/opt/postgresql@1[78]/bin | tail -n 1)/psql" "$DATABASE_URL" -tAc 'select count(*) from "session"'`;
  return Number((await run("bash", ["-c", sql], 30_000)).stdout.trim() || -1);
}
async function coldStart() {
  await run("xcrun", ["simctl", "terminate", "booted", APP_ID], 60_000);
  await sleep(2000);
  await run("xcrun", ["simctl", "launch", "booted", APP_ID], 60_000);
}
async function proof() {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
  const paired = process.env.TOUR_SIGNIN === "paired";
  if (paired) await pairIos();
  else {
    const before = await sessions();
    await flow("ios-password-sign-in");
    await sleep(5000);
    const line = `PROOF signed in: ${(await sessions()) > before ? "yes" : "NO"} (sessions ${before} -> ${await sessions()})`;
    results.push(line);
    say(line);
  }
  await watch("after-sign-in");
  await coldStart();
  await watch("cold-start");
  await stopServer();
  if (paired) await relayHandle?.close?.().catch?.(() => undefined);
  relayHandle = undefined;
  say("server and relay stopped");
  await coldStart();
  await watch("cold-start-offline");
}

async function iosSignIn(first = "ios-sign-in") {
  await batch("sign-in", [first]);
  // Every failed try stays in the results; a clean new one gives the other screens their turn.
  for (let left = 3; left > 0 && results.at(-1)?.startsWith("FAIL"); left -= 1) {
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
    const app = process.env.TOUR_IOS_APP ?? "";
    await run("xcrun", ["simctl", "uninstall", "booted", APP_ID], 60_000);
    await run("xcrun", ["simctl", "keychain", "booted", "reset"], 60_000);
    await run("xcrun", ["simctl", "install", "booted", app], 120_000);
    await batch("sign-in-again", [first]);
  }
  // Signed out, every screen after this would fail for the same reason and say nothing.
  if (results.at(-1)?.startsWith("FAIL")) throw new Error("never signed in: the other screens were not looked at");
}

async function iosChat() {
  await batch("chat", ["c01-send", "c07-stop", "c08-draft"]);
  await run("xcrun", ["simctl", "terminate", "booted", APP_ID], 60_000);
  await batch("draft", ["c10-reopen-draft"]);
  await post(ownerCookie, "threads/send", { botId: vars.SCOUT_ID, text: "Çığ öğüş İstanbul ılık" });
  await post(ownerCookie, "threads/send", { botId: vars.SCOUT_ID, text: "مرحبا بالعالم שלום" });
  await batch("letters", ["c04-turkish-rtl"]);
}

async function iosCards() {
  await batch("cards", ["i-allow", "i-deny", "k03-bulk", "k09-sheet-then-chat-same-space", "k10-answer-the-rest"]);
}

async function iosBot() {
  await batch("bot", ["b03-settings", "b04-trusted-cancel", "b05-trusted-confirm", "b06-memory", "b07-routines", "b08-vault-card"]);
}

async function iosNew() {
  await batch("labs", ["n01-labs"]);
  await labsSaved();
  await pendingCard();
  await batch("new-screens", NEW_SCREENS);
  await pendingCard();
  await batch("dashboard", DASHBOARD);
}

async function iosLooks() {
  await pendingCard();
  await batch("themes", THEMES);
  await run("xcrun", ["simctl", "ui", "booted", "content_size", "accessibility-extra-large"], 60_000);
  await batch("large", ["screens-large"]);
  await run("xcrun", ["simctl", "ui", "booted", "content_size", "large"], 60_000);
  await batch("turkish", [...TURKISH, "s09-english"]);
}

/** The short one: the Dashboard's list and card below the header, in both themes. */
async function iosDash() {
  await pendingCard();
  await batch("dash", ["theme-light", "dash-light", "theme-dark", "dash-dark"]);
}

/** Signing up, the pairing sheet and signing in again: their own part, nothing else waits on them. */
async function iosSignUp() {
  await batch("sign-up", ["p01-pair-sheet", "a08-sign-up"]);
  await batch("auth-again", ["ios-auth-again"]);
}

async function noCrashReports() {
  await check("the app left no crash report", async () => {
    const count = await crashReports();
    return count === 0 || `${count} reports`;
  });
}

const iosLabs = () => batch("labs", ["n01-labs"]);

async function iosPart(...parts: (() => Promise<void>)[]) {
  await iosSignIn();
  // By itself: every later link would wait behind an unanswered "Open in Dozo?".
  await batch("open-link", ["ios-open-link"]);
  for (const part of parts) await part();
  await noCrashReports();
}

const PARTS: Record<string, () => Promise<void>> = {
  "ios-proof": proof,
  fresh: async () => {
    await flow("sign-in");
    await flow("n01-labs");
    await labsSaved();
    await pendingCard();
    // By itself, so a failure leaves the screen's tree behind.
    await flow("n05-lists");
    await batch("new-screens", NEW_SCREENS.filter((name) => name !== "n05-lists"));
    await pendingCard();
    await batch("dashboard", DASHBOARD);
    await batch("themes", THEMES);
    await act("font-largest", ["shell", "settings", "put", "system", "font_scale", "2.0"]);
    await batch("large", ["screens-large"]);
    await act("font-back", ["shell", "settings", "put", "system", "font_scale", "1.0"]);
    await batch("turkish", TURKISH);
    // The same on a phone whose own language and region are Turkish.
    await act("phone-turkish", ["shell", "cmd", "locale", "set-app-locales", APP_ID, "--locales", "tr-TR"]);
    await batch("turkish-phone", ["screens-tr-phone"]);
    await act("phone-english", ["shell", "cmd", "locale", "set-app-locales", APP_ID, "--locales", "en-US"]);
    await batch("last", LAST);
  },
  // One runner can do every part; standard runners take one each, side by side.
  "ios-all": () => iosPart(iosChat, iosCards, iosBot, iosNew, iosLooks, iosSignUp),
  "ios-chat": () => iosPart(iosChat),
  "ios-chat-bot": () => iosPart(iosBot, iosChat),
  "ios-cards": () => iosPart(iosCards),
  "ios-bot": () => iosPart(iosBot),
  "ios-new": () => iosPart(iosNew),
  "ios-dash": () => iosPart(iosLabs, iosDash),
  "ios-looks": () => iosPart(iosLabs, iosLooks),
  "ios-signup": async () => {
    await iosSignIn("ios-form");
    await batch("sign-up", ["a08-sign-up"]);
    if (results.at(-1)?.startsWith("FAIL")) throw new Error("no account was opened");
    await batch("home", ["ios-open-link-new", "a09-home-look"]);
    await noCrashReports();
  },
  "ios-rest": async () => {
    await pairIos();
    await flow("b03-settings");
    await flow("b04-trusted-cancel");
    await flow("b05-trusted-confirm");
    await flow("b08-vault-card");
    await flow("i-allow");
    await flow("i-deny");
  },
  auth: async () => {
    await flow("a01-first-screen");
    await flow("a02-wrong-server");
    await flow("a03-wrong-password");
    await flow("a04-empty-fields");
    await flow("a05-sign-in");
    await flow("a06-sign-out");
    await flow("a07-sign-in-again");
  },
  chat: async () => {
    await flow("sign-in");
    await flow("c01-send");
    await flow("c02-quick-sends");
    await flow("c03-long-text");
    // Maestro types ASCII only on Android: the owner's Turkish and RTL text goes through the API.
    await post(ownerCookie, "threads/send", { botId: vars.SCOUT_ID, text: "Çığ öğüş İstanbul ılık" });
    await post(ownerCookie, "threads/send", { botId: vars.SCOUT_ID, text: "مرحبا بالعالم שלום" });
    await flow("c04-turkish-rtl");
    await flow("c05-reply");
    await flow("c06-edit");
    await flow("c07-stop");
    await flow("c08-draft");
    await act("background", ["shell", "input", "keyevent", "KEYCODE_HOME"]);
    await flow("c09-return");
    await act("kill", ["shell", "am", "force-stop", APP_ID]);
    await flow("c10-reopen-draft");
    // adb reverse carries the app's traffic outside the emulator's network, so airplane mode does
    // not cut it: the server going away is what the app sees as offline here.
    await stopServer();
    await act("server-down");
    await flow("c11-send-offline");
    server = startServer();
    await act("server-up");
    await sleep(8000);
    await flow("c12-after-reconnect");
    const pdf = path.join(out, "tour-fixture.pdf");
    await writeFile(pdf, "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
    await adb("push", pdf, "/sdcard/Download/tour-fixture.pdf");
    await adb("shell", "am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/tour-fixture.pdf");
    await flow("c13-attachment");
  },
  cards: async () => {
    await flow("sign-in");
    await flow("k01-allow");
    await flow("k02-deny");
    await flow("k03-bulk");
    await flow("k05-sheet-after-space-switch");
    await flow("k04-deny-only");
    await flow("k06-sheet-after-space-switch-again");
    await flow("k07-sheet-then-other-chat");
    await flow("k08-sheet-then-other-chat");
    await flow("k09-sheet-then-chat-same-space");
    await flow("k10-answer-the-rest");
  },
  bot: async () => {
    await flow("sign-in");
    await flow("b01-create-empty");
    await flow("b02-create");
    await flow("b03-settings");
    await flow("b04-trusted-cancel");
    await flow("b05-trusted-confirm");
    await flow("b06-memory");
    await flow("b07-routines");
    await flow("b08-vault-card");
  },
  "ios-signin10": signInTen,
  settings: async () => {
    await flow("sign-in");
    await flow("s01-spaces");
    await flow("s02-members");
    await flow("s03-notifications");
    await flow("s04-dark");
    await act("font-large", ["shell", "settings", "put", "system", "font_scale", "1.3"]);
    await flow("s05-large-font");
    await act("font-normal", ["shell", "settings", "put", "system", "font_scale", "1.0"]);
    await act("landscape", ["shell", "settings", "put", "system", "accelerometer_rotation", "0"], ["shell", "settings", "put", "system", "user_rotation", "1"]);
    await flow("s06-rotated");
    await act("portrait", ["shell", "settings", "put", "system", "user_rotation", "0"]);
    await flow("s07-back-button");
    await flow("s08-language");
  },
};

async function main() {
  await mkdir(out, { recursive: true });
  const require = createRequire(path.join(workspace, "packages/testkit/package.json"));
  const { configureEnvironment } = await import(from("packages/testkit/src/screenshots/mobile-screenshots.ts"));
  const { serve } = await import(pathToFileURL(require.resolve("@hono/node-server")).href);
  configureEnvironment();
  relayKey = randomBytes(32).toString("hex");
  process.env.DOZO_RELAY_AGENT_KEY = relayKey;
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
  await mkdir(process.env.DATA_DIR ?? "", { recursive: true });
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: path.join(workspace, "packages/db"),
    env: process.env,
    stdio: "inherit",
  });
  const { createApp } = await import(from("apps/api/src/app.ts"));
  const handles = await createApp({
    databaseUrl: process.env.DATABASE_URL,
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
    dataDir: process.env.DATA_DIR,
    apiHost: "0.0.0.0",
    apiUrl: API,
    ...(part === "cards" ? { paymentWalletProvider: "emulator" } : {}),
  });
  startServer = () => serve({ fetch: handles.app.fetch, hostname: "0.0.0.0", port: API_PORT });
  server = startServer();
  try {
    await seed();
    if (!IOS) await adb("reverse", `tcp:${API_PORT}`, `tcp:${API_PORT}`);
    // biome-ignore lint/suspicious/noUndeclaredEnvVars: temporary tour script
    if (IOS && (part === "ios-rest" || (part === "ios-proof" && process.env.TOUR_SIGNIN === "paired"))) {
      const { startDevRelay } = await import(from("packages/adapters/src/dozo-relay-dev-relay.ts"));
      relayHandle = await startDevRelay({ port: RELAY_PORT });
    }
    const steps = PARTS[part];
    if (!steps) throw new Error(`no part ${part}`);
    await steps();
  } finally {
    await writeFile(path.join(out, "summary.txt"), `${results.join("\n")}\n`);
    say(`summary:\n${results.join("\n")}`);
    for (const child of agents) child.kill("SIGTERM");
    await relayHandle?.close?.().catch?.(() => undefined);
    if (server?.listening) await stopServer().catch(() => undefined);
    await handles.stop().catch(() => undefined);
  }
}

main().then(
  // A step that failed fails the job: earlier rounds showed green with failed flows inside.
  () => process.exit(results.some((line) => line.startsWith("FAIL")) ? 1 : 0),
  (error: unknown) => {
    console.error(error);
    process.exit(2);
  },
);
