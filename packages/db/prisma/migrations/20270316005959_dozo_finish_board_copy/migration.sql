-- deferred
-- The migration runner holds this and the upstream drop together while there are edits
-- to copy. Check again under the drop locks so a late commit cannot slip past the check.
DO $$
BEGIN
  IF to_regclass('tickets') IS NOT NULL THEN
    LOCK TABLE boards, tickets, ticket_comments IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM tickets WHERE "dozoCopied" <> "dozoRevision") THEN
      RAISE EXCEPTION 'Ticket changes still need to be copied. Start the updated worker before retrying.';
    END IF;
    DROP TABLE ticket_comments;
    DROP TABLE tickets;
    DROP TABLE boards;
  END IF;
  DROP FUNCTION IF EXISTS dozo_track_ticket_prefix();
  DROP FUNCTION IF EXISTS dozo_track_ticket_comment();
  DROP FUNCTION IF EXISTS dozo_track_ticket_change();
END;
$$;
