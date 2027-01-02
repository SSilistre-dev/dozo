-- compat-shim(after v0.51.0): install before 20270405000000_content_revisions.
-- Its backfill covers earlier writes. Once the table exists, an old API or worker
-- can still prepend a version to the bot's 20-entry history without recording it.
CREATE OR REPLACE FUNCTION public.dozo_record_bot_instruction_revision() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    head jsonb := NEW."instructionHistory" -> 0;
  BEGIN
    IF to_regclass('public.content_revisions') IS NULL THEN
      RETURN NEW;
    END IF;

    -- Both writers lock the bot first. The new writer has already stored this id.
    INSERT INTO public.content_revisions (
      id, "targetKind", "targetId", revision, content, "afterContent",
      "spaceId", "userId", reason, "createdAt"
    )
    SELECT head->>'id', 'bot_instructions', NEW.id,
      COALESCE((
        SELECT max(revision) FROM public.content_revisions
        WHERE "targetKind" = 'bot_instructions' AND "targetId" = NEW.id
      ), 0) + 1,
      head->>'instructions', NEW.instructions, NEW."spaceId", NEW."userId", head->>'reason',
      (head->>'createdAt')::timestamptz AT TIME ZONE 'UTC'
    WHERE NOT EXISTS (
      SELECT 1 FROM public.content_revisions
      WHERE id = head->>'id' AND "targetKind" = 'bot_instructions' AND "targetId" = NEW.id
    );
    RETURN NEW;
  END;
  $$;
REVOKE EXECUTE ON FUNCTION public.dozo_record_bot_instruction_revision() FROM PUBLIC;

CREATE OR REPLACE TRIGGER dozo_record_bot_instruction_revision
  AFTER UPDATE OF "instructionHistory" ON public.bots
  FOR EACH ROW
  WHEN (NEW."instructionHistory" -> 0 ->> 'id' IS NOT NULL
    AND NEW."instructionHistory" -> 0 ->> 'id' IS DISTINCT FROM OLD."instructionHistory" -> 0 ->> 'id')
  EXECUTE FUNCTION public.dozo_record_bot_instruction_revision();
