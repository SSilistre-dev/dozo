/**
 * Runs inside the Playwright image (run.sh). Measures the product's pages with Lighthouse and the
 * RPC calls through one real Chromium. Signed-out pages first, then one sign-in through the real
 * form, then every signed-in page on that session. The trial account is never printed or written.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import lighthouse from "lighthouse";
import desktopConfig from "lighthouse/core/config/desktop-config.js";
import puppeteer from "puppeteer-core";
import { markdown } from "./report.mjs";
import { namedItems, savingsMs } from "./stats.mjs";

const env = process.env;
const SITE = (env.HIZ_SITE_URL ?? "https://dozo.bot").replace(/\/$/, "");
const APP = (env.HIZ_APP_URL ?? "https://app.dozo.bot").replace(/\/$/, "");
const RUNS = Number(env.HIZ_RUNS ?? 5);
const OUT = env.HIZ_OUT ?? "/out";
const ACCOUNT_FILE = env.HIZ_ACCOUNT_FILE;
// The 20 s cap exists because the app keeps notifications.subscribe open for good: Lighthouse would
// otherwise wait out its default 45 s for a network that never goes quiet on every run.
const MAX_WAIT_FOR_LOAD = 20_000;
const log = (text) => process.stderr.write(`hiz: ${text}\n`);

const chromeDir = readdirSync("/ms-playwright").find((d) => d.startsWith("chromium-"));
// chrome-linux64 on x64, chrome-linux on arm64.
const buildDir = readdirSync(`/ms-playwright/${chromeDir}`).find((d) => d.startsWith("chrome-linux"));
const executablePath = `/ms-playwright/${chromeDir}/${buildDir}/chrome`;
const chromium = execFileSync(executablePath, ["--version"])
  .toString()
  .trim()
  .replace(/^.*? ([\d.]+).*$/, "$1");
const version = (name) =>
  JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8")).version;
const tools = {
  lighthouse: version("lighthouse"),
  chromium,
  puppeteerCore: version("puppeteer-core"),
};

const results = {
  startedAt: new Date().toISOString(),
  siteUrl: SITE,
  appUrl: APP,
  runsPerCell: RUNS,
  tools,
  benchmarkIndex: [],
  userAgentNote: "",
  pages: [],
  rpc: [],
  failures: [],
};

const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
const port = Number(new URL(browser.wsEndpoint()).port);
const finish = async (verdict) => {
  await browser.close().catch(() => undefined);
  writeFileSync(`${OUT}/results.json`, `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(`${OUT}/RAPOR.md`, markdown(results));
  writeFileSync(`${OUT}/verdict.txt`, `${verdict}\n`);
  console.log(verdict);
  process.exit(verdict.startsWith("HIZ: OK") ? 0 : 2);
};

async function onlyBlankTab() {
  const pages = await browser.pages();
  for (const page of pages.slice(1)) await page.close().catch(() => undefined);
  if (!pages.length) await browser.newPage();
}

const PRESETS = { mobile: undefined, desktop: desktopConfig };

/** Items of the audit `network-requests`: the main document's status, and the sum of script bytes. */
function readRun(lhr, spec) {
  const requests = lhr.audits["network-requests"]?.details?.items ?? [];
  const main = requests.find((r) => r.resourceType === "Document") ?? requests[0];
  const final = new URL(lhr.finalDisplayedUrl ?? lhr.finalUrl);
  const problems = [];
  if (lhr.runtimeError) problems.push(`Lighthouse hatası ${lhr.runtimeError.code}`);
  if (main?.statusCode !== 200) problems.push(`belge durumu ${main?.statusCode ?? "yok"}`);
  if (!spec.finalPath.test(final.pathname))
    problems.push(`beklenmeyen son adres ${final.pathname}`);
  if (spec.signedIn && /\/sign-in/.test(final.pathname))
    problems.push("oturum açma sayfasına döndü");
  const value = (id) => lhr.audits[id]?.numericValue ?? null;
  const diagnostics = [];
  for (const audit of Object.values(lhr.audits)) {
    if (!audit.details || ["notApplicable", "error"].includes(audit.scoreDisplayMode)) continue;
    const ms = savingsMs(audit);
    const bytes = audit.details.overallSavingsBytes ?? 0;
    const explicit = [
      "largest-contentful-paint-element",
      "layout-shifts",
      "layout-shift-elements",
    ].includes(audit.id);
    if (!(ms > 0 || bytes > 0 || explicit || (audit.score !== null && audit.score < 0.9))) continue;
    diagnostics.push({
      id: audit.id,
      title: audit.title,
      displayValue: audit.displayValue ?? "",
      score: audit.score,
      savingsMs: ms,
      savingsBytes: bytes,
      items: namedItems(audit.details, 5),
    });
  }
  return {
    ok: problems.length === 0,
    problems,
    finalUrl: final.href,
    documentStatus: main?.statusCode ?? null,
    benchmarkIndex: lhr.environment?.benchmarkIndex ?? null,
    userAgent: lhr.environment?.networkUserAgent ?? "",
    warnings: lhr.runWarnings ?? [],
    metrics: {
      score: (lhr.categories.performance.score ?? 0) * 100,
      lcpMs: value("largest-contentful-paint"),
      fcpMs: value("first-contentful-paint"),
      tbtMs: value("total-blocking-time"),
      cls: value("cumulative-layout-shift"),
      speedIndexMs: value("speed-index"),
      jsKB:
        requests
          .filter((r) => r.resourceType === "Script")
          .reduce((sum, r) => sum + (r.transferSize ?? 0), 0) / 1024,
    },
    diagnostics,
  };
}

async function measurePage(spec) {
  const entry = { label: spec.label, url: spec.url, presets: {} };
  results.pages.push(entry);
  for (const [preset, config] of Object.entries(PRESETS)) {
    entry.presets[preset] = [];
    for (let i = 1; i <= RUNS; i++) {
      await onlyBlankTab();
      const started = Date.now();
      let run;
      try {
        const result = await lighthouse(
          spec.url,
          {
            port,
            output: "json",
            logLevel: "error",
            onlyCategories: ["performance"],
            maxWaitForLoad: MAX_WAIT_FOR_LOAD,
          },
          config,
        );
        run = readRun(result.lhr, spec);
      } catch (error) {
        run = {
          ok: false,
          problems: [`Lighthouse çöktü: ${String(error.message).slice(0, 200)}`],
          metrics: {},
          diagnostics: [],
        };
      }
      run.seconds = Math.round((Date.now() - started) / 1000);
      entry.presets[preset].push(run);
      if (run.benchmarkIndex) results.benchmarkIndex.push(run.benchmarkIndex);
      if (run.userAgent && !results.userAgentNote.includes(preset))
        results.userAgentNote += `${preset}: ${run.userAgent}; `;
      if (!run.ok)
        results.failures.push(`${spec.label} ${preset} #${i}: ${run.problems.join(", ")}`);
      log(
        `${spec.label} ${preset} #${i}: ${run.ok ? `skor ${run.metrics.score}` : run.problems.join(", ")} (${run.seconds}s)`,
      );
    }
  }
}

async function signIn(account) {
  const page = await browser.newPage();
  try {
    await page.goto(`${APP}/sign-in?lang=tr`, { waitUntil: "networkidle2" });
    // Email-first screen shows a link to the password form; the older screen shows the form itself.
    const field = 'input[placeholder="Parola"]';
    if (!(await page.$(field))) await page.locator("::-p-text(Bunun yerine)").click();
    await page.locator('input[placeholder="E-posta adresiniz"]').fill(account.email);
    await page.locator(field).fill(account.password);
    const answered = page.waitForResponse((r) => r.url().includes("/api/auth/sign-in/email"));
    await page.locator("::-p-text(Oturum aç)").click();
    const status = (await answered).status();
    if (status !== 200) throw new Error(`oturum açma yanıtı ${status}`);
    await page.waitForFunction(() => /^\/app/.test(location.pathname), { timeout: 45_000 });
    const names = (await browser.cookies()).map((c) => c.name);
    log(`oturum açıldı, çerez adları: ${names.join(", ")}`);
  } finally {
    await page.close();
  }
}

/** The first bot of the account, which is the chat the sidebar lists first. */
async function firstChatPath() {
  const page = await browser.newPage();
  try {
    let bootstrap = null;
    page.on("response", async (r) => {
      if (r.url().endsWith("/rpc/bootstrap")) bootstrap = await r.json().catch(() => null);
    });
    await page.goto(`${APP}/app`, { waitUntil: "load" });
    await page
      // Rendered text only: textContent would also count the page's script and style contents.
      // biome-ignore lint/performance/useDomNodeTextContent: see above
      .waitForFunction(() => document.body.innerText.length > 20, { timeout: 30_000 })
      .catch(() => undefined);
    for (let i = 0; i < 20 && !bootstrap; i++) await new Promise((r) => setTimeout(r, 500));
    const id = bootstrap?.json?.bots?.[0]?.id;
    return typeof id === "string" ? `/app/${id}` : null;
  } finally {
    await page.close();
  }
}

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `loads` cold loads of one page, every /rpc/ call timed from CDP Network events. */
async function rpcPass(label, url, finalPath, loads) {
  const entry = { label, url, loads, calls: [], streams: [], documents: [], problems: [] };
  results.rpc.push(entry);
  for (let i = 1; i <= loads; i++) {
    const page = await browser.newPage();
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable");
    await cdp.send("Network.clearBrowserCache");
    const requests = new Map();
    let lastActivity = Date.now();
    cdp.on("Network.requestWillBeSent", (e) => {
      lastActivity = Date.now();
      requests.set(e.requestId, { url: e.request.url, type: e.type, start: e.timestamp });
    });
    cdp.on("Network.responseReceived", (e) => {
      const r = requests.get(e.requestId);
      if (r) Object.assign(r, { status: e.response.status, timing: e.response.timing });
    });
    cdp.on("Network.loadingFinished", (e) => {
      lastActivity = Date.now();
      const r = requests.get(e.requestId);
      if (r) r.end = e.timestamp;
    });
    try {
      await page.goto(url, { waitUntil: "load" });
      // The window ends when nothing has started or finished for 3 s (at most 20 s): a call still open then is a stream.
      const deadline = Date.now() + 20_000;
      while (Date.now() - lastActivity < 3000 && Date.now() < deadline) await settle(250);
      const finalUrl = new URL(page.url());
      const doc = [...requests.values()].find((r) => r.type === "Document");
      if (doc?.status !== 200) entry.problems.push(`#${i} belge durumu ${doc?.status ?? "yok"}`);
      if (!finalPath.test(finalUrl.pathname) || /\/sign-in/.test(finalUrl.pathname))
        entry.problems.push(`#${i} beklenmeyen son adres ${finalUrl.pathname}`);
      const ttfb = (r) =>
        r.timing ? (r.timing.requestTime - r.start) * 1000 + r.timing.receiveHeadersStart : null;
      if (doc?.timing) entry.documents.push({ ttfbMs: ttfb(doc) });
      for (const r of requests.values()) {
        const path = new URL(r.url).pathname;
        if (!path.startsWith("/rpc/") || !r.timing) continue;
        const procedure = path.slice("/rpc/".length);
        if (r.end === undefined)
          entry.streams.push({ procedure, ttfbMs: ttfb(r), status: r.status });
        else
          entry.calls.push({
            procedure,
            status: r.status,
            durationMs: (r.end - r.start) * 1000,
            ttfbMs: ttfb(r),
          });
      }
      log(`RPC ${label} #${i}: ${entry.calls.length} çağrı birikti`);
    } catch (error) {
      entry.problems.push(`#${i} ${String(error.message).slice(0, 200)}`);
    } finally {
      await page.close();
    }
  }
  const bad = entry.calls.filter((c) => c.status !== 200).length;
  if (bad) entry.problems.push(`${bad} RPC çağrısı 200 dışı döndü`);
  for (const problem of entry.problems) results.failures.push(`RPC ${label}: ${problem}`);
}

// 1. Signed-out pages, before any session exists (the sign-in page redirects a signed-in browser).
await measurePage({ label: "Site /", url: `${SITE}/`, finalPath: /^\/$/ });
await measurePage({ label: "Site /tr/", url: `${SITE}/tr/`, finalPath: /^\/tr\/?$/ });
await measurePage({
  label: "Uygulama oturum açma",
  url: `${APP}/sign-in`,
  finalPath: /^\/sign-in$/,
});

// 2. One sign-in, then the signed-in pages on that session.
let account = null;
try {
  account = ACCOUNT_FILE ? JSON.parse(readFileSync(ACCOUNT_FILE, "utf8")) : null;
} catch {
  account = null;
}
const notMeasured = (label, why) => {
  results.pages.push({ label, skipped: why, presets: {} });
  results.rpc.push({ label, skipped: why });
};
if (!account?.email || !account?.password) {
  notMeasured("Uygulama /app", "deneme hesabı dosyası yok ya da bozuk");
  notMeasured("Uygulama sohbet sayfası", "deneme hesabı dosyası yok ya da bozuk");
  results.failures.push("deneme hesabı dosyası yok ya da bozuk");
} else {
  try {
    await signIn(account);
    await measurePage({
      label: "Uygulama /app",
      url: `${APP}/app`,
      finalPath: /^\/app(\/|$)/,
      signedIn: true,
    });
    const chat = await firstChatPath();
    if (chat) {
      await measurePage({
        label: "Uygulama sohbet sayfası",
        url: `${APP}${chat}`,
        finalPath: /^\/app\/[^/]+/,
        signedIn: true,
      });
    } else notMeasured("Uygulama sohbet sayfası", "hesapta sohbet yok");
    await onlyBlankTab();
    await rpcPass("Uygulama /app", `${APP}/app`, /^\/app(\/|$)/, RUNS);
    if (chat) await rpcPass("Uygulama sohbet sayfası", `${APP}${chat}`, /^\/app\/[^/]+/, RUNS);
  } catch (error) {
    results.failures.push(`oturum açma: ${String(error.message).slice(0, 200)}`);
  }
}

await finish(
  results.failures.length
    ? `HIZ: FAIL (${results.failures.length} sorun, ilki: ${results.failures[0]})`
    : "HIZ: OK",
);
