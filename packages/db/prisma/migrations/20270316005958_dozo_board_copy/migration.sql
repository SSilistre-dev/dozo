-- During an upgrade the old worker can still edit tickets after the new worker has copied
-- them. Tie the copy to a revision of the source, including changes to comments.
CREATE FUNCTION dozo_track_ticket_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- ON DELETE SET NULL must not reimport an otherwise unchanged ticket after a bot
  -- is gone. Clearing an assignment while the bot is still present is a real edit.
  IF ROW(NEW."boardId", NEW.number, NEW.title, NEW.description, NEW.status, NEW.priority, NEW."archivedAt")
       IS DISTINCT FROM
     ROW(OLD."boardId", OLD.number, OLD.title, OLD.description, OLD.status, OLD.priority, OLD."archivedAt")
     OR (NEW."assigneeBotId" IS DISTINCT FROM OLD."assigneeBotId"
         AND (NEW."assigneeBotId" IS NOT NULL OR EXISTS (SELECT 1 FROM bots WHERE id = OLD."assigneeBotId"))) THEN
    NEW."dozoRevision" := OLD."dozoRevision" + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION dozo_track_ticket_comment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    UPDATE tickets SET "dozoRevision" = "dozoRevision" + 1 WHERE id = OLD."ticketId";
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW."ticketId" <> OLD."ticketId") THEN
    UPDATE tickets SET "dozoRevision" = "dozoRevision" + 1 WHERE id = NEW."ticketId";
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION dozo_track_ticket_prefix() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE tickets SET "dozoRevision" = "dozoRevision" + 1 WHERE "boardId" = NEW.id;
  RETURN NULL;
END;
$$;

DO $$
BEGIN
  IF to_regclass('tickets') IS NULL THEN RETURN; END IF;
  ALTER TABLE tickets
    ADD COLUMN "dozoRevision" bigint NOT NULL DEFAULT 0,
    ADD COLUMN "dozoCopied" bigint NOT NULL DEFAULT -1,
    ADD COLUMN "dozoRecordId" text,
    ADD COLUMN "dozoRecordTime" timestamp(3);
  CREATE TRIGGER dozo_track_ticket_change
    BEFORE UPDATE OF "boardId", number, title, description, status, priority, "assigneeBotId", "archivedAt" ON tickets
    FOR EACH ROW EXECUTE FUNCTION dozo_track_ticket_change();
  CREATE TRIGGER dozo_track_ticket_comment
    AFTER INSERT OR UPDATE OF body, "ticketId" OR DELETE ON ticket_comments
    FOR EACH ROW EXECUTE FUNCTION dozo_track_ticket_comment();
  CREATE TRIGGER dozo_track_ticket_prefix
    AFTER UPDATE OF "ticketPrefix" ON boards
    FOR EACH ROW WHEN (OLD."ticketPrefix" IS DISTINCT FROM NEW."ticketPrefix")
    EXECUTE FUNCTION dozo_track_ticket_prefix();
END;
$$;
