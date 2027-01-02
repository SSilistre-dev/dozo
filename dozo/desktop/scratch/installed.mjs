// TEMPORARY: the installed app against the real server it installs, driven as a person does.
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
const [, , exe, out] = process.argv;
const stub = "http://127.0.0.1:8787/v1";
const ps = (file, ...args) => execFileSync("pwsh", ["-NoProfile", "-File", file, ...args], { encoding: "utf8" }).trim();
const shot = (name) => ps("scratch/shot.ps1", `${out}/${name}.png`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (line) => console.log(`[try] ${new Date().toISOString().slice(11, 19)} ${line}`);
const until = async (what, check, seconds = 60) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    const got = await Promise.resolve(check()).catch(() => false);
    if (got) { say(`ok: ${what}`); return got; }
  }
  throw new Error(`timed out: ${what}`);
};
const app = spawn(exe, [], { stdio: "ignore", env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9333" } });
let page;
try {
  const browser = await until("the installed app's page answers", () => chromium.connectOverCDP("http://127.0.0.1:9333"));
  page = await until("its first screen", async () => browser.contexts()[0].pages()[0]);
  await page.locator("#this-computer").waitFor({ timeout: 30000 });
  shot("1-first-screen");
  await page.locator("#this-computer").click();
  say("chose the server on this computer: it downloads and starts");
  await until("the real server's page is in the window", () => /^http:\/\/127\.0\.0\.1:\d+\/(sign|onb|app)/.test(page.url()), 600);
  const origin = new URL(page.url()).origin;
  say(`health: ${(await page.request.get(`${origin}/api/health`)).status()} at ${origin}`);
  await page.goto(`${origin}/sign-up`);
  const password = page.getByPlaceholder("Password");
  const choice = page.getByRole("button", { name: /Use a password instead|Continue with email/ });
  await password.or(choice).first().waitFor();
  if (!(await password.isVisible())) await choice.first().click();
  await page.getByPlaceholder("Your name").fill("Try Person");
  await page.getByPlaceholder("Your email address").fill("try@example.test");
  await password.fill("a-long-try-password-1");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/\/(onboarding|app)/, { timeout: 30000 });
  say("ok: signed up on the real server");
  await page.goto(`${origin}/onboarding/model`);
  await page.getByRole("button", { name: "More providers", exact: true }).click();
  await page.getByRole("combobox", { name: "Provider" }).click();
  await page.getByRole("option", { name: "OpenAI-compatible", exact: true }).click();
  await page.getByLabel("OpenAI-compatible server URL").fill(stub);
  await page.getByRole("button", { name: "Choose a model", exact: true }).click();
  await page.getByRole("option", { name: "dozo-e2e-model", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL(/\/app\/[^/?]+/, { timeout: 60000 });
  say("ok: the test model is connected");
  const rpc = async (name, json) => (await (await page.request.post(`${origin}/rpc/${name}`, { data: { json } })).json()).json;
  await page.getByText("Hello from the offline Dozo test model.").first().waitFor({ timeout: 90000 });
  // The person's switch, in the app's menu: Enter refuses, Allow pairs.
  const devices = async () => await (await page.request.get(`${origin}/api/devices`)).text();
  ps("scratch/menu.ps1", String(app.pid), "pick");
  await until("the system asks", () => ps("scratch/menu.ps1", String(app.pid), "asked") === "yes", 30);
  shot("2-allow-question");
  ps("scratch/menu.ps1", String(app.pid), "enter");
  await until("Enter closes it", () => ps("scratch/menu.ps1", String(app.pid), "asked") === "no", 20);
  await sleep(4000);
  say(`after Enter the server lists: ${await devices()}`);
  ps("scratch/menu.ps1", String(app.pid), "pick");
  await until("the system asks again", () => ps("scratch/menu.ps1", String(app.pid), "asked") === "yes", 30);
  ps("scratch/menu.ps1", String(app.pid), "allow");
  await until("the real server lists this computer as connected", async () => /"connected":true/.test(await devices()), 60);
  say(`devices: ${(await devices()).replace(/"name":"[^"]*"/g, '"name":"…"')}`);
  await rpc("autoReview/set", { mode: "ask" });
  const composer = page.getByRole("combobox", { name: /^Message / });
  const send = async (text) => { await composer.fill(text); await composer.press("Enter"); };
  const call = (name, args) => `[e2e-tool:${name} b64:${Buffer.from(JSON.stringify(args)).toString("base64")}]`;
  await send(`Open the page ${call("browser_navigate", { url: "https://example.com/" })}`);
  const allow = page.getByRole("button", { name: /^Allow/ }).last();
  await allow.waitFor({ timeout: 90000 });
  const card = await page.getByText(/Let this bot/).last().textContent();
  say(`the card asks: ${card}`);
  const browsers = () => ps("scratch/menu.ps1", String(app.pid), "browsers");
  say(`bot browsers before the answer: ${browsers()}`);
  shot("3-site-question");
  await allow.click();
  await page.getByText("The offline test model saw the tool finish.").last().waitFor({ timeout: 120000 });
  say(`ok: the site opened after Allow; bot browsers now: ${browsers()}`);
  await sleep(2000);
  shot("4-site-open");
  // The same site is not asked about again for opening, reading it is its own question.
  await send(`Read it ${call("browser_snapshot", {})}`);
  await until("reading the site asks on its own", async () => /read example\.com/.test(await page.getByText(/Let this bot/).last().textContent()), 90);
  shot("5-read-question");
  await page.getByRole("button", { name: "Deny", exact: true }).last().click();
  say("denied reading");
  await sleep(4000);
  shot("6-after-deny");
  // Off in the menu: the browser closes and the server lists it no more.
  ps("scratch/menu.ps1", String(app.pid), "pick");
  await until("turning it off ends the bot's browser", () => browsers() === "0", 30);
  await until("and the server lists no connected computer", async () => !/"connected":true/.test(await devices()), 30);
  console.log("INSTALLED TRY: PASS");
} catch (error) {
  console.log(`INSTALLED TRY: FAIL ${error.stack}`);
  try { shot("failed"); console.log(page?.url()); console.log((await page.locator("body").innerText()).slice(0, 1500)); } catch {}
  process.exitCode = 2;
}
// Closing the window quits the app, as a person does before uninstalling.
ps("scratch/menu.ps1", String(app.pid), "close");
await Promise.race([new Promise((r) => app.on("exit", r)), sleep(60000)]);
say(`the app ended by itself: ${app.exitCode !== null}`);
if (app.exitCode === null) app.kill();
process.exit();
