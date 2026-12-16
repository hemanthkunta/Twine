# SQLite runtime inventory

Generated with `npm --prefix backend run schema:inventory` from a disposable database. The default schema test checks for drift. SQLite internal objects, automatic indexes implied by constraints and FTS shadow tables are omitted.

## Startup order

1. Inspect legacy sender keys. Dropping the legacy shape requires explicit opt-in.
2. Add missing installation IDs and message expiry columns before creating their indexes.
3. Apply the base schema. Upgrade legacy user email and device-scoped prekey tables.
4. Run the ordered migrations below, then seed according to the environment.

## Transfer rules

Treat SQLite UTC text without an offset as UTC. Normalize explicit offsets to UTC before comparing instants. Reject invalid dates, preserve nulls and keep duration fields in seconds. The PostgreSQL rehearsal stages UTC text. A future typed import must preserve fractional seconds and compare instants in UTC.

Copy message rowid as a decimal string into the PostgreSQL bigint identity. Resume above the maximum imported value, or at 1 for an empty table. Page by created_at and rowid together. Never round through JavaScript Number. SQLite rowids can be reused after deletion, so this rule covers a frozen import and subsequent PostgreSQL writes only.

## 35 tables

### blocked_users

```sql
CREATE TABLE blocked_users (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            blocked_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT DEFAULT (datetime('now')),
            UNIQUE(user_id, blocked_user_id)
        );
```

### chat_bans

```sql
CREATE TABLE chat_bans (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          banned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          reason TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(chat_id, user_id)
        );
```

### chat_drafts

```sql
CREATE TABLE chat_drafts (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          content_text TEXT NOT NULL DEFAULT '',
          updated_at TEXT DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, chat_id)
        );
```

### chat_members

```sql
CREATE TABLE chat_members (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'MEMBER',
          permissions_bitmask INTEGER DEFAULT 0,
          last_read_message_id TEXT,
          unread_count INTEGER DEFAULT 0,
          is_muted INTEGER DEFAULT 0,
          cleared_at TEXT,
          joined_at TEXT DEFAULT (datetime('now')),
          UNIQUE(chat_id, user_id)
        );
```

### chats

```sql
CREATE TABLE chats (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL DEFAULT 'DIRECT',
          title TEXT,
          description TEXT,
          avatar_url TEXT,
          creator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          is_e2ee INTEGER DEFAULT 1,
          -- Per-chat disappearing timer (seconds; 0 = off). New messages
          -- inherit it into messages.expires_at.
          disappearing_ttl_seconds INTEGER NOT NULL DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
```

### device_sync_state

```sql
CREATE TABLE device_sync_state (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_id TEXT NOT NULL,
          last_acked_seq INTEGER NOT NULL DEFAULT 0,
          last_delivered_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
          updated_at TEXT DEFAULT (datetime('now')),
          UNIQUE(user_id, device_id)
        );
```

### devices

```sql
CREATE TABLE devices (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            device_id INTEGER NOT NULL,
            device_name TEXT,
            public_key TEXT NOT NULL,  -- Ed25519 identity public key (33 bytes with 0x05 prefix, base64)
            install_id TEXT,
            is_revoked INTEGER NOT NULL DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now')),
            last_seen_at TEXT,
            PRIMARY KEY (user_id, device_id)
        );
```

### encrypted_preferences

```sql
CREATE TABLE encrypted_preferences (
          user_id TEXT NOT NULL PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          envelope TEXT NOT NULL
        );
```

### group_invites

```sql
CREATE TABLE group_invites (
          digest TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          expires INTEGER NOT NULL
        );
```

### group_sender_keys

```sql
CREATE TABLE group_sender_keys (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            wrapped_key TEXT NOT NULL,
            -- The device that produced the wrap, and that device's Ed25519
            -- signature over the canonical bytes
            -- (chat_id, sender_id, sender_device_id, recipient_id, wrapped_key).
            -- A recipient checks the signature against the key the directory
            -- publishes for that device before it accepts the chain, so a wrap
            -- the server minted on its own is refused instead of opened.
            -- Nullable only for rows written before the signature existed; the
            -- service refuses to write an unsigned wrap.
            sender_device_id INTEGER,
            signature TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now')),
            UNIQUE(chat_id, sender_id, recipient_id)
        );
```

### group_slow_mode

```sql
CREATE TABLE group_slow_mode (
          chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
          seconds INTEGER NOT NULL CHECK(seconds BETWEEN 1 AND 3600)
        );
```

### history_transfer_auth

```sql
CREATE TABLE history_transfer_auth (
            transfer_id TEXT PRIMARY KEY,
            source_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            source_device_id INTEGER NOT NULL,
            dest_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            dest_device_id INTEGER NOT NULL,
            challenge BLOB NOT NULL,                    -- 32-byte random challenge
            challenge_signature BLOB,                   -- Ed25519 signature from dest device
            source_challenge_signature BLOB,            -- Ed25519 signature from the source device
            source_ephemeral_pubkey BLOB NOT NULL,      -- X25519 ephemeral public key (32 bytes)
            dest_ephemeral_pubkey BLOB,                 -- X25519 ephemeral public key (optional, for mutual auth)
            policy TEXT NOT NULL DEFAULT '{}',          -- JSON: {include_groups, include_direct, date_range}
            status TEXT NOT NULL DEFAULT 'pending',     -- pending/approved/expired/revoked/cancelled
            created_at TEXT DEFAULT (datetime('now')),
            approved_at TEXT,
            expires_at TEXT NOT NULL,
            cancelled_at TEXT
        );
```

### history_transfer_batches

```sql
CREATE TABLE history_transfer_batches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            transfer_id TEXT NOT NULL REFERENCES history_transfer_sessions(transfer_id) ON DELETE CASCADE,
            batch_seq INTEGER NOT NULL,
            message_count INTEGER NOT NULL,
            byte_size INTEGER NOT NULL,
            envelope BLOB,                              -- the AES-256-GCM envelope, opaque to the server
            status TEXT NOT NULL DEFAULT 'pending',     -- pending/acknowledged/failed
            sent_at TEXT,
            acked_at TEXT,
            UNIQUE(transfer_id, batch_seq)
        );
```

### history_transfer_sessions

```sql
CREATE TABLE history_transfer_sessions (
            transfer_id TEXT PRIMARY KEY REFERENCES history_transfer_auth(transfer_id) ON DELETE CASCADE,
            session_enc_key BLOB NOT NULL,              -- 32-byte AES-256 encryption key
            session_auth_key BLOB NOT NULL,             -- 32-byte authentication key
            total_batches INTEGER NOT NULL DEFAULT 0,
            next_batch_seq INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',      -- active/completed/failed/expired
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );
```

### identity_keys

```sql
CREATE TABLE identity_keys (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          public_key TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
```

### join_requests

```sql
CREATE TABLE join_requests (
          digest TEXT PRIMARY KEY REFERENCES group_invites(digest) ON DELETE CASCADE,
          applicant TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
        );
```

### media_upload_owners

```sql
CREATE TABLE media_upload_owners (
          media_url TEXT PRIMARY KEY,
          user_id TEXT NOT NULL
        );
```

### message_reactions

```sql
CREATE TABLE message_reactions (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          emoji TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(message_id, user_id, emoji)
        );
```

### message_receipts

```sql
CREATE TABLE message_receipts (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'SENT',
          timestamp TEXT DEFAULT (datetime('now')),
          UNIQUE(message_id, user_id, status)
        );
```

### messages

```sql
CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          reply_to_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
          type TEXT NOT NULL DEFAULT 'TEXT',
          content_text TEXT,
          ciphertext_payload TEXT,
          media_url TEXT,
          media_metadata TEXT,
          is_pinned INTEGER DEFAULT 0,
          is_edited INTEGER DEFAULT 0,
          edit_timestamp TEXT,
          is_deleted INTEGER DEFAULT 0,
          forwarded_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
          forwarded_from_sender_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          expires_at TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );
```

### messages_fts

```sql
CREATE VIRTUAL TABLE messages_fts USING fts5(
          message_id UNINDEXED,
          chat_id UNINDEXED,
          content
        );
```

### one_time_prekeys

```sql
CREATE TABLE one_time_prekeys (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_id INTEGER NOT NULL DEFAULT 1,
          pre_key_id INTEGER NOT NULL,
          public_key TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          consumed_at TEXT,
          PRIMARY KEY (user_id, device_id, pre_key_id)
        );
```

### outbox_queue

```sql
CREATE TABLE outbox_queue (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
          temp_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          attempts INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 5,
          next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_error TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
```

### pinned_messages

```sql
CREATE TABLE pinned_messages (
          chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          pinned_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT DEFAULT (datetime('now'))
        );
```

### poll_options

```sql
CREATE TABLE poll_options (
          id TEXT PRIMARY KEY,
          poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          text TEXT NOT NULL,
          UNIQUE(poll_id, position)
        );
```

### poll_votes

```sql
CREATE TABLE poll_votes (
          poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
          option_id TEXT NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT DEFAULT (datetime('now')),
          PRIMARY KEY(poll_id, user_id)
        );
```

### polls

```sql
CREATE TABLE polls (
          id TEXT PRIMARY KEY,
          question TEXT NOT NULL,
          is_anonymous INTEGER DEFAULT 0,
          is_quiz INTEGER DEFAULT 0,
          correct_option_id TEXT,
          explanation TEXT,
          total_votes INTEGER DEFAULT 0,
          closed INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        );
```

### pre_key_bundles

```sql
CREATE TABLE pre_key_bundles (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            device_id INTEGER NOT NULL,
            registration_id INTEGER NOT NULL,
            identity_key TEXT NOT NULL,
            signed_pre_key_id INTEGER NOT NULL,
            signed_pre_key_public TEXT NOT NULL,
            signed_pre_key_signature TEXT NOT NULL,
            pre_key_id INTEGER NOT NULL,
            pre_key_public TEXT NOT NULL,
            one_time_pre_keys TEXT DEFAULT '[]',
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now')),
            PRIMARY KEY (user_id, device_id)
        );
```

### push_subscriptions

```sql
CREATE TABLE push_subscriptions (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );
```

### scheduled_messages

```sql
CREATE TABLE scheduled_messages (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          reply_to_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
          content_text TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'TEXT',
          media_url TEXT,
          media_metadata TEXT,
          scheduled_at TEXT NOT NULL,
          sent_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
```

### signed_prekeys

```sql
CREATE TABLE signed_prekeys (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_id INTEGER NOT NULL DEFAULT 1,
          pre_key_id INTEGER NOT NULL,
          public_key TEXT NOT NULL,
          signature TEXT NOT NULL,
          timestamp TEXT DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, device_id, pre_key_id)
        );
```

### submission_tombstones

```sql
CREATE TABLE submission_tombstones (
          id TEXT PRIMARY KEY,
          expires_at TEXT NOT NULL
        );
```

### user_privacy

```sql
CREATE TABLE user_privacy (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          allow_calls INTEGER NOT NULL DEFAULT 1,
          allow_additions INTEGER NOT NULL DEFAULT 1,
          phone_search INTEGER NOT NULL DEFAULT 1,
          show_photo INTEGER NOT NULL DEFAULT 1,
          show_last_seen INTEGER NOT NULL DEFAULT 1
        );
```

### user_sessions

```sql
CREATE TABLE user_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_name TEXT NOT NULL,
          device_type TEXT NOT NULL,
          client_version TEXT,
          refresh_token_hash TEXT,
          push_token TEXT,
          ip_address TEXT,
          last_active_at TEXT DEFAULT (datetime('now')),
          created_at TEXT DEFAULT (datetime('now')),
          is_revoked INTEGER DEFAULT 0
        );
```

### users

```sql
CREATE TABLE users (
          id TEXT PRIMARY KEY,
          phone_number TEXT UNIQUE,
          email TEXT UNIQUE,
          username TEXT UNIQUE,
          display_name TEXT NOT NULL,
          bio TEXT DEFAULT '',
          avatar_url TEXT,
          password_hash TEXT,
          is_2fa_enabled INTEGER DEFAULT 0,
          totp_secret TEXT,
          backup_codes TEXT,
          twofa_enabled_at TEXT,
          totp_pending_secret TEXT,
          totp_pending_backup_codes TEXT,
          is_bot INTEGER DEFAULT 0,
          last_seen_at TEXT DEFAULT (datetime('now')),
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
```

## 26 indexes

### idx_blocked_users_lookup

```sql
CREATE INDEX idx_blocked_users_lookup ON blocked_users(user_id, blocked_user_id);
```

### idx_chat_bans_user

```sql
CREATE INDEX idx_chat_bans_user ON chat_bans(user_id);
```

### idx_chat_members_chat_user

```sql
CREATE INDEX idx_chat_members_chat_user ON chat_members(chat_id, user_id);
```

### idx_chat_members_user

```sql
CREATE INDEX idx_chat_members_user ON chat_members(user_id);
```

### idx_device_sync_user_device

```sql
CREATE INDEX idx_device_sync_user_device ON device_sync_state(user_id, device_id);
```

### idx_devices_install

```sql
CREATE UNIQUE INDEX idx_devices_install ON devices(user_id, install_id) WHERE install_id IS NOT NULL;
```

### idx_devices_revoked

```sql
CREATE INDEX idx_devices_revoked ON devices(user_id, is_revoked);
```

### idx_group_sender_keys_recipient

```sql
CREATE INDEX idx_group_sender_keys_recipient ON group_sender_keys(recipient_id, chat_id);
```

### idx_history_transfer_auth_dest

```sql
CREATE INDEX idx_history_transfer_auth_dest ON history_transfer_auth(dest_user_id, dest_device_id);
```

### idx_history_transfer_auth_source

```sql
CREATE INDEX idx_history_transfer_auth_source ON history_transfer_auth(source_user_id, source_device_id);
```

### idx_history_transfer_auth_status

```sql
CREATE INDEX idx_history_transfer_auth_status ON history_transfer_auth(status);
```

### idx_history_transfer_batches_transfer

```sql
CREATE INDEX idx_history_transfer_batches_transfer ON history_transfer_batches(transfer_id);
```

### idx_messages_chat

```sql
CREATE INDEX idx_messages_chat ON messages(chat_id, created_at DESC);
```

### idx_messages_expires

```sql
CREATE INDEX idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;
```

### idx_messages_rate

```sql
CREATE INDEX idx_messages_rate ON messages(chat_id, sender_id, created_at DESC);
```

### idx_outbox_chat_status

```sql
CREATE INDEX idx_outbox_chat_status ON outbox_queue(chat_id, status);
```

### idx_outbox_recipient_status

```sql
CREATE INDEX idx_outbox_recipient_status ON outbox_queue(recipient_user_id, status);
```

### idx_outbox_status_next

```sql
CREATE INDEX idx_outbox_status_next ON outbox_queue(status, next_attempt_at);
```

### idx_poll_options_poll

```sql
CREATE INDEX idx_poll_options_poll ON poll_options(poll_id);
```

### idx_poll_votes_poll_option

```sql
CREATE INDEX idx_poll_votes_poll_option ON poll_votes(poll_id, option_id);
```

### idx_pre_key_bundles_user

```sql
CREATE INDEX idx_pre_key_bundles_user ON pre_key_bundles(user_id);
```

### idx_push_subscriptions_user

```sql
CREATE INDEX idx_push_subscriptions_user ON push_subscriptions(user_id);
```

### idx_reactions_lookup

```sql
CREATE INDEX idx_reactions_lookup ON message_reactions(message_id, user_id);
```

### idx_receipts_lookup

```sql
CREATE INDEX idx_receipts_lookup ON message_receipts(message_id, user_id);
```

### idx_scheduled_due

```sql
CREATE INDEX idx_scheduled_due ON scheduled_messages(scheduled_at) WHERE sent_message_id IS NULL;
```

### idx_submission_tombstones_expiry

```sql
CREATE INDEX idx_submission_tombstones_expiry ON submission_tombstones(expires_at);
```

## 6 triggers

### enforce_group_slow_mode

```sql
CREATE TRIGGER enforce_group_slow_mode
        BEFORE INSERT ON messages
        WHEN EXISTS (
          SELECT 1 FROM group_slow_mode s
          JOIN chat_members cm ON cm.chat_id=s.chat_id AND cm.user_id=NEW.sender_id
          WHERE s.chat_id=NEW.chat_id AND cm.role='MEMBER'
            AND EXISTS (SELECT 1 FROM messages m WHERE m.chat_id=NEW.chat_id AND m.sender_id=NEW.sender_id
              AND m.created_at > datetime('now', '-' || s.seconds || ' seconds'))
        )
        BEGIN
          SELECT RAISE(ABORT, 'Slow mode is active. Wait before sending another message.');
        END;
```

### messages_fts_ad

```sql
CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
          DELETE FROM messages_fts WHERE message_id = old.id;
        END;
```

### messages_fts_ai

```sql
CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages
        WHEN new.is_deleted=0 AND new.ciphertext_payload IS NULL BEGIN
          INSERT INTO messages_fts(message_id, chat_id, content)
          VALUES (new.id, new.chat_id, COALESCE(new.content_text, ''));
        END;
```

### messages_fts_au

```sql
CREATE TRIGGER messages_fts_au AFTER UPDATE OF content_text, ciphertext_payload, is_deleted, chat_id ON messages BEGIN
          DELETE FROM messages_fts WHERE message_id=old.id;
          INSERT INTO messages_fts(message_id, chat_id, content)
          SELECT new.id, new.chat_id, COALESCE(new.content_text, '')
          WHERE new.is_deleted=0 AND new.ciphertext_payload IS NULL;
        END;
```

### reject_retired_submission

```sql
CREATE TRIGGER reject_retired_submission BEFORE INSERT ON messages
        WHEN EXISTS (SELECT 1 FROM submission_tombstones WHERE id=new.id AND expires_at>datetime('now'))
        BEGIN
          SELECT RAISE(ABORT, 'Submission retired');
        END;
```

### retire_submission

```sql
CREATE TRIGGER retire_submission AFTER DELETE ON messages
        WHEN length(old.id)=36 AND substr(old.id,1,4)='msg_'
          AND substr(old.id,5) NOT GLOB '*[^0-9a-f]*'
        BEGIN
          INSERT INTO submission_tombstones(id,expires_at) VALUES(old.id,datetime('now','+7 days'))
          ON CONFLICT(id) DO UPDATE SET expires_at=excluded.expires_at;
        END;
```

## 1 view

### visible_profiles

```sql
CREATE VIEW visible_profiles AS
          SELECT u.id, u.username, u.display_name, u.is_bot,
            CASE WHEN p.show_photo=0 THEN NULL ELSE u.avatar_url END AS avatar_url,
            CASE WHEN p.show_last_seen=0 THEN NULL ELSE u.last_seen_at END AS last_seen_at
          FROM users u LEFT JOIN user_privacy p ON p.user_id=u.id;
```

## Ordered migrations

```sql
-- 1
ALTER TABLE user_privacy ADD COLUMN show_photo INTEGER NOT NULL DEFAULT 1;

-- 2
ALTER TABLE user_privacy ADD COLUMN show_last_seen INTEGER NOT NULL DEFAULT 1;

-- 3
ALTER TABLE users ADD COLUMN is_bot INTEGER DEFAULT 0;

-- 4
ALTER TABLE users ADD COLUMN totp_pending_secret TEXT;

-- 5
ALTER TABLE users ADD COLUMN totp_pending_backup_codes TEXT;

-- 6
ALTER TABLE messages ADD COLUMN is_pinned INTEGER DEFAULT 0;

-- 7
ALTER TABLE chat_members ADD COLUMN cleared_at TEXT;

-- 8
ALTER TABLE messages ADD COLUMN forwarded_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL;

-- 9
ALTER TABLE messages ADD COLUMN forwarded_from_sender_id TEXT REFERENCES users(id) ON DELETE SET NULL;

-- 10
ALTER TABLE messages ADD COLUMN expires_at TEXT;

-- 11
ALTER TABLE chats ADD COLUMN disappearing_ttl_seconds INTEGER NOT NULL DEFAULT 0;

-- 12
ALTER TABLE one_time_prekeys ADD COLUMN consumed_at TEXT;

-- 13
ALTER TABLE history_transfer_batches ADD COLUMN envelope BLOB;

-- 14
ALTER TABLE history_transfer_auth ADD COLUMN source_challenge_signature BLOB;

-- 15
CREATE TABLE IF NOT EXISTS scheduled_messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reply_to_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      content_text TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'TEXT',
      media_url TEXT,
      media_metadata TEXT,
      scheduled_at TEXT NOT NULL,
      sent_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

-- 16
CREATE INDEX IF NOT EXISTS idx_scheduled_due ON scheduled_messages(scheduled_at) WHERE sent_message_id IS NULL;

-- 17
CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;

-- 18
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      message_id UNINDEXED,
      chat_id UNINDEXED,
      content
    );

-- 19
SAVEPOINT refresh_search;
     DROP TRIGGER IF EXISTS messages_fts_ai;
     DROP TRIGGER IF EXISTS messages_fts_au;

        CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages
        WHEN new.is_deleted=0 AND new.ciphertext_payload IS NULL BEGIN
          INSERT INTO messages_fts(message_id, chat_id, content)
          VALUES (new.id, new.chat_id, COALESCE(new.content_text, ''));
        END;

        CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF content_text, ciphertext_payload, is_deleted, chat_id ON messages BEGIN
          DELETE FROM messages_fts WHERE message_id=old.id;
          INSERT INTO messages_fts(message_id, chat_id, content)
          SELECT new.id, new.chat_id, COALESCE(new.content_text, '')
          WHERE new.is_deleted=0 AND new.ciphertext_payload IS NULL;
        END;

     DELETE FROM messages_fts WHERE NOT EXISTS (
       SELECT 1 FROM messages m WHERE m.id=messages_fts.message_id
       AND m.is_deleted=0 AND m.ciphertext_payload IS NULL
     );
     RELEASE refresh_search;

-- 20
CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE message_id = old.id;
    END;

-- 21
INSERT INTO messages_fts(message_id, chat_id, content)
     SELECT m.id, m.chat_id, COALESCE(m.content_text, '')
     FROM messages m
     WHERE m.is_deleted=0 AND m.ciphertext_payload IS NULL
       AND NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.message_id = m.id);

-- 22
CREATE TABLE IF NOT EXISTS chat_drafts (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      content_text TEXT NOT NULL DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, chat_id)
    );

-- 23
CREATE TABLE IF NOT EXISTS outbox_queue (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      temp_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_error TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

-- 24
CREATE INDEX IF NOT EXISTS idx_outbox_status_next ON outbox_queue(status, next_attempt_at);

-- 25
CREATE INDEX IF NOT EXISTS idx_outbox_recipient_status ON outbox_queue(recipient_user_id, status);

-- 26
CREATE INDEX IF NOT EXISTS idx_outbox_chat_status ON outbox_queue(chat_id, status);

-- 27
CREATE TABLE IF NOT EXISTS device_sync_state (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      last_acked_seq INTEGER NOT NULL DEFAULT 0,
      last_delivered_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(user_id, device_id)
    );

-- 28
CREATE INDEX IF NOT EXISTS idx_device_sync_user_device ON device_sync_state(user_id, device_id);

-- 29
UPDATE chats
        SET is_e2ee = 0
      WHERE type = 'DIRECT'
        AND is_e2ee = 1
        AND id IN (SELECT chat_id FROM chat_members WHERE user_id = 'usr_ai_bot');

-- 30
ALTER TABLE group_sender_keys ADD COLUMN sender_device_id INTEGER;

-- 31
ALTER TABLE group_sender_keys ADD COLUMN signature TEXT;

```
