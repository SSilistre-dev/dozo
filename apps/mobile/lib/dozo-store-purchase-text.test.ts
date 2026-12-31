import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Runs on the branded tree. The App Store build sells nothing (App Review 3.1.1), so wording about
// buying a plan, credits or a price may exist in the app's source only where it is shown to
// someone who can buy, or says a fact without pointing at a purchase. Every file that has such
// wording is listed here with the reason; a new file with it fails until it is gated and listed.

const PURCHASE_WORDS =
  /\b(upgrade|subscribe|subscription|billing|credits?|plans?|pric(?:e|ing)|premium|trial|renew|payment|checkout|purchase|invoice|wallet|free months?|paid)\b|\$\d/i;
// Messages, and quoted text with a space (a path or an id such as "billing/status" is not wording).
const STRING = /\b(?:t|msg)`[^`]*`|"[^"\n ]* [^"\n]*"|'[^'\n ]* [^'\n]*'/g;
const SOURCE_DIRS = ["app", "components", "lib"];

type Entry = { file: string; why: string; guard?: { file: string; token: string } };

const GATED_SCREEN = (file: string): Entry => ({
  file,
  why: "a purchase screen: DozoStoreGate lands a link to it on the chats",
  guard: { file, token: "DozoStoreGate" },
});

const ALLOWED: Entry[] = [
  GATED_SCREEN("app/paywall.tsx"),
  GATED_SCREEN("app/(settings)/billing.tsx"),
  GATED_SCREEN("app/(settings)/wallet.tsx"),
  {
    file: "components/cards/TrialUpgradeCard.tsx",
    why: "the inline trial purchase card is not mounted in store builds",
    guard: {
      file: "components/thread/message-bubble.tsx",
      token: "const trialUpgradeBlocks = storeBuild ? [] : message.blocks.filter(",
    },
  },
  {
    file: "lib/billing/store-purchase.ts",
    why: "the missing Google Play subscription error is behind the immediate charge guard",
    guard: {
      file: "lib/billing/store-purchase.ts",
      token: 'if (storeBuild || Platform.OS !== "android" || !offer.offerToken) return null;',
    },
  },
  {
    file: "app/(settings)/_layout.tsx",
    why: "titles of the Billing and Wallet screens, which are gated",
    guard: { file: "app/(settings)/billing.tsx", token: "DozoStoreGate" },
  },
  {
    file: "components/dozo-past-due-line.tsx",
    why: "the past-due line and its Manage billing button",
    guard: { file: "components/dozo-past-due-line.tsx", token: "storeBuild" },
  },
  {
    file: "app/computer.tsx",
    why: "the Upgrade button on a computer that ran out of hours",
    guard: { file: "app/computer.tsx", token: "!storeBuild" },
  },
  {
    file: "lib/dozo-size-limit.ts",
    why: "the size alert's Upgrade button",
    guard: { file: "lib/dozo-size-limit.ts", token: "store" },
  },
  {
    file: "lib/cards/run-error-presentation.ts",
    why: "the hours actions Start plan now, Renew plan and Upgrade, dropped by storeComputerHoursOut",
    guard: {
      file: "components/thread/thread-run-error.ts",
      token: "storeComputerHoursOut(computerHoursOutCopy(",
    },
  },
  {
    file: "app/invite.tsx",
    why: "the invite gift, which the store build never remembers",
    guard: { file: "lib/billing/access-gate.tsx", token: "!storeBuild" },
  },
  {
    file: "lib/billing/access-gate.tsx",
    why: "a failed billing read, which the store build never makes",
    guard: { file: "lib/billing/access-gate.tsx", token: "!storeBuild" },
  },
  { file: "app/(settings)/account.tsx", why: "balances only: credits and media left, no purchase" },
  { file: "components/vault/vault-item-editor.tsx", why: "the vault's billing address field" },
  { file: "components/vault/vault-item-sheet.tsx", why: "the vault's billing address field" },
  {
    file: "app/(settings)/model-connection.tsx",
    why: "a model provider's own subscription sign-in",
  },
  {
    file: "components/models/starter-credit-recovery-button.tsx",
    why: "trying the free starter credits after a failed model connection, no purchase",
  },
  {
    file: "lib/auth/use-subscription-sign-in.ts",
    why: "a model provider's own subscription sign-in",
  },
  {
    file: "app/(settings)/organization/index.tsx",
    why: "deleting an organization with an App Store subscription, which Dozo never sold: a fact, no purchase",
  },
  {
    file: "components/settings/account-deletion.tsx",
    why: "deleting an account with an App Store subscription, which Dozo never sold: a fact, no purchase",
  },
  { file: "lib/billing/store-cancel.ts", why: "the name of the read behind those two, no wording" },
  { file: "app/(settings)/organization/members.tsx", why: "a member's spending cap, no purchase" },
  { file: "components/inbox/onboarding-checklist.tsx", why: "credits a step gives, no purchase" },
  { file: "components/thread/thread-cart.ts", why: "a cart of shop items, no plan or credits" },
  {
    file: "lib/dozo-deny-only-note.ts",
    why: "a bot's payment on an approval card only its member allows, no plan or credits",
  },
  { file: "lib/thread/thread-voice.ts", why: "code that reads a voice call's `plan`, no wording" },
  { file: "lib/api/api-live.ts", why: "a timeout of the live event stream" },
  {
    file: "app/(settings)/signup-survey.tsx",
    why: "the walkthrough's model slide: a provider's own subscription, and AI credits only outside the store build",
    guard: { file: "app/(settings)/signup-survey.tsx", token: "storeBuild" },
  },
];

const root = new URL("..", import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.test-support\./.test(entry.name)
      ? [path]
      : [];
  });
}

function purchaseWording(file: string): string[] {
  const text = readFileSync(join(root, file), "utf8");
  return (text.match(STRING) ?? []).filter((s) => PURCHASE_WORDS.test(s));
}

describe("purchase wording in the mobile source", () => {
  const withWording = SOURCE_DIRS.flatMap(sources).filter(
    (file) => purchaseWording(file).length > 0,
  );

  it("sits only in files listed with a reason", () => {
    const listed = new Set(ALLOWED.map((entry) => entry.file));
    expect(withWording.filter((file) => !listed.has(file))).toEqual([]);
  });

  it("is listed only for a file that still has it", () => {
    expect(
      ALLOWED.map((entry) => entry.file).filter((file) => !withWording.includes(file)),
    ).toEqual([]);
  });

  it.each(ALLOWED.filter((entry) => entry.guard))("$file keeps its store gate", ({ guard }) => {
    expect(readFileSync(join(root, guard!.file), "utf8")).toContain(guard!.token);
  });
});
