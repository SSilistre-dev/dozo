import type { ComponentProps, ReactNode } from "react";
import { Suspense } from "react";
import type { DozoApprovalSeal as LoadedDozoApprovalSeal } from "../components/dozo-approval-seal";
import { ErrorBoundary, SectionLoadFailed } from "../components/ErrorBoundary";
import type { SkillDraftCard as LoadedSkillDraftCard } from "../components/teach/dozo-skill-draft-card";
import type { TeachCaptureOverlay as LoadedTeachCaptureOverlay } from "../components/teach/dozo-teach-capture-overlay";
import type { DozoOrganizationLibrarySwitch as LoadedDozoOrganizationLibrarySwitch } from "../pages/dozo-organization-library-switch";
import type { DozoAvatarGeneratePanel as LoadedDozoAvatarGeneratePanel } from "../pages/shell/dozo-avatar-generate-panel";
import type { DozoBotBackups as LoadedDozoBotBackups } from "../pages/shell/dozo-bot-backups";
import type { DozoBotNotifyRow as LoadedDozoBotNotifyRow } from "../pages/shell/dozo-bot-notify-row";
import { DozoBotSettingsRows } from "../pages/shell/dozo-bot-extensions";
import type { DozoBotSkillsSection as LoadedDozoBotSkillsSection } from "../pages/shell/dozo-bot-skills-section";
import type {
  DozoPinMenuItem as LoadedDozoPinMenuItem,
  DozoPinnedMessages as LoadedDozoPinnedMessages,
} from "../pages/shell/dozo-message-pins";
import type { OwnComputerRow as LoadedOwnComputerRow } from "../pages/shell/dozo-own-computer-row";
import type { SiteSessionsControl as LoadedSiteSessionsControl } from "../pages/shell/dozo-site-sessions";
import {
  LazyAnnouncementLines,
  LazyApprovalSeal,
  LazyDozoAvatarGeneratePanel,
  LazyDozoBotBackups,
  LazyDozoBotNotifyRow,
  LazyDozoBotSkillsSection,
  LazyDozoCliAccounts,
  LazyDragonAsleep,
  LazyHiddenLibrarySkills,
  LazyLibraryBadge,
  LazyMessageMenuItems,
  LazyOrganizationLibrarySwitch,
  LazyOwnComputerRow,
  LazyPinMenuItem,
  LazyPinnedMessages,
  LazySiteSessionsControl,
  LazySkillDraftCard,
  LazyTeachCaptureOverlay,
} from "./dozo-lazy-components";

export { preloadDozoSurfaces } from "./dozo-lazy-components";

// The fork's screens that are not needed to draw the first page load when first shown; how they
// load is in dozo-lazy-components.ts. Anchored rules in dozo/brand/brand.json import these names
// where upstream's screens place them. A chunk that cannot load leaves the panel's own "Could not
// load" line in its place, never the app.

function Held({
  children,
  failed,
  placeholder = null,
}: {
  children: ReactNode;
  failed?: ReactNode;
  /** What stands where the screen will be, so the rows below it do not move when it arrives. */
  placeholder?: ReactNode;
}) {
  return (
    <ErrorBoundary fallback={failed === undefined ? <SectionLoadFailed /> : failed}>
      <Suspense fallback={placeholder}>{children}</Suspense>
    </ErrorBoundary>
  );
}

/** The avatar studio's Generate tab; its trigger stays in the studio, the form loads with it. */
export function DozoAvatarGeneratePanel(
  props: ComponentProps<typeof LoadedDozoAvatarGeneratePanel>,
) {
  return (
    <Held>
      <LazyDozoAvatarGeneratePanel {...props} />
    </Held>
  );
}

/** Drawn only where the server lists tools of its own computer; nothing otherwise, and on failure. */
export function DozoCliAccounts() {
  return (
    <Held failed={null}>
      <LazyDozoCliAccounts />
    </Held>
  );
}

export function SiteSessionsControl(props: ComponentProps<typeof LoadedSiteSessionsControl>) {
  return (
    <Held>
      <LazySiteSessionsControl {...props} />
    </Held>
  );
}

/** The room the skills section keeps beside the 24px gap above it, measured in the running app. */
const SKILLS_SECTION_ROOM = <div aria-hidden="true" data-dozo-skills-room className="h-6" />;

export function DozoBotSkillsSection(props: ComponentProps<typeof LoadedDozoBotSkillsSection>) {
  return (
    <Held placeholder={SKILLS_SECTION_ROOM}>
      <LazyDozoBotSkillsSection {...props} />
    </Held>
  );
}

/** Under a bot's Notifications switch while it is on: replies too, or only what needs its person. */
export function DozoBotNotifyRow(props: ComponentProps<typeof LoadedDozoBotNotifyRow>) {
  return (
    <Held failed={null}>
      <LazyDozoBotNotifyRow {...props} />
    </Held>
  );
}

export function OwnComputerRow(props: ComponentProps<typeof LoadedOwnComputerRow>) {
  return (
    <Held>
      <LazyOwnComputerRow {...props} />
    </Held>
  );
}

/** The Organization switch in a skill's editor, which the person has opened. */
export function DozoOrganizationLibrarySwitch(
  props: ComponentProps<typeof LoadedDozoOrganizationLibrarySwitch>,
) {
  return (
    <Held>
      <LazyOrganizationLibrarySwitch {...props} />
    </Held>
  );
}

/** The label on a skill that comes from the organization's library; nothing if its code fails. */
export function DozoLibraryBadge() {
  return (
    <Held failed={null}>
      <LazyLibraryBadge />
    </Held>
  );
}

/** The library skills this member turned off, under their skills; nothing if its code fails. */
export function DozoHiddenLibrarySkills() {
  return (
    <Held failed={null}>
      <LazyHiddenLibrarySkills />
    </Held>
  );
}

/**
 * Nothing while it loads, and nothing if it cannot: the bot keeps the runner's backups. The fork's
 * other bot settings rows follow (dozo-bot-extensions.tsx).
 */
export function DozoBotBackups(props: ComponentProps<typeof LoadedDozoBotBackups>) {
  return (
    <>
      <Held failed={null}>
        <LazyDozoBotBackups {...props} />
      </Held>
      <DozoBotSettingsRows botId={props.botId} spaceId={props.spaceId} />
    </>
  );
}

/** A taught skill's draft in the thread; the thread draws without it until a draft appears. */
export function SkillDraftCard(props: ComponentProps<typeof LoadedSkillDraftCard>) {
  return (
    <Held>
      <LazySkillDraftCard {...props} />
    </Held>
  );
}

/** Mounted only while a skill is being recorded, which is the only time it has anything to do. */
export function TeachCaptureOverlay(props: ComponentProps<typeof LoadedTeachCaptureOverlay>) {
  if (!props.enabled) return null;
  return (
    <Held>
      <LazyTeachCaptureOverlay {...props} />
    </Held>
  );
}

/** The failed-payment, verify-address and announcement lines; none shows while they load or fail. */
export function DozoAnnouncementLines() {
  return (
    <Held failed={null}>
      <LazyAnnouncementLines />
    </Held>
  );
}

/**
 * Pin or Unpin in a message's More menu, then the fork's other message items
 * (dozo-message-extensions.tsx); each joins the menu once its code is there.
 */
export function DozoPinMenuItem(props: ComponentProps<typeof LoadedDozoPinMenuItem>) {
  return (
    <>
      <Held failed={null}>
        <LazyPinMenuItem {...props} />
      </Held>
      <Held failed={null}>
        <LazyMessageMenuItems {...props} />
      </Held>
    </>
  );
}

/** The chat header's pin, drawn only while the chat has pinned messages. */
export function DozoPinnedMessages(props: ComponentProps<typeof LoadedDozoPinnedMessages>) {
  return (
    <Held failed={null}>
      <LazyPinnedMessages {...props} />
    </Held>
  );
}

/** The room the approval seal takes beside the answer, so the words do not move when it arrives. */
const SEAL_ROOM = <span aria-hidden="true" style={{ width: 32, height: 20, flex: "none" }} />;

/** The red seal on an allowed approval card (dozo-answered-mark.tsx); nothing if its code fails. */
export function DozoApprovalSeal(props: ComponentProps<typeof LoadedDozoApprovalSeal>) {
  return (
    <Held failed={null} placeholder={SEAL_ROOM}>
      <LazyApprovalSeal {...props} />
    </Held>
  );
}

/**
 * The sleeping dragon behind a chat that has loaded with no messages yet. Nothing while the chat's
 * snapshot is on its way (an empty list then says nothing about the chat), once it has a message,
 * while its code loads or if that fails; its code is not even fetched until it is needed.
 */
export function DozoEmptyDragon({ loaded, messages }: { loaded: boolean; messages: number }) {
  if (!loaded || messages > 0) return null;
  return (
    <Held failed={null}>
      <LazyDragonAsleep />
    </Held>
  );
}
