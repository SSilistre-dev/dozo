// knip's own defaults plus the entry points it cannot see, for `make olcum`'s deadCode measure.
// Nothing is ignored or left out: every file is still scanned, and only files something really
// starts are added as entries.
import { readFileSync } from "node:fs";

// knip's default entry for every workspace (ConfigurationChief.js); an `entry` replaces it, so it
// is repeated here.
const EXTENSIONS = "js,mjs,cjs,jsx,ts,tsx,mts,cts";
const DEFAULT_ENTRY = [
  `{index,cli,main}.{${EXTENSIONS}}!`,
  `src/{index,cli,main}.{${EXTENSIONS}}!`,
];

// dozo/ files started from a shell script, a Makefile target, an HTML page or by hand.
const FORK_SCRIPTS = [
  "dozo/brand/apply.mjs", // dozo/docker/build.sh, gate.sh
  "dozo/brand/check.mjs", // dozo/docker/build.sh, gate.sh
  "dozo/brand/assets/render.mjs", // dozo/brand/assets/build.sh
  "dozo/metrics/collect.mjs", // dozo/metrics/collect.sh
  "dozo/metrics/report.mjs", // dozo/metrics/olcum.sh
  "dozo/metrics/tr-server-messages.mjs", // run by hand (dozo/metrics/README.md)
  "dozo/metrics/hiz/measure.mjs", // dozo/metrics/hiz/run.sh (imports report.mjs and stats.mjs)
  "dozo/e2e/playwright.config.ts", // dozo/e2e/run.sh (npx playwright test)
  "dozo/e2e/auth.setup.ts", // the setup project of playwright.config.ts
  "dozo/e2e/coverage-reporter.ts", // a reporter of playwright.config.ts
  "dozo/landing/landing.js", // <script> of dozo/landing/*.html
  "dozo/landing/theme.js", // <script> of dozo/landing/*.html
  "dozo/docker/web-budget.mjs", // dozo/docker/gate.sh
  "dozo/server-bundle/fake-model.mjs", // dozo/server-bundle/smoke.sh
  "dozo/server-bundle/smoke-client.mjs", // dozo/server-bundle/smoke.sh
  "dozo/desktop/tests/fake_issuer.mjs", // dozo/desktop/tests/stack_e2e*.sh
  "dozo/desktop/tests/relay_phone.mts", // dozo/desktop/tests/stack_e2e*.sh
  "dozo/desktop/ui/agent.js", // <script> of the page with the same name
  "dozo/desktop/ui/backup.js", // <script> of the page with the same name
  "dozo/desktop/ui/confirm.js", // <script> of the page with the same name
  "dozo/desktop/ui/fill.js", // <script> of the page with the same name
  "dozo/desktop/ui/phone.js", // <script> of the page with the same name
  "dozo/desktop/ui/prefs.js", // <script> of the page with the same name
  "dozo/e2e/canli/playwright.config.ts", // dozo/e2e/canli.sh (npx playwright test)
  "dozo/e2e/canli/cleanup.ts", // globalTeardown of that config
  "dozo/e2e/canli/report.ts", // a reporter of that config
  "dozo/e2e/hosted-login/e2e.mjs", // dozo/e2e/hosted-login/run.sh
  "dozo/mobile/android/pair-e2e.mts", // dozo/mobile/android/e2e.sh
  "dozo/mobile/android/release-gradle.mjs", // .github/workflows/dozo-mobile-android.yml
  "dozo/relay/worker/vitest.config.ts", // `npm test` of dozo/relay/worker/package.json
  "scripts/checks/ratchets/dozo-*.mjs", // loaded by name by scripts/checks/ratchets.mjs, which reads their exports
  "dozo/desktop/ui/local.js", // <script> of dozo/desktop/ui/index.html
];

// Fork files inside a workspace that a script starts, by workspace.
const FORK_WORKSPACE_SCRIPTS = {
  "apps/mobile": ["plugins/dozo-without-location-services.js"], // an Expo config plugin the brand rules list; its test requires the export
  "packages/testkit": ["src/cli/dozo-token-kiyas.ts"], // dozo/metrics/token-kiyas.sh
};

// The workspaces of pnpm-workspace.yaml that hold dozo-* files.
const WORKSPACES = [
  "apps/api",
  "apps/mobile",
  "apps/web",
  "infra/sandboxes/supervisor",
  "packages/adapter-kit",
  "packages/adapters",
  "packages/auth",
  "packages/chat-ui",
  "packages/contracts",
  "packages/core",
  "packages/db",
  "packages/i18n",
  "packages/logging",
  "packages/testkit",
  "packages/ui-tokens",
  "packages/ui-web",
];

// A file an anchored rule of dozo/brand/brand.json requires is imported by that rule's replace
// text, which only the branded staged tree carries: an entry point of the unbranded tree.
function brandRequires() {
  const brand = JSON.parse(readFileSync(new URL("../brand/brand.json", import.meta.url), "utf8"));
  return brand.anchored.flatMap((rule) => rule.requires ?? []);
}

export default function config() {
  const required = brandRequires().filter((file) => /\.[cm]?[jt]sx?$/.test(file));
  const workspaces = { ".": { entry: [...DEFAULT_ENTRY, ...FORK_SCRIPTS] } };
  for (const workspace of WORKSPACES) {
    const own = required
      .filter((file) => file.startsWith(`${workspace}/`))
      .map((file) => file.slice(workspace.length + 1));
    own.push(...(FORK_WORKSPACE_SCRIPTS[workspace] ?? []));
    if (own.length) workspaces[workspace] = { entry: [...DEFAULT_ENTRY, ...own] };
  }
  const placed = Object.keys(workspaces).flatMap((ws) => (ws === "." ? [] : [ws]));
  const stray = required.filter((file) => !placed.some((ws) => file.startsWith(`${ws}/`)));
  if (stray.length) throw new Error(`knip.config.mjs: no workspace for ${stray.join(", ")}`);
  return { workspaces };
}
