import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { dozoOffersExtraChats } from "@rakazo/contracts";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@rakazo/ui-web";
import { Check, ChevronDown, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { PageLoading } from "../../components/PageLoading";
import { dozoChatOf, dozoExtraChatOpen } from "../../lib/dozo-open-chat";
import {
  dozoChatAddress,
  useDozoBotChats,
  useDozoChatRedirect,
  useNewChat,
} from "./dozo-bot-chats-data";
import { DozoChatContextItems } from "./dozo-chat-context";

/**
 * A bot's extra chats. The bot's main chat stays `/app/<bot>`; an extra chat is
 * `/app/<bot>?chat=<id>`, so a refresh keeps it and every way into the main chat still lands there.
 * The shell is remounted when the chat changes (`dozo-shell`), so each of its hooks sees one chat
 * from start to end; the requests that act on the open chat take its id from the client the shell
 * makes (`dozoChatRpc`).
 */

export {
  dozoAlertRoute,
  dozoBotChatsChanged,
  dozoChatInput,
  dozoChatRpc,
  dozoChatTarget,
  dozoIsOpenChat,
  dozoMeetingDestination,
  useDozoChatRedirect,
  useDozoOpenChat,
  useListKey,
} from "./dozo-bot-chats-data";
export { DozoBotChatRows, DozoNewChatItem } from "./dozo-bot-chats-rows";
export { dozoChatOf, dozoExtraChatOpen };

/**
 * The shell at an address naming an extra chat: opened once the chat list says it is one of the
 * bot's open chats, and the bot's main chat otherwise. Only such an address reads the list here.
 */
export function DozoChatAddress({ chatId, children }: { chatId: string; children: ReactNode }) {
  const to = useDozoChatRedirect(chatId);
  if (to) return <Navigate to={to} replace />;
  return to === undefined ? <PageLoading /> : children;
}

/**
 * Next to the chat header's name: the bot's chats and New chat. With an extra chat open it shows
 * that chat's name, so the header says which chat this is. A private bot has no New chat.
 */
export function DozoChatSwitcher({ bot }: { bot: Pick<Bot, "id" | "name" | "conversationMode"> }) {
  const { id: botId, name: botName } = bot;
  const { t } = useLingui();
  const navigate = useNavigate();
  const chats = useDozoBotChats().filter((chat) => chat.botId === botId && !chat.archivedAt);
  const open = dozoChatOf(botId).chatId;
  const current = chats.find((chat) => chat.id === open);
  const create = useNewChat(botId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="floating"
            data-testid="dozo-chat-switcher"
            aria-label={current ? undefined : t`Chats`}
            className={`app-no-drag h-auto min-w-0 gap-1 py-1.5 ${current ? "ps-3 pe-2" : "px-2"}`}
          />
        }
      >
        {current ? (
          <span className="block max-w-[14rem] truncate text-body font-medium" dir="auto">
            {current.name}
          </span>
        ) : null}
        <ChevronDown strokeWidth={1.7} className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="min-w-[200px]">
        <DropdownMenuItem onClick={() => navigate(`/app/${botId}`)}>
          <span className="truncate" dir="auto">
            {botName}
          </span>
          {open ? null : <Check className="ms-auto" />}
        </DropdownMenuItem>
        {chats.map((chat) => (
          <DropdownMenuItem key={chat.id} onClick={() => navigate(dozoChatAddress(botId, chat.id))}>
            <span className="truncate" dir="auto">
              {chat.name}
            </span>
            {chat.id === open ? <Check className="ms-auto" /> : null}
          </DropdownMenuItem>
        ))}
        {dozoOffersExtraChats(bot) ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={create.pending} onClick={() => create.run(undefined)}>
              <Plus />
              {t`New chat`}
            </DropdownMenuItem>
          </>
        ) : null}
        <DozoChatContextItems botId={botId} chatId={open} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
