-- Staging timestamps use UTC text, as in the SQLite schema.
-- Reserve the request before message triggers run, then validate the FK at commit.
CREATE TABLE message_write_keys (
  message_id text PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  fingerprint text NOT NULL
);
CREATE INDEX messages_plaintext_search ON messages USING gin
  (to_tsvector('simple', coalesce(content_text, '')))
  WHERE is_deleted = 0 AND ciphertext_payload IS NULL;

CREATE FUNCTION check_group_interval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  delay_seconds integer;
BEGIN
  SELECT s.seconds INTO delay_seconds FROM group_slow_mode s
    JOIN chat_members cm ON cm.chat_id=s.chat_id
    WHERE s.chat_id=NEW.chat_id AND cm.user_id=NEW.sender_id
      AND cm.role='MEMBER' FOR UPDATE OF cm;
  IF FOUND AND EXISTS (
    SELECT FROM messages WHERE chat_id=NEW.chat_id AND sender_id=NEW.sender_id
      AND created_at::timestamp > (clock_timestamp() AT TIME ZONE 'UTC')
        - make_interval(secs => delay_seconds)
  ) THEN
    RAISE EXCEPTION 'Slow mode is active. Wait before sending another message.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER enforce_group_slow_mode BEFORE INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION check_group_interval();

-- The unique messages key serializes a replacement with an in-flight
-- deletion. Check AFTER INSERT so the trigger sees the committed retirement
-- under READ COMMITTED even if the original INSERT had to wait.
CREATE FUNCTION guard_submission_reuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    INSERT INTO submission_tombstones(id,expires_at)
      VALUES (OLD.id,to_char((clock_timestamp() AT TIME ZONE 'UTC') + interval '7 days','YYYY-MM-DD HH24:MI:SS'))
      ON CONFLICT(id) DO UPDATE SET expires_at=excluded.expires_at;
  ELSIF EXISTS (SELECT FROM submission_tombstones WHERE id=NEW.id
      AND expires_at::timestamp > (clock_timestamp() AT TIME ZONE 'UTC')) THEN
    RAISE EXCEPTION 'Submission retired';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER retire_submission AFTER DELETE ON messages
  FOR EACH ROW WHEN (OLD.id ~ '^msg_[0-9a-f]{32}$') EXECUTE FUNCTION guard_submission_reuse();
CREATE TRIGGER reject_retired_submission AFTER INSERT ON messages
  FOR EACH ROW WHEN (NEW.id ~ '^msg_[0-9a-f]{32}$') EXECUTE FUNCTION guard_submission_reuse();
