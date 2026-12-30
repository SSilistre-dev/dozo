-- Security events expire. Make revocation survive log retention and small differences between
-- the clock stamping the event and the database clock that issued the token.
CREATE INDEX "dozo_access_tokens_userId_idx" ON dozo_access_tokens ("userId");

CREATE FUNCTION dozo_revokes_tokens(kind text, details jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT kind = 'auth.password.changed'
      OR (kind = 'auth.session.revoked'
          AND (details->>'via' IN ('/revoke-sessions', '/revoke-other-sessions')
               OR details->>'by' = 'operator'))
$$;

CREATE FUNCTION dozo_revoke_account_tokens() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM dozo_access_tokens WHERE "userId" = NEW."userId";
  RETURN NEW;
END;
$$;

CREATE TRIGGER dozo_revoke_account_tokens
AFTER INSERT ON security_events
FOR EACH ROW WHEN (NEW."userId" IS NOT NULL AND dozo_revokes_tokens(NEW.type, NEW.metadata))
EXECUTE FUNCTION dozo_revoke_account_tokens();

-- Preserve exactly the old reader's cutoff for previously revoked tokens. Keys issued after
-- the last revocation and keys of another account keep their original expiration.
UPDATE dozo_access_tokens t
SET "expiresAt" = CURRENT_TIMESTAMP - INTERVAL '1 millisecond'
WHERE (t."expiresAt" IS NULL OR t."expiresAt" > CURRENT_TIMESTAMP)
  AND EXISTS (
    SELECT 1 FROM security_events s
    WHERE s."userId" = t."userId" AND s."createdAt" AT TIME ZONE 'UTC' >= t."createdAt"
      AND dozo_revokes_tokens(s.type, s.metadata)
  );
