import { ApiService } from './api';
import { CryptoService } from './crypto';
import { DeviceService } from './device';
import { GroupE2EEService } from './e2eeGroup.service';
import { PeerDeviceGoneError, SignalClientService } from './signalClient';
import { SignalProtocolAddress } from 'libsignal-protocol-typescript';
import { SignalProtocolStore } from './signalStore';
import { offlineStorage } from './storage';
import { openWithRetry } from './openRetry';
import { Chat, Message, MessageType } from '../types/index';
import {
    base64ToBytes,
    bytesToBase64,
    computeTransferSharedSecret,
    decryptTransferBatch,
    deriveTransferKey,
    encryptTransferBatch,
    generateTransferEphemeralKeyPair,
    signTransferChallenge,
    verifyTransferChallengeSignature,
    type TransferBatchPayload,
    type TransferMessage,
} from './historyTransferCrypto';

/**
 * Error thrown when a peer has not published their pre-key bundle yet.
 * Used to queue messages for later delivery when the peer comes online.
 */
export class PeerKeysNotPublishedError extends Error {
    constructor(public readonly peerUserId: string, public readonly peerDeviceId: number) {
        super(`Peer ${peerUserId} (device ${peerDeviceId}) has not published their pre-key bundle`);
        this.name = 'PeerKeysNotPublishedError';
    }
}

/**
 * Orchestrates E2EE on top of Signal Protocol (key material, ratchet) and the
 * `/keys` directory (public key distribution).
 *
 * ## E2EE is Opt-In — Not Enabled by Default
 *
 * **This is a critical security design decision:** E2EE is NOT enabled by default
 * for all chats. Users must explicitly opt in to end-to-end encryption by:
 *
 * 1. **Publishing their pre-key bundle** (happens automatically on first login)
 * 2. **Verifying Safety Numbers** with each peer (the "Verify Safety Number" flow)
 *
 * Without explicit safety number verification, the client operates in
 * **Trust-On-First-Use (TOFU)** mode, which protects against passive eavesdropping
 * but NOT against active man-in-the-middle attacks by a malicious server.
 *
 * ### The "Verify Safety Number" Flow
 *
 * To achieve full E2EE security (protection against active MITM):
 * 1. Both users open each other's profile / chat settings
 * 2. Navigate to "Encryption" or "Verify Safety Number"
 * 3. Compare the 12-group safety number (60 digits) via QR code scan or manual comparison
 * 4. Both users tap "Mark as Verified" — this sets the peer device as explicitly trusted
 *
 * Until safety numbers are verified, the client will:
 * - Accept the first identity key it sees (TOFU)
 * - Accept a *changed* key for an unverified pin, logging the rotation — a pin
 *   learned from a stale directory read must not block the chat forever
 * - **Refuse** any key change once the peer has been explicitly verified
 * - Show "[Untrusted identity — message not decrypted]" when a sender's key
 *   clashes with a verified pin; re-verifying the safety number clears it
 *
 * ### Why Opt-In?
 *
 * - **Usability**: Mandatory verification breaks the "it just works" experience
 * - **Key rotation**: Legitimate key changes (new device, reinstall) require re-verification
 * - **User agency**: Users choose their threat model (casual vs. high-security)
 *
 * ### Direct Chats (Signal Double Ratchet)
 *
 * - Signal Protocol Double Ratchet per device pair. Keys never leave client.
 * - See {@link SignalClientService}.
 * - Forward secrecy + post-compromise security
 * - Requires safety number verification for active MITM protection
 *
 * ### Group Chats (Sender Keys)
 *
 * - Per-sender ratchets, distributed as sealed copies.
 * - See {@link GroupE2EEService}.
 * - Forward secrecy within a chain; no post-compromise security
 * - **Server-substitution risk**: See SECURITY WARNING in e2eeGroup.service.ts
 *
 * ### Fallback Behavior
 *
 * Messages that cannot be sealed are sent in the clear rather than failing, so a
 * peer who has never signed in (and therefore published no key) can still be
 * messaged. That fallback is why the UI must not blanket-claim encryption for
 * every message; it is described per message instead.
 *
 * The `sealForChat` method returns `'__PLAINTEXT__'` sentinel when a chat cannot
 * be sealed, and the caller sends plaintext. The UI shows per-message encryption
 * status (encrypted vs. unencrypted badges).
 */

// Store scheduled tasks for cleanup on logout
const scheduledTasks = new Map<string, { rotationCleanup: () => void; replenishCleanup: () => void }>();

/**
 * How long a send waits for a peer that has not published its pre-key bundle
 * yet.
 *
 * The wait has to be bounded. An unbounded wait never settles, so the send
 * path never learns that the seal did not happen: the message is neither
 * rendered, nor sent, nor reported — it simply disappears, and the user
 * believes it was sent. Thirty seconds is long enough for a peer that is
 * still publishing its keys and short enough that a genuine failure surfaces
 * while the user is still looking at the composer.
 */
const PEER_KEYS_WAIT_TIMEOUT_MS = 30_000;

/** How often the peer's bundle is re-read while waiting for it. */
const PEER_KEYS_POLL_INTERVAL_MS = 2_000;

/**
 * A body that could not be opened is rendered as a bracketed placeholder. The
 * pattern tells an opened body apart from a placeholder.
 */
const PLACEHOLDER_PATTERN = /^\[(Encrypted|Unable|Untrusted|No envelope)/;

function isPlaintext(text: string | null | undefined): boolean {
    return typeof text === 'string' && text.length > 0 && !PLACEHOLDER_PATTERN.test(text);
}

export class E2EEService {
    /**
     * In-flight opens, keyed by user + device + message id + payload.
     *
     * Opening a sealed message is **not** idempotent: the Signal session
     * consumes the message key and the group sender chain advances, so a
     * second open of the same message fails ("Message key not found. The
     * counter was repeated") and the message is shown as a placeholder even
     * though it was decrypted successfully a moment earlier.
     *
     * The same message is opened from several places at once — the chat-list
     * preview, the conversation pane (local cache *and* server history, in
     * parallel), the realtime handler, the forward picker — so the open has to
     * be single-flight across *all* of them. The in-flight map used to be split
     * by "preview" vs "provision", which let exactly those two paths run the
     * Signal decrypt concurrently and lose the race.
     */
    private static opening = new Map<string, Promise<string>>();
    /**
     * In-flight group-key provisioning, keyed like `opening`.
     *
     * Provisioning fetches the members' published sender chains and retries
     * the open, so it is single-flight per message too: two callers retrying
     * at once would open the same message twice, and the second open fails
     * because the sender chain already advanced past it.
     */
    private static provisioning = new Map<string, Promise<string | null>>();
    /**
     * Plaintext already recovered in this session, keyed the same way as
     * `opening`. Signal message keys are single-use, and the same message
     * legitimately arrives twice — once over the WebSocket, then again inside
     * the history page (or in a chat-list preview). Replaying the ratchet for
     * the second copy fails ("invalid request to extend chain after it was
     * already closed") and used to replace good text with a placeholder, so
     * the first successful open is remembered here.
     */
    private static opened = new Map<string, string>();
    private static publishing = new Map<string, Promise<string>>();
    /** Drop cached lookups (logout / account switch). */
    static reset(): void {
        SignalClientService.reset();
        DeviceService.reset();
        this.publishing.clear();
        this.opened.clear();
        this.opening.clear();
        this.provisioning.clear();
        CryptoService.reset();
        // Clean up scheduled tasks
        for (const [, tasks] of scheduledTasks) {
            tasks.rotationCleanup();
            tasks.replenishCleanup();
        }
        scheduledTasks.clear();
    }

    /**
     * Initialise the identity key and advertise its public half.
     * Idempotent — republishing is skipped while the key is unchanged.
     * Also schedules signed pre-key rotation (every 7 days) and pre-key replenishment (when < 20 remain).
     */
    static async ensureIdentityPublished(userId: string, deviceId: number): Promise<string> {
        // The device id belongs to *this installation* and is allocated by the
        // server. Resolving it here means every caller (the realtime socket,
        // the sign-in flow) publishes under the same id — the id is part of
        // the Signal address, so a stale one would address the wrong key
        // material.
        const resolved = await DeviceService.ensureDevice(userId);
        const targetDeviceId = resolved > 0 ? resolved : deviceId;

        // SignalClientService handles its own identity key generation and publishing
        const key = `${userId}:${targetDeviceId}`;
        let pending = this.publishing.get(key);
        if (!pending) {
            pending = (async () => {
                // 1. Generate identity key pair if not exists
                // SignalClientService.publishPreKeyBundle handles identity key generation internally

                // 2. Generate signed pre-key with signature and 100+ one-time pre-keys
                // 3. Build and publish pre-key bundle via ApiService
                await SignalClientService.publishPreKeyBundle(userId, targetDeviceId, { preKeyCount: 100 });

                // 4. Also publish the legacy public key for compatibility
                const { publicKeyBase64: publicKey } = await CryptoService.initIdentityKey(userId);
                await ApiService.publishPublicKey(publicKey);

                // 5. Schedule signed pre-key rotation (every 7 days)
                const rotationCleanup = SignalClientService.scheduleSignedPreKeyRotation(userId, targetDeviceId);

                // 6. Schedule pre-key replenishment when < 20 remain (check every hour)
                const replenishCleanup = SignalClientService.schedulePreKeyReplenishment(userId, targetDeviceId, 20, 100);

                // Store cleanup functions for later
                scheduledTasks.set(key, { rotationCleanup, replenishCleanup });

                // Dispatch event to notify UI that pre-key bundle is published
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('e2ee:preKeyBundlePublished', {
                        detail: { userId, deviceId: targetDeviceId }
                    }));
                }

                return publicKey;
            })().catch(error => {
                this.publishing.delete(key);
                throw error;
            });
            this.publishing.set(key, pending);
        }
        return pending;
    }

    /**
     * Stop scheduled tasks for a specific user/device.
     * Called on logout or device revocation.
     */
    static stopScheduledTasks(userId: string, deviceId: number): void {
        const key = `${userId}:${deviceId}`;
        const tasks = scheduledTasks.get(key);
        if (tasks) {
            tasks.rotationCleanup();
            tasks.replenishCleanup();
            scheduledTasks.delete(key);
        }
    }

    /**
     * Direct chats between two humans are the only sealable conversations.
     *
     * The assistant is **not** a human: it is a service account with no
     * device and no key material on any client, so there is nobody on the
     * other end to hold a private key. A sealed message to it could never
     * be opened, and its answers are produced **by the server**, which has
     * to be able to read the conversation to answer at all. The assistant's
     * conversation is therefore spoken in the clear.
     */
    static isSealable(chat: Chat | null | undefined): boolean {
        return Boolean(
            chat &&
                chat.type === 'DIRECT' &&
                chat.peer_user?.id &&
                !chat.peer_user?.is_bot &&
                !chat.is_saved_messages
        );
    }

    /**
     * Seal an outgoing body for a direct or group chat.
     * @returns the envelope (base64), or '__PLAINTEXT__' when this chat cannot be sealed.
     * @throws if encryption fails for an E2EE-eligible chat (fail-closed).
     *
     * The call always settles: a peer that has not published its keys yet is
     * waited for, but only for a bounded time (see
     * {@link PEER_KEYS_WAIT_TIMEOUT_MS}). A seal that never settles loses the
     * message silently.
     */
    static async sealForChat(
        text: string,
        chat: Chat | null | undefined,
        myUserId: string,
        myDeviceId: number,
        options?: { allowPeerKeyWait?: boolean }
    ): Promise<string> {
        if (!text) {
            throw new Error('Empty message cannot be sealed');
        }

        // Mirror the server's own message cap; the server cannot check the length
        // of text it cannot read.
        if (text.length > 10000) {
            throw new Error('Message exceeds maximum length');
        }

        if (GroupE2EEService.isGroupChat(chat)) {
            try {
                // Distributes this device's chain (and ingests everyone else's) if
                // that has not happened yet. Safe to call on every send.
                await GroupE2EEService.ensureKeysForChat(chat!, myUserId);
                const envelope = await GroupE2EEService.encryptGroupMessage(chat!, myUserId, text);
                if (!envelope) throw new Error('Group encryption returned null');
                return envelope;
            } catch (err) {
                console.error('E2EE: group sealing failed', err);
                throw new Error('Failed to encrypt group message');
            }
        }

        if (!E2EEService.isSealable(chat)) {
            // Non‑sealable chats (e.g. non‑E2EE direct) are sent in the clear.
            // Caller will send plaintext when this returns the plain text marker.
            // We use a special sentinel to indicate "no encryption".
            return '__PLAINTEXT__';
        }

        const peerId = chat!.peer_user!.id;
        if (peerId === myUserId) {
            throw new Error('Cannot send message to self');
        }

        // Get peer's registered devices.
        //
        // A seal is produced once per recipient device, so the fan-out has to
        // stay bounded. The devices that are live right now are the ones that
        // can actually open the message; when none of them is, the most
        // recently seen device is used, so a message sent while the recipient
        // is briefly offline is still readable when they come back.
        //
        // The list is read fresh: it carries live presence, and a cached
        // snapshot can name a device that is gone while the one the recipient
        // is using is missing from it. A message sealed to the wrong device
        // cannot be recovered by the recipient.
        const peerDevices = await SignalClientService.listDevices(chat!.peer_user!.id, { forceRefresh: true });
        const activePeerDevices = SignalClientService.selectSealTargets(peerDevices);

        if (activePeerDevices.length === 0) {
            throw new Error('Peer has no active devices');
        }

        // Adopt the identity key the directory publishes *now* before sealing.
        // Without this, a pin learned from an earlier, stale read (for example
        // while decrypting history on login) would wedge the conversation until
        // the user re-verified by hand.
        const store = SignalProtocolStore.getInstance(myUserId, myDeviceId);

        // Verify trust for all peer devices.
        //
        // The unit of trust is the *device link*, not the account, so one
        // installation that cannot be trusted must not block delivery to the
        // peer's other installations: it is skipped with a loud warning
        // instead. The send still fails closed — if no device survives the
        // check, the message is not sent at all.
        const trustedDevices: typeof activePeerDevices = [];
        for (const peerDevice of activePeerDevices) {
          let remoteIdentityKey: ArrayBuffer | null = null;
          try {
            remoteIdentityKey = peerDevice.identityKey
                ? SignalClientService.decodeIdentityKey(peerDevice.identityKey)
                : await SignalClientService.getRemoteIdentityKey(myUserId, peerId, peerDevice.deviceId);
          } catch (err: any) {
            console.warn(`[E2EE] could not read the identity key of peer device ${peerDevice.deviceId}: ${err?.message ?? err}`);
            continue;
          }
          if (!remoteIdentityKey) {
              console.warn(`[E2EE] peer device ${peerDevice.deviceId} has no readable identity key — sealing for the remaining devices`);
              continue;
          }

          const accepted = await store.acceptPublishedIdentity(peerId, peerDevice.deviceId, remoteIdentityKey);
          if (!accepted) {
              console.warn(`[E2EE] peer device ${peerDevice.deviceId} changed identity after verification — sealing for the remaining devices. Re-verify that safety number to include it again.`);
              continue;
          }
          trustedDevices.push(peerDevice);
        }

        if (trustedDevices.length === 0) {
            throw new Error('No trusted device available for this peer');
        }

        // Outgoing seals always use Signal Protocol: the Double Ratchet provides
        // forward secrecy and post-compromise security. A cached stale key would
        // silently produce envelopes the peer can never open, so we ensure the
        // session is established and the key is fresh.
        try {
            // Establish sessions for all peer devices if needed (first contact).
            // A device that has been dropped in the meantime is skipped: it can
            // no longer open anything, and waiting for its key material would
            // wedge the send.
            const sealTargets: typeof activePeerDevices = [];
            for (const peerDevice of trustedDevices) {
                try {
                    await SignalClientService.ensureSession(myUserId, myDeviceId, peerId, peerDevice.deviceId);
                    sealTargets.push(peerDevice);
                } catch (err: any) {
                    if (err instanceof PeerDeviceGoneError) {
                        console.warn(`[E2EE] peer device ${peerDevice.deviceId} is gone — sealing for the remaining devices`);
                        SignalClientService.invalidatePeerDevices(peerId);
                        continue;
                    }
                    throw err;
                }
            }

            if (sealTargets.length === 0) {
                throw new Error('Peer has no reachable devices');
            }

            // Encrypt for each peer device separately
            const envelopes: Array<{deviceId: number; envelope: string}> = [];
            for (const peerDevice of sealTargets) {
                const remoteAddress = new SignalProtocolAddress(peerId, peerDevice.deviceId);
                try {
                    const envelope = await SignalClientService.encrypt(myUserId, myDeviceId, remoteAddress, text);
                    envelopes.push({ deviceId: peerDevice.deviceId, envelope });
                } catch (err: any) {
                    // A device whose session cannot be established must not cost
                    // the message its other recipients. The envelope is simply
                    // missing for that device; it stays readable on the others.
                    if (err instanceof PeerKeysNotPublishedError) throw err;
                    console.warn(`[E2EE] could not seal for peer device ${peerDevice.deviceId}: ${err?.message ?? err}`);
                }
            }

            if (envelopes.length === 0) {
                throw new Error('Peer has no reachable devices');
            }

            // Return multi-device envelope
            return btoa(JSON.stringify({ type: 'multi_device', senderDeviceId: myDeviceId, envelopes }));
        } catch (err: any) {
            // The peer has not published its pre-key bundle yet. That is a
            // legitimate transient state — the peer may still be coming
            // online — so the message waits for it, but only for a bounded
            // time.
            //
            // It used to be parked in a queue that nothing ever drained: the
            // promise never settled, the send path never learned that the
            // seal did not happen, and the message was silently lost — no
            // bubble, no error, no report. A wait that cannot end is a lost
            // message.
            if (err instanceof PeerKeysNotPublishedError) {
                if (options?.allowPeerKeyWait === false) {
                    console.error('E2EE: Signal sealing failed', err);
                    throw new Error(
                        'The recipient has not published encryption keys yet — message not sent'
                    );
                }
                console.warn(
                    `[E2EE] waiting up to ${Math.round(PEER_KEYS_WAIT_TIMEOUT_MS / 1000)}s for the keys of peer device ${err.peerDeviceId}`
                );
                return await E2EEService.sealWhenPeerKeysAppear(
                    err,
                    text,
                    chat,
                    myUserId,
                    myDeviceId
                );
            }
            console.error('E2EE: Signal sealing failed', err);
            throw new Error('Failed to encrypt message');
        }
    }

    /**
     * Wait for a peer that has not published its keys yet, then seal.
     *
     * The peer's bundle is re-read every couple of seconds until it appears
     * or the deadline passes. When it appears the seal is retried, and when
     * the deadline passes the send fails with a message the user can act on —
     * never with a promise that never settles.
     */
    private static async sealWhenPeerKeysAppear(
        missing: PeerKeysNotPublishedError,
        text: string,
        chat: Chat | null | undefined,
        myUserId: string,
        myDeviceId: number
    ): Promise<string> {
        const deadline = Date.now() + PEER_KEYS_WAIT_TIMEOUT_MS;

        for (;;) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                throw new Error(
                    'The recipient has not published encryption keys yet — message not sent'
                );
            }

            await new Promise((resolve) =>
                setTimeout(resolve, Math.min(PEER_KEYS_POLL_INTERVAL_MS, remaining))
            );

            try {
                // A single bundle read is enough to tell whether the peer is
                // ready; the session is built as a side effect.
                await SignalClientService.ensureSession(
                    myUserId,
                    myDeviceId,
                    missing.peerUserId,
                    missing.peerDeviceId
                );
            } catch (err: any) {
                if (err instanceof PeerKeysNotPublishedError) {
                    // Still not published — keep waiting.
                    continue;
                }
                if (err instanceof PeerDeviceGoneError) {
                    // The device was evicted from the account. The seal skips
                    // it and produces an envelope for the devices that are
                    // still there, so there is nothing to wait for.
                    return E2EEService.sealForChat(text, chat, myUserId, myDeviceId, {
                        allowPeerKeyWait: false,
                    });
                }
                // Any other failure (the network is down, the directory is
                // unreachable) may still clear up, so the wait continues.
                console.warn(
                    `[E2EE] could not reach the keys of peer device ${missing.peerDeviceId}: ${err?.message ?? err}`
                );
                continue;
            }

            // The keys are there now: seal for real. The wait is not allowed
            // to start again, so a peer that keeps losing its bundle fails
            // instead of looping.
            return E2EEService.sealForChat(text, chat, myUserId, myDeviceId, {
                allowPeerKeyWait: false,
            });
        }
    }

    /**
     * Open a sealed message in place, writing the result to `content_text`.
     *
     * Key ownership: the shared secret comes from Signal Double Ratchet, so the
     * key to look up is the **other participant**, which is the sender for inbound
     * messages and the chat peer for messages this user sent.
     * Using the sender's key unconditionally would fail on your own history.
     */
    static async decryptIncoming(
        message: Message, myUserId: string, myDeviceId: number,
        peerUserId?: string | null, chat?: Chat | null,
        options?: { provisionGroupKeys?: boolean }
    ): Promise<void> {
        if (!message.ciphertext_payload || message.content_text) return;

        // The device id is part of the Signal address: the envelope is looked
        // up by it, and so is the session that opens it. A caller that passes
        // a stale id — the default of 1, or the id of a previously signed-in
        // account — therefore looks for an envelope that was never addressed
        // to this installation and reports "no envelope for this device".
        // The id the server confirmed for this account is authoritative.
        const resolvedDeviceId = DeviceService.getResolvedDeviceId(myUserId);
        if (resolvedDeviceId && resolvedDeviceId !== myDeviceId) {
            console.warn(
                `[E2EE] device id mismatch for ${myUserId}: using ${resolvedDeviceId} instead of ${myDeviceId}`
            );
            myDeviceId = resolvedDeviceId;
        }

        const mayProvision = options?.provisionGroupKeys !== false;
        const cacheKey = `${myUserId}:${myDeviceId}:${message.id}:${message.ciphertext_payload}`;

        const known = this.opened.get(cacheKey);
        if (known) {
            message.content_text = known;
            return;
        }

        // Phase 1 — open the message. Shared by every caller, because opening
        // advances ratchet state and a second open of the same message fails.
        let pending = this.opening.get(cacheKey);
        if (!pending) {
            pending = this.openMessage(
                message, myUserId, myDeviceId, cacheKey, peerUserId
            ).finally(() => this.opening.delete(cacheKey));
            this.opening.set(cacheKey, pending);
        }
        let opened = await pending;

        // Phase 2 — only the conversation pane may fetch missing group keys and
        // retry. The retry is safe because phase 1 failed *without* consuming
        // any key, and it is single-flight for the same reason phase 1 is.
        if (
            mayProvision &&
            !isPlaintext(opened) &&
            chat &&
            CryptoService.isGroupEnvelope(message.ciphertext_payload)
        ) {
            opened = await this.provisionGroupMessage(message, myUserId, chat, cacheKey);
        }

        message.content_text = opened;
    }

    /**
     * Open one message and remember the result.
     *
     * Never throws: a body that cannot be opened keeps its placeholder, and
     * every caller waiting on the same message sees the same outcome.
     */
    private static async openMessage(
        message: Message, myUserId: string, myDeviceId: number,
        cacheKey: string, peerUserId?: string | null
    ): Promise<string> {
        try {
            await this.decryptIncomingOnce(message, myUserId, myDeviceId, peerUserId);
        } catch (err: any) {
            console.warn(
                '[E2EE] failed to open message:',
                message.id,
                err?.message ?? String(err)
            );
            message.content_text = '[Unable to decrypt this message]';
        }

        const opened = message.content_text ?? '[Encrypted message]';
        if (isPlaintext(opened)) {
            // Cap the cache: this is a per-session convenience, not a store.
            if (this.opened.size > 5000) this.opened.clear();
            this.opened.set(cacheKey, opened);
            try {
                await offlineStorage.saveMessageLocally(message);
            } catch {
                // A local-cache write failure must not lose the plaintext.
            }
        }
        return opened;
    }

    /**
     * Fetch the members' published sender chains and retry the open.
     *
     * Only the conversation pane does this — the chat-list preview deliberately
     * stays local, because provisioning every group on every refresh drains
     * the API rate-limit bucket.
     */
    private static async provisionGroupMessage(
        message: Message, myUserId: string, chat: Chat, cacheKey: string
    ): Promise<string> {
        let pending = this.provisioning.get(cacheKey);
        if (!pending) {
            pending = (async () => {
                try {
                    return await GroupE2EEService.openGroupMessageWithRetry(
                        message.ciphertext_payload!,
                        chat,
                        myUserId,
                        // The body and the group chain that spends this
                        // message's key become durable together.
                        async (body) => {
                            message.content_text = body;
                            return (txn: IDBTransaction) =>
                                offlineStorage.writeMessageInTransaction(txn, message);
                        }
                    );
                } catch {
                    return null;
                }
            })().finally(() => this.provisioning.delete(cacheKey));
            this.provisioning.set(cacheKey, pending);
        }

        const plain = await pending;
        if (!plain) {
            return message.content_text ?? '[Encrypted message — key unavailable]';
        }

        message.content_text = plain;
        if (this.opened.size > 5000) this.opened.clear();
        this.opened.set(cacheKey, plain);
        try {
            await offlineStorage.saveMessageLocally(message);
        } catch {
            // A local-cache write failure must not lose the plaintext.
        }
        return plain;
    }

    private static async decryptIncomingOnce(
        message: Message,
        myUserId: string,
        myDeviceId: number,
        peerUserId?: string | null
    ): Promise<void> {
        const payload = message.ciphertext_payload;
        if (!payload || message.content_text) return;

        // Group messages carry their own sender and ratchet iteration, so they take
        // a different path and never touch the peer-key lookup below.
        if (CryptoService.isGroupEnvelope(payload)) {
            // No key provisioning here: the open is shared by every caller, and
            // only the conversation pane may fetch the members' published chains
            // (and retry) — see `provisionGroupMessage`.
            const plain = await GroupE2EEService.decryptGroupMessage(
                payload,
                message.chat_id,
                myUserId,
                // The body and the group chain that spends this message's key
                // become durable together — the message key is single-use as
                // well.
                async (body) => {
                    message.content_text = body;
                    return (txn: IDBTransaction) =>
                        offlineStorage.writeMessageInTransaction(txn, message);
                }
            );
            message.content_text = plain ?? '[Encrypted message — key unavailable]';
            return;
        }

        const cached = (await offlineStorage.getLocalMessages(message.chat_id)).find(m =>
            (m.ciphertext_payload === payload && m.sender_id === message.sender_id));
        if (cached?.content_text && !/^\[(Encrypted|Unable|Untrusted|No envelope)/.test(cached.content_text)) {
            message.content_text = cached.content_text;
            return;
        }
        if (message.sender_id === myUserId) {
            message.content_text = '[Encrypted message — local history unavailable]';
            return;
        }

        const keyOwnerId = message.sender_id === myUserId ? peerUserId : message.sender_id;
        if (!keyOwnerId) {
            message.content_text = '[Encrypted message]';
            return;
        }

        // Check if this is a multi-device envelope
        let envelopeData: any;
        try {
            envelopeData = JSON.parse(atob(payload));
        } catch {
            envelopeData = null;
        }

        // Handle multi-device envelope
        let currentPayload = payload;
        const senderDeviceId = Number.isInteger(envelopeData?.senderDeviceId) && envelopeData.senderDeviceId > 0
            ? envelopeData.senderDeviceId : 1;
        if (envelopeData && envelopeData.type === 'multi_device' && envelopeData.envelopes) {
            // Find the envelope for our device
            const myEnvelope = envelopeData.envelopes.find((e: any) => e.deviceId === myDeviceId);
            if (!myEnvelope) {
                message.content_text = '[No envelope for this device]';
                return;
            }
            currentPayload = myEnvelope.envelope;
        }

        try {
            const envelope = JSON.parse(atob(currentPayload));
            if (![1, 3].includes(envelope.type) || !Array.isArray(envelope.body)) throw new Error('Invalid envelope');
        } catch {
            message.content_text = '[Unable to decrypt this message]';
            return;
        }

        // Direct messages: use Signal Protocol Double Ratchet decryption.
        try {
            const remoteAddress = new SignalProtocolAddress(keyOwnerId, senderDeviceId);

            // Verify the sender's identity key is trusted before decrypting
            const remoteIdentityKey = await SignalClientService.getRemoteIdentityKey(myUserId, keyOwnerId, senderDeviceId);
            if (!remoteIdentityKey) {
                message.content_text = '[Untrusted identity — no public key]';
                return;
            }

            // Adopt the directory's current key for this sender before
            // decrypting, so libsignal's own check (which sees the key inside
            // the envelope) passes for live traffic. Ciphertext sealed under a
            // previous identity key stays unreadable, which is expected.
            const store = SignalProtocolStore.getInstance(myUserId, myDeviceId);
            const accepted = await store.acceptPublishedIdentity(keyOwnerId, senderDeviceId, remoteIdentityKey);

            if (!accepted) {
                // Only reachable for a peer whose safety number was explicitly
                // verified and whose key has since changed. Re-verifying adopts
                // the new key and clears this.
                message.content_text = '[Untrusted identity — re-verify the safety number]';
                return;
            }

            // A plain message can arrive before the pre-key message that
            // establishes the session: the two travel as separate frames and
            // the identity lookup in front of the open is asynchronous, so
            // the order they reach the cipher is not the order they were
            // sent. The cipher then reports an opaque error for a message
            // that opens perfectly well once the session exists — so the
            // open is retried, briefly and only while the failure says
            // "not yet". The wait happens outside the session queue, so the
            // pre-key message waiting behind it is still processed.
            message.content_text = await openWithRetry(() =>
                SignalClientService.decrypt(
                    myUserId,
                    myDeviceId,
                    remoteAddress,
                    currentPayload,
                    // The body and the ratchet that spends this message's key
                    // become durable *together*. Otherwise a page that dies in
                    // between leaves a ratchet that moved past a message whose
                    // body was never stored — and a Signal message key is
                    // single-use, so that body could never be read again.
                    async (plaintext) => {
                        message.content_text = plaintext;
                        return (txn: IDBTransaction) =>
                            offlineStorage.writeMessageInTransaction(txn, message);
                    }
                )
            );
        } catch (err) {
            // Stale session, tampered ciphertext, or a peer whose Signal identity
            // key no longer matches this device's session state. Ciphertext from
            // before a rotation is unrecoverable (documented v1 trade-off).
            console.warn(
                '[E2EE] direct decrypt failed:',
                message.id,
                (err as any)?.name ?? 'Error',
                (err as any)?.message ?? String(err)
            );
            message.content_text = '[Unable to decrypt this message]';
        }
    }

    /**
     * Whether this chat is one we can actually seal, so the UI can state it
     * truthfully instead of showing a badge on every conversation.
     */
    static async sealEdit(message: Message, text: string, chat: Chat, user: string, device: number) {
      const previous = message.ciphertext_payload;
      if (!previous || message.sender_id !== user || message.chat_id !== chat.id || !text.trim()) {
        throw new Error('This message cannot be edited');
      }
      const next = await this.sealForChat(text, chat, user, device);
      if (!next || next === '__PLAINTEXT__' || next === previous) throw new Error('Cannot encrypt edit');
      // The originating device cannot open its own outgoing Signal envelope.
      // Only a matching confirmed version can retrieve this text.
      if (this.opened.size > 5000) this.opened.clear();
      this.opened.set(`${user}:${device}:${message.id}:${next}`, text);
      return {previous_ciphertext_payload: previous, ciphertext_payload: next};
    }

    static canSeal(chat: Chat | null | undefined): boolean {
        if (GroupE2EEService.isGroupChat(chat)) return true;
        return E2EEService.isSealable(chat);
    }

    /**
     * Open a batch of messages, e.g. loaded history.
     */
    static async decryptAll(
        messages: Message[],
        myUserId: string,
        myDeviceId: number,
        peerUserId?: string | null,
        chat?: Chat | null
    ): Promise<Message[]> {
        await Promise.all(
            messages.map((m) => E2EEService.decryptIncoming(m, myUserId, myDeviceId, peerUserId, chat))
        );
        return messages;
    }

    /** True if any message in the list is still sealed (needs decryption). */
    static hasSealed(messages: Message[]): boolean {
        return messages.some(
            (m) =>
                !m.content_text &&
                (CryptoService.isEnvelope(m.ciphertext_payload) ||
                    CryptoService.isGroupEnvelope(m.ciphertext_payload))
        );
    }

    // =============================================================================
    // History Transfer Methods
    // =============================================================================

    /**
     * The private half of the ephemeral key pair of a transfer.
     *
     * The private half never leaves this device — not to the server, not to
     * the peer. It is what lets the device derive the transfer key later,
     * after the peer has published its own ephemeral public key.
     */
    private static async getTransferEphemeralPrivateKey(
        transferId: string,
        isSource: boolean
    ): Promise<Uint8Array | null> {
        const record = await offlineStorage.getHistoryTransfer(transferId);
        if (!record) return null;
        const raw = isSource ? record.sourceEphemeralPrivKey : record.destEphemeralPrivKey;
        if (!raw) return null;
        const bytes = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw as number[]);
        return bytes.length === 32 ? bytes : null;
    }

    /**
     * The Ed25519 identity private key of this installation.
     *
     * The identity key is the *signing* key of the account; the ephemeral
     * key pair of a transfer is the *key-agreement* key. They are different
     * keys for different jobs and must not be confused: an Ed25519 identity
     * key cannot be used for X25519 agreement.
     */
    private static async getIdentityPrivateKey(
        myUserId: string,
        myDeviceId: number
    ): Promise<ArrayBuffer> {
        const deviceId = DeviceService.getResolvedDeviceId(myUserId) ?? myDeviceId;
        const store = SignalProtocolStore.getInstance(myUserId, deviceId);
        const identityKeyPair = await store.getIdentityKeyPair();
        if (!identityKeyPair) {
            throw new Error('Identity key not found');
        }
        return identityKeyPair.privKey;
    }

    /**
     * Initiate a history transfer from this device to another device.
     *
     * The source device generates its **own** ephemeral X25519 key pair and
     * hands the server the public half. The server never sees a private
     * half, so it cannot open a batch even though it relays them.
     *
     * The source also signs the server's challenge with its Ed25519 identity
     * key. The destination signs the same challenge, so the server
     * authenticates both ends — and the destination can check the source's
     * signature locally instead of trusting a pasted blob.
     */
    static async initiateHistoryTransfer(
        myUserId: string,
        myDeviceId: number,
        destUserId: string,
        destDeviceId: number,
        policy: { include_groups?: boolean; include_direct?: boolean; date_range?: { start?: string; end?: string } | null } = { include_groups: true, include_direct: true, date_range: null }
    ): Promise<{
        transferId: string;
        challenge: string; // base64
        sourceEphemeralPubKey: string; // base64
        expiresAt: string;
    }> {
        const deviceId = DeviceService.getResolvedDeviceId(myUserId) ?? myDeviceId;

        const ephemeral = await generateTransferEphemeralKeyPair();
        const sourceEphemeralPubKey = bytesToBase64(ephemeral.publicKey);

        const response = await ApiService.initiateHistoryTransfer(
            myUserId,
            deviceId,
            destUserId,
            destDeviceId,
            {
                include_groups: policy.include_groups ?? true,
                include_direct: policy.include_direct ?? true,
                date_range: policy.date_range ?? null
            },
            sourceEphemeralPubKey
        );

        const now = new Date().toISOString();
        await offlineStorage.saveHistoryTransfer({
            transferId: response.transferId,
            userId: myUserId,
            role: 'source',
            status: 'pending',
            partnerUserId: destUserId,
            partnerDeviceId: destDeviceId,
            myDeviceId: deviceId,
            sourceEphemeralPubKey: Array.from(ephemeral.publicKey),
            sourceEphemeralPrivKey: Array.from(ephemeral.privateKey),
            policy: {
                include_groups: policy.include_groups ?? true,
                include_direct: policy.include_direct ?? true,
                date_range: policy.date_range ?? null
            },
            totalBatches: 0,
            currentBatch: 0,
            createdAt: now,
            updatedAt: now
        });

        // Sign the server's challenge with the identity key, so the server
        // authenticates the source as well as the destination.
        const identityPrivateKey = await E2EEService.getIdentityPrivateKey(myUserId, deviceId);
        const challenge = base64ToBytes(response.challenge);
        const signature = await signTransferChallenge(identityPrivateKey, challenge);
        await ApiService.signHistoryTransferChallenge(response.transferId, bytesToBase64(signature));

        return {
            transferId: response.transferId,
            challenge: response.challenge,
            sourceEphemeralPubKey: response.sourceEphemeralPubKey,
            expiresAt: response.expiresAt
        };
    }

    /**
     * Authorize a history transfer on the destination device.
     *
     * The destination generates its own ephemeral key pair, signs the
     * challenge with its Ed25519 identity key and publishes the **public**
     * half. The source reads that public half from the server's status and
     * derives the same transfer key from its own private half.
     *
     * The source's ephemeral public key is read from the **server**, not from
     * the pasted code: the server's copy is the one the source actually
     * published, and a pasted blob is only a hint. The source's signature
     * over the challenge is checked against the identity key the directory
     * publishes for the source device, so a substituted blob is refused.
     */
    static async authorizeHistoryTransfer(
        myUserId: string,
        myDeviceId: number,
        transferId: string,
        challengeB64: string,
        sourceEphemeralPubKeyB64: string
    ): Promise<{
        signature: string; // base64
        destEphemeralPubKey: string; // base64
        sourceEphemeralPubKey: string; // base64
    }> {
        const deviceId = DeviceService.getResolvedDeviceId(myUserId) ?? myDeviceId;

        const status = await ApiService.getHistoryTransferStatus(transferId);
        if (!status) {
            throw new Error('Transfer not found');
        }
        if (status.destUserId !== myUserId) {
            throw new Error('This transfer is not addressed to this account');
        }
        if (!status.sourceEphemeralPubKey) {
            throw new Error('The source did not publish an ephemeral key');
        }
        if (!status.sourceChallengeSignature) {
            throw new Error('The source has not signed the challenge yet');
        }

        // Authenticate the source locally: the signature over the challenge
        // must hold against the identity key the directory publishes for the
        // source device.
        const sourceIdentity = await ApiService.getDeviceIdentity(
            status.sourceUserId,
            status.sourceDeviceId
        );
        const sourceIdentityKey = base64ToBytes(sourceIdentity.identity.identityKey);
        const sourceSignature = base64ToBytes(status.sourceChallengeSignature);
        const sourceIsAuthentic = await verifyTransferChallengeSignature(
            sourceIdentityKey,
            base64ToBytes(challengeB64),
            sourceSignature
        );
        if (!sourceIsAuthentic) {
            throw new Error('The source device did not sign this transfer correctly');
        }

        const ephemeral = await generateTransferEphemeralKeyPair();
        const destEphemeralPubKey = bytesToBase64(ephemeral.publicKey);

        const identityPrivateKey = await E2EEService.getIdentityPrivateKey(myUserId, deviceId);
        const signature = await signTransferChallenge(identityPrivateKey, base64ToBytes(challengeB64));
        const signatureB64 = bytesToBase64(signature);

        const now = new Date().toISOString();
        await offlineStorage.saveHistoryTransfer({
            transferId,
            userId: myUserId,
            role: 'dest',
            status: 'approved',
            partnerUserId: status.sourceUserId,
            partnerDeviceId: status.sourceDeviceId,
            myDeviceId: deviceId,
            sourceEphemeralPubKey: Array.from(base64ToBytes(status.sourceEphemeralPubKey)),
            destEphemeralPubKey: Array.from(ephemeral.publicKey),
            destEphemeralPrivKey: Array.from(ephemeral.privateKey),
            challengeSignature: Array.from(signature),
            policy: {
                include_groups: true,
                include_direct: true,
                date_range: null
            },
            totalBatches: 0,
            currentBatch: 0,
            createdAt: now,
            updatedAt: now
        });

        await ApiService.authorizeHistoryTransfer(transferId, signatureB64, destEphemeralPubKey);

        return {
            signature: signatureB64,
            destEphemeralPubKey,
            sourceEphemeralPubKey: status.sourceEphemeralPubKey
        };
    }

    /**
     * Derive the transfer key of a transfer.
     *
     * Both devices derive the same key from their own ephemeral private key
     * and the peer's ephemeral public key:
     *
     *   shared   = X25519(my_ephemeral_private, peer_ephemeral_public)
     *   transfer = HKDF-SHA256(salt = transfer_id, IKM = shared,
     *                          info = "history-transfer-v1", length = 64)
     *
     * The identity keys take no part in the agreement — an Ed25519 identity
     * key cannot be used for X25519. They authenticate the exchange instead.
     */
    static async deriveHistoryTransferKey(
        myUserId: string,
        myDeviceId: number,
        transferId: string,
        isSource: boolean
    ): Promise<Uint8Array> {
        const deviceId = DeviceService.getResolvedDeviceId(myUserId) ?? myDeviceId;

        const ownPrivateKey = await E2EEService.getTransferEphemeralPrivateKey(transferId, isSource);
        if (!ownPrivateKey) {
            throw new Error('The ephemeral key of this transfer is not available on this device');
        }

        const status = await ApiService.getHistoryTransferStatus(transferId);
        if (!status) {
            throw new Error('Transfer not found');
        }

        const peerPublicKeyB64 = isSource ? status.destEphemeralPubKey : status.sourceEphemeralPubKey;
        if (!peerPublicKeyB64) {
            throw new Error('The other device has not published its ephemeral key yet');
        }

        const sharedSecret = await computeTransferSharedSecret(
            ownPrivateKey,
            base64ToBytes(peerPublicKeyB64)
        );
        const transferKey = await deriveTransferKey(transferId, sharedSecret);

        const record = await offlineStorage.getHistoryTransfer(transferId);
        if (record) {
            await offlineStorage.saveHistoryTransfer({
                ...record,
                transferKey: Array.from(transferKey),
                updatedAt: new Date().toISOString()
            });
        }

        return transferKey;
    }

    /**
     * Export message history for transfer.
     *
     * The local cache is the source: only the bodies this device can actually
     * read are exported. A message whose body is still a placeholder — a
     * group whose sender chain is not published here, a message addressed to
     * another installation — is **left out** and counted, because shipping
     * the placeholder would put a message on the new device that reads like a
     * real one.
     */
    static async exportHistoryForTransfer(
        myUserId: string,
        myDeviceId: number,
        transferId: string,
        policy: { include_groups?: boolean; include_direct?: boolean; date_range?: { start?: string; end?: string } | null }
    ): Promise<{ batches: TransferBatchPayload[]; skipped: number }> {
        const includeGroups = policy.include_groups ?? true;
        const includeDirect = policy.include_direct ?? true;

        // The chat list carries the type of every conversation, which is what
        // the groups/direct policy is about.
        const { chats } = await ApiService.getChats();
        const wanted = chats.filter((chat) =>
            chat.type === 'DIRECT' ? includeDirect : includeGroups
        );

        const start = policy.date_range?.start
            ? new Date(policy.date_range.start).getTime()
            : null;
        const end = policy.date_range?.end
            ? new Date(policy.date_range.end).getTime()
            : null;

        const transferMessages: TransferMessage[] = [];
        let skipped = 0;

        for (const chat of wanted) {
            let local: Message[];
            try {
                local = await offlineStorage.getLocalMessages(chat.id);
            } catch {
                continue;
            }

            const inRange = local.filter((m) => {
                const at = new Date(m.created_at).getTime();
                if (Number.isNaN(at)) return false;
                if (start !== null && at < start) return false;
                if (end !== null && at > end) return false;
                return true;
            });
            if (inRange.length === 0) continue;

            // Open what is still sealed. A message the cache already holds a
            // body for is returned untouched.
            await E2EEService.decryptAll(
                inRange,
                myUserId,
                myDeviceId,
                chat.type === 'DIRECT' ? chat.peer_user?.id ?? null : null,
                chat
            );

            for (const m of inRange) {
                const body = m.content_text;
                if (!isPlaintext(body)) {
                    skipped += 1;
                    continue;
                }
                transferMessages.push({
                    message_id: m.id,
                    chat_id: m.chat_id,
                    sender_id: m.sender_id,
                    type: m.type || 'TEXT',
                    content: body,
                    timestamp: m.created_at,
                    reply_to: m.reply_to_message_id ?? null,
                    forwarded_from: m.forwardedFrom?.messageId
                        ? {
                            message_id: m.forwardedFrom.messageId,
                            sender_id: m.forwardedFrom.senderId ?? m.sender_id
                        }
                        : null
                });
            }
        }

        const batchSize = 100;
        const totalBatches = Math.ceil(transferMessages.length / batchSize);
        const batches: TransferBatchPayload[] = [];
        for (let i = 0; i < transferMessages.length; i += batchSize) {
            batches.push({
                batch_seq: Math.floor(i / batchSize),
                total_batches: totalBatches,
                messages: transferMessages.slice(i, i + batchSize)
            });
        }

        return { batches, skipped };
    }

    /**
     * Encrypt and send a history batch to the destination device.
     *
     * The envelope is sealed as it is: `total_batches` travels **inside** the
     * encrypted plaintext, because mutating the envelope after the
     * encryption would change bytes the receiver cannot authenticate.
     */
    static async sendHistoryBatch(
        myUserId: string,
        myDeviceId: number,
        transferId: string,
        batchSeq: number,
        batch: TransferBatchPayload,
        transferKey: Uint8Array
    ): Promise<void> {
        const envelope = await encryptTransferBatch(transferId, batchSeq, batch, transferKey);

        await ApiService.sendHistoryBatch(
            transferId,
            batchSeq,
            envelope,
            batch.messages.length,
            batch.total_batches
        );

        const record = await offlineStorage.getHistoryTransfer(transferId);
        if (record) {
            await offlineStorage.saveHistoryTransfer({
                ...record,
                currentBatch: batchSeq + 1,
                totalBatches: batch.total_batches,
                updatedAt: new Date().toISOString()
            });
        }
    }

    /**
     * Receive and decrypt a history batch on the destination device.
     */
    static async receiveHistoryBatch(
        myUserId: string,
        myDeviceId: number,
        transferId: string,
        envelopeB64: string,
        expectedBatchSeq: number,
        transferKey: Uint8Array
    ): Promise<TransferBatchPayload> {
        return decryptTransferBatch(envelopeB64, transferId, expectedBatchSeq, transferKey);
    }

    /**
     * Import decrypted history messages into local database.
     */
    static async importHistoryBatch(
        myUserId: string,
        myDeviceId: number,
        batch: { messages: TransferMessage[] }
    ): Promise<void> {
        const messages = batch.messages.map(m => ({
            id: m.message_id,
            chat_id: m.chat_id,
            sender_id: m.sender_id,
            reply_to_message_id: m.reply_to ?? undefined,
            type: m.type as MessageType,
            content_text: m.content,
            created_at: m.timestamp,
            forwardedFrom: m.forwarded_from ? {
                messageId: m.forwarded_from.message_id,
                senderId: m.forwarded_from.sender_id,
            } : undefined,
            ciphertext_payload: undefined,
            is_deleted: false,
            is_edited: false,
            is_pinned: false,
            status: 'READ' as const
        }));

        await offlineStorage.saveMessagesLocally(messages);
    }

    /**
     * Acknowledge receipt of a history batch.
     */
    static async acknowledgeHistoryBatch(
        transferId: string,
        batchSeq: number,
        success: boolean
    ): Promise<void> {
        await ApiService.acknowledgeHistoryBatch(transferId, batchSeq, success);
    }

    /**
     * Complete the history transfer.
     */
    static async completeHistoryTransfer(
        myUserId: string,
        myDeviceId: number,
        transferId: string
    ): Promise<void> {
        await ApiService.completeHistoryTransfer(transferId);

        const record = await offlineStorage.getHistoryTransfer(transferId);
        if (record) {
            await offlineStorage.saveHistoryTransfer({
                ...record,
                status: 'completed',
                updatedAt: new Date().toISOString()
            });
        }
    }

    /**
     * Cancel a history transfer.
     */
    static async cancelHistoryTransfer(
        myUserId: string,
        myDeviceId: number,
        transferId: string
    ): Promise<void> {
        await ApiService.cancelHistoryTransfer(transferId);

        // Clean up local transfer state
        await offlineStorage.deleteHistoryTransfer(transferId);
    }

    /**
     * Get all pending/active transfers for the current user.
     */
    static async getActiveTransfers(myUserId: string): Promise<Array<{
        transferId: string;
        role: 'source' | 'dest';
        status: string;
        partnerUserId: string;
        partnerDeviceId: number;
        createdAt: string;
        progress: { current: number; total: number };
    }>> {
        const transfers = await offlineStorage.getHistoryTransfersByUser(myUserId);
        return transfers.map(t => ({
            transferId: t.transferId,
            role: t.role,
            status: t.status,
            partnerUserId: t.partnerUserId,
            partnerDeviceId: t.partnerDeviceId,
            createdAt: t.createdAt,
            progress: { current: t.currentBatch, total: t.totalBatches }
        }));
    }
}
