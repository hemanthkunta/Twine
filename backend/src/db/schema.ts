/**
 * The single source of truth for the database schema.
 *
 * `src/db/schema.sql` is a human-readable snapshot of this constant, kept in sync
 * automatically by `src/test/schema_consistency.test.ts` — if the two ever drift,
 * that test fails. It lives here (rather than being read from the .sql file at
 * runtime) so the compiled output in `dist/` is self-contained: `tsc` does not
 * copy non-TypeScript assets, and a missing file at boot would be a hard failure.
 *
 * Engine: SQLite (`node:sqlite`). Note that `node:sqlite` enables
 * `PRAGMA foreign_keys = 1` by default, so every `ON DELETE CASCADE` below is
 * live — see the `INSERT ... ON CONFLICT` comment in `seedInitialData`.
 */
/**
 * The `users` table, exported on its own.
 *
 * It is a separate constant because the table has to be **rebuilt** on an
 * existing database: `phone_number` used to be `NOT NULL`, and SQLite cannot
 * drop a NOT NULL constraint in place — only a table rebuild can change it.
 * The rebuild in `db/index.ts` copies this exact DDL, so the migrated table
 * and a freshly created one can never differ.
 *
 * Why the shape changed: a one-time code used to be delivered by SMS, and
 * every commercial SMS gateway charges per message. An account that signs up
 * with an **email address** has no phone number at all, so `phone_number` is
 * nullable and `email` is a column of its own. Exactly one of the two is set
 * for a code-only account; a password account may have both.
 */
export const USERS_TABLE_SQL = `        CREATE TABLE IF NOT EXISTS users (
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
`;

const SEARCH_TRIGGERS = `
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
`;

export const SCHEMA_SQL = `
        CREATE TABLE IF NOT EXISTS media_upload_owners (
          media_url TEXT PRIMARY KEY,
          user_id TEXT NOT NULL
        );
        ${USERS_TABLE_SQL}

        CREATE TABLE IF NOT EXISTS user_sessions (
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

        -- Public halves of each user's E2EE identity keypair. The private half
        -- never leaves the client (it is stored in IndexedDB), so this table is
        -- safe to read by any authenticated user: it is a public directory.
        --
        -- NOTE: one row per USER, not per device. A second device for the same
        -- user overwrites the row, which is why real multi-device E2EE needs its
        -- own design (see TODO.md).
        CREATE TABLE IF NOT EXISTS identity_keys (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          public_key TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        -- Medium-term signed prekeys for X3DH handshakes. The signature is stored
        -- beside the public key so a peer can verify it before building a session.
        --
        -- Scoped per device: every installation publishes signed prekey id 1, so a
        -- user-scoped table would let one installation silently overwrite
        -- another's signed prekey. The overwritten half is then used to derive a
        -- root key the recipient cannot reproduce, and the handshake fails with an
        -- opaque "OperationError".
        CREATE TABLE IF NOT EXISTS signed_prekeys (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_id INTEGER NOT NULL DEFAULT 1,
          pre_key_id INTEGER NOT NULL,
          public_key TEXT NOT NULL,
          signature TEXT NOT NULL,
          timestamp TEXT DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, device_id, pre_key_id)
        );

        -- Single-use prekeys for X3DH replay protection. One row is consumed per
        -- session initiation; stale rows that were never used are cleaned up.
        -- Consumed rows are stamped with consumed_at rather than deleted so a
        -- later bundle republish can never put a key that was already handed out
        -- back into the pool (see keyDirectory.service.ts).
        --
        -- Scoped per device for the same reason as signed_prekeys: the pool
        -- holds the *public* half of a key whose private half lives in exactly
        -- one installation's key store. A key id that is unique per user but
        -- shared by two devices would be handed out with the wrong public half,
        -- and the two sides would derive different X3DH root keys.
        CREATE TABLE IF NOT EXISTS one_time_prekeys (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_id INTEGER NOT NULL DEFAULT 1,
          pre_key_id INTEGER NOT NULL,
          public_key TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          consumed_at TEXT,
          PRIMARY KEY (user_id, device_id, pre_key_id)
        );

        CREATE TABLE IF NOT EXISTS push_subscriptions (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );

        -- Registered devices for each user. Each device has its own identity key
        -- and pre-key bundle. A user may have multiple registered devices.
        --
        -- install_id identifies the *installation* that owns the device. It is
        -- a stable, client-generated token: two browser profiles (or two
        -- phones) of the same account are two installations and therefore two
        -- devices, each with its own key material. Without it, both would
        -- claim the same device id, overwrite each other's signed prekey and
        -- one-time prekey pool, and the peers that had already handshaked with
        -- the first installation would fail to decrypt with an opaque
        -- "OperationError".
        CREATE TABLE IF NOT EXISTS devices (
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
        CREATE INDEX IF NOT EXISTS idx_devices_revoked ON devices(user_id, is_revoked);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_install ON devices(user_id, install_id) WHERE install_id IS NOT NULL;

        -- Pre-key bundles for X3DH handshake. One row per (user, device), storing all
        -- public key material needed for X3DH key agreement. Private keys
        -- never leave the client; this table stores only public material.
        CREATE TABLE IF NOT EXISTS pre_key_bundles (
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
        CREATE INDEX IF NOT EXISTS idx_pre_key_bundles_user ON pre_key_bundles(user_id);

        -- Wrapped sender keys for group E2EE, one row per (sender, recipient).
        --
        -- A group has no single shared secret, so each member mints their own
        -- sender key and distributes a copy to every other member. Each copy is
        -- sealed to that recipient's identity key (ECDH + AES-GCM) *in the
        -- browser* before it is uploaded, so \`wrapped_key\` is an opaque blob: the
        -- server can store and route it but cannot read a single group message.
        --
        -- This replaces a previous shape that kept a plain \`chain_key_hex\` column
        -- plus \`iteration\`/\`signing_pub_key_hex\`. Storing the chain key in the
        -- clear would have handed the server every group's keys, which is the
        -- opposite of end-to-end encryption. The old table was never written to
        -- by any code path, so \`dropLegacyTables()\` in db/index.ts discards it.
        CREATE TABLE IF NOT EXISTS group_sender_keys (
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

        CREATE INDEX IF NOT EXISTS idx_group_sender_keys_recipient ON group_sender_keys(recipient_id, chat_id);

        CREATE TABLE IF NOT EXISTS chats (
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

        CREATE TABLE IF NOT EXISTS chat_members (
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

        -- Bans: a member an owner or an admin removed from a group or a
        -- channel *and* kept out. The row is the reason they cannot be
        -- re-added while the ban stands — a plain removal lets them walk
        -- straight back in. UNIQUE(chat_id, user_id) makes a second ban of
        -- the same person an update rather than a duplicate.
        CREATE TABLE IF NOT EXISTS chat_bans (
          id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          banned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          reason TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(chat_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS messages (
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

        -- Scheduled messages: rows wait here until their scheduled_at
        -- timestamp passes; a server-side sweep (started in server.ts)
        -- dispatches them through the normal send path and stamps
        -- sent_message_id so they can be listed/cancelled before send.
        CREATE TABLE IF NOT EXISTS user_privacy (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          allow_calls INTEGER NOT NULL DEFAULT 1,
          allow_additions INTEGER NOT NULL DEFAULT 1,
          phone_search INTEGER NOT NULL DEFAULT 1,
          show_photo INTEGER NOT NULL DEFAULT 1,
          show_last_seen INTEGER NOT NULL DEFAULT 1
        );
        CREATE VIEW IF NOT EXISTS visible_profiles AS
          SELECT u.id, u.username, u.display_name, u.is_bot,
            CASE WHEN p.show_photo=0 THEN NULL ELSE u.avatar_url END AS avatar_url,
            CASE WHEN p.show_last_seen=0 THEN NULL ELSE u.last_seen_at END AS last_seen_at
          FROM users u LEFT JOIN user_privacy p ON p.user_id=u.id;

        CREATE TABLE IF NOT EXISTS group_invites (
          digest TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          expires INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS join_requests (
          digest TEXT PRIMARY KEY REFERENCES group_invites(digest) ON DELETE CASCADE,
          applicant TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS group_slow_mode (
          chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
          seconds INTEGER NOT NULL CHECK(seconds BETWEEN 1 AND 3600)
        );
        CREATE INDEX IF NOT EXISTS idx_messages_rate ON messages(chat_id, sender_id, created_at DESC);
        CREATE TRIGGER IF NOT EXISTS enforce_group_slow_mode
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

        CREATE INDEX IF NOT EXISTS idx_scheduled_due ON scheduled_messages(scheduled_at) WHERE sent_message_id IS NULL;

        CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;

        CREATE TABLE IF NOT EXISTS message_receipts (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'SENT',
          timestamp TEXT DEFAULT (datetime('now')),
          UNIQUE(message_id, user_id, status)
        );

        CREATE TABLE IF NOT EXISTS message_reactions (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          emoji TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(message_id, user_id, emoji)
        );

        CREATE TABLE IF NOT EXISTS pinned_messages (
          chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          pinned_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT DEFAULT (datetime('now'))
        );

CREATE TABLE IF NOT EXISTS blocked_users (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            blocked_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT DEFAULT (datetime('now')),
            UNIQUE(user_id, blocked_user_id)
        );

        -- History Transfer Authorization & Session Tables
        -- Transfer authorizations: track device-to-device history transfer approvals
        CREATE TABLE IF NOT EXISTS history_transfer_auth (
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
        CREATE INDEX IF NOT EXISTS idx_history_transfer_auth_source ON history_transfer_auth(source_user_id, source_device_id);
        CREATE INDEX IF NOT EXISTS idx_history_transfer_auth_dest ON history_transfer_auth(dest_user_id, dest_device_id);
        CREATE INDEX IF NOT EXISTS idx_history_transfer_auth_status ON history_transfer_auth(status);

        -- Transfer sessions: ephemeral session keys for encryption
        CREATE TABLE IF NOT EXISTS history_transfer_sessions (
            transfer_id TEXT PRIMARY KEY REFERENCES history_transfer_auth(transfer_id) ON DELETE CASCADE,
            session_enc_key BLOB NOT NULL,              -- 32-byte AES-256 encryption key
            session_auth_key BLOB NOT NULL,             -- 32-byte authentication key
            total_batches INTEGER NOT NULL DEFAULT 0,
            next_batch_seq INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',      -- active/completed/failed/expired
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );

        -- Transfer batch tracking (for resumption and acknowledgment)
        CREATE TABLE IF NOT EXISTS history_transfer_batches (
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
        CREATE INDEX IF NOT EXISTS idx_history_transfer_batches_transfer ON history_transfer_batches(transfer_id);

        -- Polls persist in SQLite so they survive restarts (replacing the
        -- previous Redis/in-memory store). Options and votes are normalized:
        -- poll_options holds the choice text, poll_votes holds one row per
        -- (poll, voter) so a user can change their vote.
        CREATE TABLE IF NOT EXISTS polls (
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

        CREATE TABLE IF NOT EXISTS poll_options (
          id TEXT PRIMARY KEY,
          poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          text TEXT NOT NULL,
          UNIQUE(poll_id, position)
        );

        CREATE TABLE IF NOT EXISTS poll_votes (
          poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
          option_id TEXT NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT DEFAULT (datetime('now')),
          PRIMARY KEY(poll_id, user_id)
        );

        CREATE INDEX IF NOT EXISTS idx_poll_options_poll ON poll_options(poll_id);
        CREATE INDEX IF NOT EXISTS idx_poll_votes_poll_option ON poll_votes(poll_id, option_id);

        -- Compound Indices for High-Throughput Queries
        CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_chat_members_user ON chat_members(user_id);
        CREATE INDEX IF NOT EXISTS idx_chat_members_chat_user ON chat_members(chat_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_receipts_lookup ON message_receipts(message_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_reactions_lookup ON message_reactions(message_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
        CREATE INDEX IF NOT EXISTS idx_blocked_users_lookup ON blocked_users(user_id, blocked_user_id);
        CREATE INDEX IF NOT EXISTS idx_chat_bans_user ON chat_bans(user_id);

        -- Durable outbox for store-and-forward delivery (offline caching).
        --
        -- A row is enqueued when a message must reach a recipient that may be
        -- offline; it holds the exact serialized WSFrame to redeliver. The
        -- worker in services/outbox.service.ts claims due rows, hands them to
        -- a registered transport, retries failures with exponential backoff
        -- and jitter, and expires entries that were never delivered within
        -- the configured TTL.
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

        CREATE INDEX IF NOT EXISTS idx_outbox_status_next ON outbox_queue(status, next_attempt_at);
        CREATE INDEX IF NOT EXISTS idx_outbox_recipient_status ON outbox_queue(recipient_user_id, status);
        CREATE INDEX IF NOT EXISTS idx_outbox_chat_status ON outbox_queue(chat_id, status);

        -- Per-device sync cursor: a reconnecting device catches up from its
        -- last acked sequence number instead of silently missing everything
        -- that was sent while it was offline.
        CREATE TABLE IF NOT EXISTS device_sync_state (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_id TEXT NOT NULL,
          last_acked_seq INTEGER NOT NULL DEFAULT 0,
          last_delivered_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
          updated_at TEXT DEFAULT (datetime('now')),
          UNIQUE(user_id, device_id)
        );

        CREATE INDEX IF NOT EXISTS idx_device_sync_user_device ON device_sync_state(user_id, device_id);

        -- True full-text search over message bodies. Standalone FTS5 table
        -- (not a content= external table) keyed by message_id; triggers keep
        -- it in sync on insert/update/delete. messages_fts below is mirrored
        -- in SCHEMA_MIGRATIONS for databases created before this existed.
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          message_id UNINDEXED,
          chat_id UNINDEXED,
          content
        );

${SEARCH_TRIGGERS}

        CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
          DELETE FROM messages_fts WHERE message_id = old.id;
        END;

        CREATE TABLE IF NOT EXISTS submission_tombstones (
          id TEXT PRIMARY KEY,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_submission_tombstones_expiry ON submission_tombstones(expires_at);

        -- Keep only opaque submission IDs through the seven-day replay window.
        CREATE TRIGGER IF NOT EXISTS retire_submission AFTER DELETE ON messages
        WHEN length(old.id)=36 AND substr(old.id,1,4)='msg_'
          AND substr(old.id,5) NOT GLOB '*[^0-9a-f]*'
        BEGIN
          INSERT INTO submission_tombstones(id,expires_at) VALUES(old.id,datetime('now','+7 days'))
          ON CONFLICT(id) DO UPDATE SET expires_at=excluded.expires_at;
        END;

        CREATE TRIGGER IF NOT EXISTS reject_retired_submission BEFORE INSERT ON messages
        WHEN EXISTS (SELECT 1 FROM submission_tombstones WHERE id=new.id AND expires_at>datetime('now'))
        BEGIN
          SELECT RAISE(ABORT, 'Submission retired');
        END;

        CREATE TABLE IF NOT EXISTS encrypted_preferences (
          user_id TEXT NOT NULL PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          envelope TEXT NOT NULL
        );

        -- Unsent draft text, one row per (user, chat). Written by
        -- PUT /chats/:id/draft so a draft follows the user across devices.
        -- A draft with empty content_text is deleted rather than stored.
        CREATE TABLE IF NOT EXISTS chat_drafts (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
          content_text TEXT NOT NULL DEFAULT '',
          updated_at TEXT DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, chat_id)
        );

`;

/**
 * Migrations applied to databases created by an earlier version of SCHEMA_SQL.
 *
 * Use IF NOT EXISTS for schema objects. SQLite has no ADD COLUMN IF NOT
 * EXISTS, so startup tolerates duplicate columns only for those statements.
 * All other failures must surface before the server accepts requests.
 */
export const SCHEMA_MIGRATIONS: string[] = [
    'ALTER TABLE user_privacy ADD COLUMN show_photo INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE user_privacy ADD COLUMN show_last_seen INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE users ADD COLUMN is_bot INTEGER DEFAULT 0',
    // Pending 2FA setup. The TOTP secret and the backup-code hashes are staged
    // here until the user confirms a code, so an abandoned setup can never lock
    // the account out. Promotion to the active columns happens on first
    // successful verification.
    'ALTER TABLE users ADD COLUMN totp_pending_secret TEXT',
    'ALTER TABLE users ADD COLUMN totp_pending_backup_codes TEXT',
    'ALTER TABLE messages ADD COLUMN is_pinned INTEGER DEFAULT 0',
    // Per-user "clear history" marker: messages at or before this timestamp are
    // hidden for this member only, leaving other members' copies intact.
    'ALTER TABLE chat_members ADD COLUMN cleared_at TEXT',

    // Disappearing messages (server-enforced TTL) and message forwarding.
    'ALTER TABLE messages ADD COLUMN forwarded_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL',
    'ALTER TABLE messages ADD COLUMN forwarded_from_sender_id TEXT REFERENCES users(id) ON DELETE SET NULL',
    'ALTER TABLE messages ADD COLUMN expires_at TEXT',
    // Per-chat default disappearing timer (seconds; 0 = off). New messages in
    // the chat inherit this TTL into messages.expires_at.
    'ALTER TABLE chats ADD COLUMN disappearing_ttl_seconds INTEGER NOT NULL DEFAULT 0',
    // One-time prekeys are stamped instead of deleted (see the table comment).
    // Existing rows stay usable: they have always been deleted on handout, so
    // NULL means "not handed out yet" for rows created under the old scheme.
    'ALTER TABLE one_time_prekeys ADD COLUMN consumed_at TEXT',

    // The history-transfer relay: the server has to KEEP the batch envelope.
    // The row used to record only the batch's size, so the encrypted payload
    // was discarded on arrival and the destination device could never read a
    // batch — the transfer could not complete no matter what the clients did.
    'ALTER TABLE history_transfer_batches ADD COLUMN envelope BLOB',

    // The source device signs the challenge too, so the destination can
    // authenticate the source locally against the source device's published
    // identity key instead of trusting a pasted blob.
    'ALTER TABLE history_transfer_auth ADD COLUMN source_challenge_signature BLOB',

    // Scheduled messages plus supporting indexes (CREATE IF NOT EXISTS is
    // a no-op on current-schema databases).
    `CREATE TABLE IF NOT EXISTS scheduled_messages (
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
    )`,
    'CREATE INDEX IF NOT EXISTS idx_scheduled_due ON scheduled_messages(scheduled_at) WHERE sent_message_id IS NULL',
    'CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL',

    // True full-text search: FTS5 mirror of messages.content_text, kept in
    // sync by triggers. CREATE ... IF NOT EXISTS is a no-op on fresh
    // databases; the backfill only inserts rows not already mirrored, so
    // re-running it is also a no-op.
    `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      message_id UNINDEXED,
      chat_id UNINDEXED,
      content
    )`,
    // Install the same definitions on older databases, atomically.
    `SAVEPOINT refresh_search;
     DROP TRIGGER IF EXISTS messages_fts_ai;
     DROP TRIGGER IF EXISTS messages_fts_au;
     ${SEARCH_TRIGGERS}
     DELETE FROM messages_fts WHERE NOT EXISTS (
       SELECT 1 FROM messages m WHERE m.id=messages_fts.message_id
       AND m.is_deleted=0 AND m.ciphertext_payload IS NULL
     );
     RELEASE refresh_search;`,
    `CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE message_id = old.id;
    END`,
    `INSERT INTO messages_fts(message_id, chat_id, content)
     SELECT m.id, m.chat_id, COALESCE(m.content_text, '')
     FROM messages m
     WHERE m.is_deleted=0 AND m.ciphertext_payload IS NULL
       AND NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.message_id = m.id)`,

    // Cross-device unsent drafts. CREATE IF NOT EXISTS is a no-op on fresh DBs.
    `CREATE TABLE IF NOT EXISTS chat_drafts (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      content_text TEXT NOT NULL DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, chat_id)
    )`,

    // Offline caching & store-and-forward: durable outbox queue plus
    // per-device sync cursors. CREATE TABLE IF NOT EXISTS is a no-op on
    // databases created by the current SCHEMA_SQL and creates the tables on
    // any older database, which is why these entries never fail here.
    `CREATE TABLE IF NOT EXISTS outbox_queue (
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
    )`,
    `CREATE INDEX IF NOT EXISTS idx_outbox_status_next ON outbox_queue(status, next_attempt_at);`,
    `CREATE INDEX IF NOT EXISTS idx_outbox_recipient_status ON outbox_queue(recipient_user_id, status);`,
    `CREATE INDEX IF NOT EXISTS idx_outbox_chat_status ON outbox_queue(chat_id, status);`,
    `CREATE TABLE IF NOT EXISTS device_sync_state (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      last_acked_seq INTEGER NOT NULL DEFAULT 0,
      last_delivered_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(user_id, device_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_device_sync_user_device ON device_sync_state(user_id, device_id);`,

    // The assistant's own conversation is deliberately **not** encrypted.
    //
    // The assistant's keys live on the server, so it can only ever answer
    // from what the server can see. A conversation that claims to be
    // encrypted but is spoken to a service account on the server is a
    // conversation the server cannot read — and a bot reply written into it
    // was stored as a `[ENCRYPTED:base64]` placeholder that no client could
    // ever open. The row is repaired here so an existing database stops
    // producing unreadable answers.
    `UPDATE chats
        SET is_e2ee = 0
      WHERE type = 'DIRECT'
        AND is_e2ee = 1
        AND id IN (SELECT chat_id FROM chat_members WHERE user_id = 'usr_ai_bot')`,

    // Signed group sender-key wraps.
    //
    // A wrap is sealed to the recipient's key, so the server cannot read it,
    // re-target it or edit it — but it *can* mint one of its own and file it
    // under somebody else's `sender_id`. The sending device therefore signs the
    // canonical wrap bytes with its own Ed25519 identity key, and the
    // recipient checks that signature before it accepts the chain.
    //
    // These two columns are what carry the signature. They are nullable for a
    // row written before the signature existed; the service refuses to write an
    // unsigned wrap, and a client refuses to accept one.
    `ALTER TABLE group_sender_keys ADD COLUMN sender_device_id INTEGER`,
    `ALTER TABLE group_sender_keys ADD COLUMN signature TEXT`
];
