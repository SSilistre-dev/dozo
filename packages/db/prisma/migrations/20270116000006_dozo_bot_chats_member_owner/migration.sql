-- Upstream's private per-member bot chats (20270116000000_private_per_member_bot_chats) dropped
-- threads_owner_chk and re-added it as "exactly one of botId, groupId, externalConversationId,
-- helperBotId, memberBotId" (NOT VALID), and 20270116000007_threads_owner_chk_member_validate
-- validates it. A bot's extra chat (20270113120000_dozo_bot_chats) has none of the five set, so
-- the strict check would fail the validate on live extra chats. This re-relaxes the check to "at
-- most one" (NOT VALID: the validating migration that follows scans this definition), and redefines
-- the fork's owner triggers to count the new memberBotId column, so a member's private chat reads
-- as an owned thread (its bot) instead of an ownerless one the triggers would refuse.
ALTER TABLE "threads" DROP CONSTRAINT "threads_owner_chk";
ALTER TABLE "threads" ADD CONSTRAINT "threads_owner_chk" CHECK (
  num_nonnulls("botId", "groupId", "externalConversationId", "helperBotId", "memberBotId") <= 1
) NOT VALID;

-- Refuse an ownerless thread that has no extra-chat row; memberBotId is an owner now.
CREATE OR REPLACE FUNCTION dozo_threads_owner_check() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.threads t WHERE t.id = NEW.id
      AND num_nonnulls(t."botId", t."groupId", t."externalConversationId", t."helperBotId", t."memberBotId") = 0)
    AND NOT EXISTS (SELECT 1 FROM public.dozo_bot_chats c WHERE c."threadId" = NEW.id) THEN
    RAISE EXCEPTION 'new row for relation "threads" violates check constraint "threads_owner_chk"'
      USING ERRCODE = 'check_violation', TABLE = 'threads', CONSTRAINT = 'threads_owner_chk';
  END IF;
  RETURN NULL;
END
$$;
DROP TRIGGER IF EXISTS dozo_threads_owner ON "threads";
CREATE CONSTRAINT TRIGGER dozo_threads_owner
  AFTER INSERT OR UPDATE OF "botId", "groupId", "externalConversationId", "helperBotId", "memberBotId"
  ON "threads" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (num_nonnulls(NEW."botId", NEW."groupId", NEW."externalConversationId", NEW."helperBotId", NEW."memberBotId") = 0)
  EXECUTE FUNCTION dozo_threads_owner_check();

-- A row agrees with its bot and its thread, whose other owners are none, memberBotId included.
CREATE OR REPLACE FUNCTION dozo_bot_chats_consistent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bots b WHERE b.id = NEW."botId" AND b."spaceId" = NEW."spaceId")
    OR NOT EXISTS (SELECT 1 FROM public.threads t WHERE t.id = NEW."threadId"
      AND t."spaceId" = NEW."spaceId"
      AND num_nonnulls(t."botId", t."groupId", t."externalConversationId", t."helperBotId", t."memberBotId") = 0) THEN
    RAISE EXCEPTION 'a bot chat must share its bot''s Space and own a thread of that Space with no other owner'
      USING ERRCODE = 'check_violation', TABLE = 'dozo_bot_chats';
  END IF;
  RETURN NEW;
END
$$;

-- A thread that takes an owner (memberBotId included) while it is a bot chat is refused.
CREATE OR REPLACE FUNCTION dozo_threads_chat_keeps_no_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.dozo_bot_chats c WHERE c."threadId" = NEW.id) THEN
    RAISE EXCEPTION 'new row for relation "threads" violates check constraint "threads_owner_chk"'
      USING ERRCODE = 'check_violation', TABLE = 'threads', CONSTRAINT = 'threads_owner_chk';
  END IF;
  RETURN NULL;
END
$$;
DROP TRIGGER IF EXISTS dozo_threads_chat_keeps_no_owner ON "threads";
CREATE TRIGGER dozo_threads_chat_keeps_no_owner
  AFTER UPDATE OF "botId", "groupId", "externalConversationId", "helperBotId", "memberBotId" ON "threads"
  FOR EACH ROW
  WHEN (num_nonnulls(OLD."botId", OLD."groupId", OLD."externalConversationId", OLD."helperBotId", OLD."memberBotId") = 0
    AND num_nonnulls(NEW."botId", NEW."groupId", NEW."externalConversationId", NEW."helperBotId", NEW."memberBotId") > 0)
  EXECUTE FUNCTION dozo_threads_chat_keeps_no_owner();
