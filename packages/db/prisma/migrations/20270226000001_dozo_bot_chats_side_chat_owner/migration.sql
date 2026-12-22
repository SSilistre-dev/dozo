-- Upstream's side chats (20270226000000_side_chats) dropped threads_owner_chk and re-added it as
-- "exactly one of botId, groupId, externalConversationId, helperBotId, memberBotId,
-- sideChatOfMessageId" (NOT VALID, which still refuses every new or updated row). A bot's extra
-- chat (20270113120000_dozo_bot_chats) has none of the six set, so writing to one fails until this
-- re-relaxes the check to "at most one". The fork's owner triggers count the new column too, so a
-- side chat reads as an owned thread (its message's) instead of an ownerless one they would refuse.
-- Works with the previous release: it never writes the new column. Every statement can run again.

-- One statement, so the table is never without the check. NOT VALID adds it without a scan: every
-- row already holds it, as the check validated before upstream's was the same without the new column.
ALTER TABLE "threads"
  DROP CONSTRAINT "threads_owner_chk",
  ADD CONSTRAINT "threads_owner_chk" CHECK (
    num_nonnulls("botId", "groupId", "externalConversationId", "helperBotId", "memberBotId", "sideChatOfMessageId") <= 1
  ) NOT VALID;

-- Refuse an ownerless thread that has no extra-chat row; the side chat's message is an owner now.
CREATE OR REPLACE FUNCTION dozo_threads_owner_check() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.threads t WHERE t.id = NEW.id
      AND num_nonnulls(t."botId", t."groupId", t."externalConversationId", t."helperBotId", t."memberBotId", t."sideChatOfMessageId") = 0)
    AND NOT EXISTS (SELECT 1 FROM public.dozo_bot_chats c WHERE c."threadId" = NEW.id) THEN
    RAISE EXCEPTION 'new row for relation "threads" violates check constraint "threads_owner_chk"'
      USING ERRCODE = 'check_violation', TABLE = 'threads', CONSTRAINT = 'threads_owner_chk';
  END IF;
  RETURN NULL;
END
$$;

-- A row agrees with its bot and its thread, whose other owners are none, a side chat's message included.
CREATE OR REPLACE FUNCTION dozo_bot_chats_consistent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bots b WHERE b.id = NEW."botId" AND b."spaceId" = NEW."spaceId")
    OR NOT EXISTS (SELECT 1 FROM public.threads t WHERE t.id = NEW."threadId"
      AND t."spaceId" = NEW."spaceId"
      AND num_nonnulls(t."botId", t."groupId", t."externalConversationId", t."helperBotId", t."memberBotId", t."sideChatOfMessageId") = 0) THEN
    RAISE EXCEPTION 'a bot chat must share its bot''s Space and own a thread of that Space with no other owner'
      USING ERRCODE = 'check_violation', TABLE = 'dozo_bot_chats';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS dozo_threads_owner ON "threads";
CREATE CONSTRAINT TRIGGER dozo_threads_owner
  AFTER INSERT OR UPDATE OF "botId", "groupId", "externalConversationId", "helperBotId", "memberBotId", "sideChatOfMessageId"
  ON "threads" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (num_nonnulls(NEW."botId", NEW."groupId", NEW."externalConversationId", NEW."helperBotId", NEW."memberBotId", NEW."sideChatOfMessageId") = 0)
  EXECUTE FUNCTION dozo_threads_owner_check();

-- A thread that takes an owner while it is a bot chat is refused. The owners are counted here only,
-- so its function (20270116000006_dozo_bot_chats_member_owner) stays as it is.
DROP TRIGGER IF EXISTS dozo_threads_chat_keeps_no_owner ON "threads";
CREATE TRIGGER dozo_threads_chat_keeps_no_owner
  AFTER UPDATE OF "botId", "groupId", "externalConversationId", "helperBotId", "memberBotId", "sideChatOfMessageId" ON "threads"
  FOR EACH ROW
  WHEN (num_nonnulls(OLD."botId", OLD."groupId", OLD."externalConversationId", OLD."helperBotId", OLD."memberBotId", OLD."sideChatOfMessageId") = 0
    AND num_nonnulls(NEW."botId", NEW."groupId", NEW."externalConversationId", NEW."helperBotId", NEW."memberBotId", NEW."sideChatOfMessageId") > 0)
  EXECUTE FUNCTION dozo_threads_chat_keeps_no_owner();
