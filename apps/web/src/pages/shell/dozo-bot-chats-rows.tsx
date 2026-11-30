/** A bot's extra chats in the roster: the New chat item of its menu and the rows under it. */

import { useLingui } from "@lingui/react/macro";
import type { DozoBotChat } from "@rakazo/contracts";
import { chatSnoozed } from "@rakazo/core";
import { ContextMenu, ContextMenuItem, ContextMenuTrigger } from "@rakazo/ui-web";
import { Plus } from "lucide-react";
import { Suspense, useState } from "react";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { dozoChatOf } from "../../lib/dozo-open-chat";
import { lazyComponent } from "../../lib/platform/preload-recovery";
import { useEventListener } from "../../lib/use-event-listener";
import { dozoChatAddress, useDozoBotChats, useNewChat } from "./dozo-bot-chats-data";

/** New chat asked for from a bot row's menu, which closes before the chat is made. */
const newChatRequests = new EventTarget();

/** New chat at the top of a bot row's menu; the bot's chat rows make the chat and open it. */
export function DozoNewChatItem({ botId, onClose }: { botId: string; onClose: () => void }) {
  const { t } = useLingui();
  return (
    <ContextMenuItem
      onClick={() => {
        onClose();
        newChatRequests.dispatchEvent(new CustomEvent("new-chat", { detail: botId }));
      }}
    >
      <Plus />
      {t`New chat`}
    </ContextMenuItem>
  );
}

/**
 * The bot's extra chats under its roster row, only when it has some: a bot without any looks as
 * before. Snoozed ones leave the list until they wake, as chats do.
 */
export function DozoBotChatRows({
  botId,
  compact,
  mini,
  open,
}: {
  botId: string;
  compact: boolean;
  /** The collapsed sidebar lists no chats, but its row menu can still make one. */
  mini: boolean;
  open: (path: string) => void;
}) {
  const create = useNewChat(botId);
  useEventListener(newChatRequests, "new-chat", (event) => {
    if ((event as CustomEvent<string>).detail === botId) create.run(undefined);
  });
  const now = Date.now();
  const chats = useDozoBotChats().filter(
    (chat) => chat.botId === botId && !chat.archivedAt && !chatSnoozed(chat, now),
  );
  const current = dozoChatOf(botId).chatId;
  if (mini || chats.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 pt-0.5" data-dozo-bot-chats={botId}>
      {chats.map((chat) => (
        <DozoBotChatRow
          key={chat.id}
          chat={chat}
          selected={chat.id === current}
          compact={compact}
          onOpen={() => open(dozoChatAddress(botId, chat.id))}
        />
      ))}
    </div>
  );
}

// The menu a right click opens loads the first time one is asked for, with the export submenu.
const DozoBotChatMenu = lazyComponent(() =>
  import("./dozo-bot-chat-menu").then((module) => module.DozoBotChatMenu),
);
// The rename dialog loads the first time someone renames a chat, not with the sidebar.
const RenameChatDialog = lazyComponent(() =>
  import("./dozo-rename-chat-dialog").then((module) => module.RenameChatDialog),
);

function DozoBotChatRow({
  chat,
  selected,
  compact,
  onOpen,
}: {
  chat: DozoBotChat;
  selected: boolean;
  compact: boolean;
  onOpen: () => void;
}) {
  const { t } = useLingui();
  const [renaming, setRenaming] = useState(false);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<button type="button" />}
        data-dozo-bot-chat={chat.id}
        data-roster-unread={chat.unread ? "true" : undefined}
        aria-current={selected ? "page" : undefined}
        onClick={onOpen}
        onContextMenu={(event) => event.currentTarget.focus()}
        data-compact={compact ? "" : undefined}
        className="flex w-full items-center gap-2 text-start"
      >
        <span dir="auto" data-dozo-bot-chat-name className="min-w-0 flex-1 truncate">
          {chat.name}
        </span>
        {chat.unread ? (
          <>
            <span aria-hidden="true" data-roster-unread-dot className="shrink-0" />
            <span className="sr-only">{t` (unread)`}</span>
          </>
        ) : null}
      </ContextMenuTrigger>
      <ErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <DozoBotChatMenu chat={chat} selected={selected} onRename={() => setRenaming(true)} />
        </Suspense>
      </ErrorBoundary>
      {renaming ? (
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <RenameChatDialog chat={chat} onClose={() => setRenaming(false)} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </ContextMenu>
  );
}
