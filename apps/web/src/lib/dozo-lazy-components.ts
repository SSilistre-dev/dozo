import { lazyComponent } from "./platform/preload-recovery";

// The fork's screens that are not needed to draw the first page: each loads when it is first shown,
// so the code the app starts with stays under its budget (scripts/checks/bundle-size.budgets.json).
// Anchored rules in dozo/brand/brand.json import these names where upstream's screens place them.
// Each one sits inside something the person opens (the bot panel, the computer window, the model
// settings, the avatar studio), or shows only when the server or a recording asks for it (a draft
// card, the capture overlay, the lines under the page, the pins, the seal of an allowed approval
// and the dragon of an empty chat). What the first page draws, and
// the small helpers it reads from these screens (`dozo-stream-changed.ts`), stay plain imports.
// Nothing shows while the code is on its way; `preloadDozoSurfaces` fetches them once the app is idle, so
// opening the panel right after the page has drawn is the only time anything moves. A chunk that
// cannot load leaves the panel's own "Could not load" line in its place, never the app.

const loadAvatarPanel = () => import("../pages/shell/dozo-avatar-generate-panel");
const loadCliAccounts = () => import("../pages/model-settings/dozo-cli-accounts");
const loadSiteSessions = () => import("../pages/shell/dozo-site-sessions");
const loadSkillsSection = () => import("../pages/shell/dozo-bot-skills-section");
const loadOwnComputerRow = () => import("../pages/shell/dozo-own-computer-row");
const loadOrganizationLibrary = () => import("../pages/dozo-organization-library-switch");
const loadBotBackups = () => import("../pages/shell/dozo-bot-backups");
const loadBotNotifyRow = () => import("../pages/shell/dozo-bot-notify-row");
const loadSkillDraftCard = () => import("../components/teach/dozo-skill-draft-card");
const loadTeachCaptureOverlay = () => import("../components/teach/dozo-teach-capture-overlay");
const loadAnnouncementLines = () => import("../components/dozo-announcement-lines");
const loadMessagePins = () => import("../pages/shell/dozo-message-pins");
const loadMessageExtensions = () => import("../pages/shell/dozo-message-extensions");
const loadApprovalSeal = () => import("../components/dozo-approval-seal");
const loadDragonAsleep = () => import("../components/dozo-dragon-asleep");

export const LazyDozoAvatarGeneratePanel = lazyComponent(() =>
  loadAvatarPanel().then((module) => module.DozoAvatarGeneratePanel),
);
export const LazyDozoCliAccounts = lazyComponent(() =>
  loadCliAccounts().then((module) => module.DozoCliAccounts),
);
export const LazySiteSessionsControl = lazyComponent(() =>
  loadSiteSessions().then((module) => module.SiteSessionsControl),
);
export const LazyDozoBotSkillsSection = lazyComponent(() =>
  loadSkillsSection().then((module) => module.DozoBotSkillsSection),
);
export const LazyOwnComputerRow = lazyComponent(() =>
  loadOwnComputerRow().then((module) => module.OwnComputerRow),
);
export const LazyDozoBotBackups = lazyComponent(() =>
  loadBotBackups().then((module) => module.DozoBotBackups),
);
export const LazyDozoBotNotifyRow = lazyComponent(() =>
  loadBotNotifyRow().then((module) => module.DozoBotNotifyRow),
);

export const LazySkillDraftCard = lazyComponent(() =>
  loadSkillDraftCard().then((module) => module.SkillDraftCard),
);
export const LazyTeachCaptureOverlay = lazyComponent(() =>
  loadTeachCaptureOverlay().then((module) => module.TeachCaptureOverlay),
);
export const LazyAnnouncementLines = lazyComponent(() =>
  loadAnnouncementLines().then((module) => module.DozoAnnouncementLines),
);
export const LazyPinMenuItem = lazyComponent(() =>
  loadMessagePins().then((module) => module.DozoPinMenuItem),
);
export const LazyMessageMenuItems = lazyComponent(() =>
  loadMessageExtensions().then((module) => module.DozoMessageMenuItems),
);
export const LazyPinnedMessages = lazyComponent(() =>
  loadMessagePins().then((module) => module.DozoPinnedMessages),
);
export const LazyApprovalSeal = lazyComponent(() =>
  loadApprovalSeal().then((module) => module.DozoApprovalSeal),
);
export const LazyDragonAsleep = lazyComponent(() =>
  loadDragonAsleep().then((module) => module.DozoDragonAsleep),
);

export const LazyOrganizationLibrarySwitch = lazyComponent(() =>
  loadOrganizationLibrary().then((module) => module.DozoOrganizationLibrarySwitch),
);
export const LazyLibraryBadge = lazyComponent(() =>
  loadOrganizationLibrary().then((module) => module.DozoLibraryBadge),
);
export const LazyHiddenLibrarySkills = lazyComponent(() =>
  loadOrganizationLibrary().then((module) => module.DozoHiddenLibrarySkills),
);

/** Fetches the code of every screen here; a failure shows when the screen is opened. */
export function preloadDozoSurfaces() {
  return Promise.all([
    loadAvatarPanel(),
    loadCliAccounts(),
    loadSiteSessions(),
    loadSkillsSection(),
    loadOwnComputerRow(),
    loadOrganizationLibrary(),
    loadBotBackups(),
    loadBotNotifyRow(),
    loadSkillDraftCard(),
    loadTeachCaptureOverlay(),
    loadAnnouncementLines(),
    loadMessagePins(),
    loadMessageExtensions(),
    loadApprovalSeal(),
    loadDragonAsleep(),
  ]);
}
