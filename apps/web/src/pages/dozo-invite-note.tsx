import { Trans } from "@lingui/react/macro";
import type { DozoInvitePreview } from "@rakazo/contracts";
import { DOZO_INVITE_PREVIEW_API_PREFIX } from "@rakazo/contracts";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";

const INVITE_PATH = /^\/invite\/([A-Za-z0-9_-]{1,200})$/;

/** The invite link's token when sign-in or sign-up will return to one. */
export function inviteToken(next: string | null): string | null {
  return next?.match(INVITE_PATH)?.[1] ?? null;
}

async function readInvite(token: string): Promise<DozoInvitePreview | null> {
  const response = await fetch(`${DOZO_INVITE_PREVIEW_API_PREFIX}${token}`, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  return response.ok ? ((await response.json()) as DozoInvitePreview) : null;
}

/**
 * Someone who opens an invite link signed out lands on sign-in, which returns to the invite
 * after sign-in or sign-up. While the link is open this says, under the page's title, which Space
 * it leads to and who sent it, as the signed-in invite page does; a link that opens nothing adds
 * no line. Upstream's AuthFrame draws the title on its own schedule, so the line is placed after
 * whichever title the page shows, as the dragon is (dozo-auth-dragon.tsx).
 */
export function DozoInviteNote() {
  const [params] = useSearchParams();
  const token = inviteToken(params.get("next"));
  const [invite, setInvite] = useState<DozoInvitePreview | null>(null);
  const [slot] = useState(() => {
    const line = document.createElement("p");
    line.className = "-mt-6 mb-9 text-balance text-center text-muted-foreground";
    line.dataset.dozoInvite = "";
    return line;
  });
  useEffect(() => {
    setInvite(null);
    if (!token) return;
    let active = true;
    readInvite(token).then(
      (preview) => {
        if (active) setInvite(preview);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [token]);
  useLayoutEffect(() => {
    if (!invite) return;
    const place = () => {
      const title = document.querySelector('[data-rakazo-surface="auth"] form h1');
      if (title && title.nextElementSibling !== slot) title.after(slot);
    };
    place();
    const observer = new MutationObserver(place);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      slot.remove();
    };
  }, [invite, slot]);
  if (!invite) return null;
  const { inviterName, spaceName } = invite;
  return createPortal(
    <Trans>
      {inviterName} invited you to {spaceName}
    </Trans>,
    slot,
  );
}
