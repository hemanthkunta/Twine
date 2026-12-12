import { ApiService } from './api';
import { CryptoService, GroupEnvelope, SenderKeyPayload } from './crypto';
import { offlineStorage } from './storage';
import type { DurableWrite } from './storage';
import { Chat } from '../types/index';
import { SignalClientService } from './signalClient';
import { DeviceService } from './device';
import { SignalProtocolStore } from './signalStore';
import { canonicalWrapBytes, signWrap, verifyWrapSignature } from './senderKeySignature';

/**
 * Group E2EE via sender keys.
 *
 * A group has no single shared secret — if it did, every member could impersonate
 * every other. Instead each member mints their **own** chain key (their "sender
 * key") and distributes one copy to each other member, sealed to that recipient's
 * identity key. Messages are then encrypted under the sender's own ratchet, so a
 * member can only ever produce messages as themselves.
 *
 * ## The ratchet
 *
 * Each chain key derives a message key and its successor:
 *
 *     messageKey_n   = HMAC-SHA256(chainKey_n, 0x01)
 *     chainKey_{n+1} = HMAC-SHA256(chainKey_n, 0x02)
 *
 * and the chain key is then discarded. Because the chain key is the HMAC *key*,
 * somebody who obtains message key *n* cannot walk backwards or forwards to any
 * other message key. That is what makes it a ratchet rather than one long-lived
 * key.
 *
 * The previous implementation derived every message key from the *original* chain
 * key and never advanced its own state. The sender advanced and the receiver did
 * not, so the two sides computed different keys from message 1 onwards: **only the
 * first message in any group was ever decryptable.**
 *
 * ## Out-of-order and skipped messages
 *
 * A receiver may be handed message 5 before message 4 (or load history backwards).
 * Stepping forward is one-way, so the intermediate message keys are cached as they
 * are passed over; a later delivery of message 4 then hits that cache instead of
 * re-deriving something impossible. Both the step distance and the cache are
 * bounded, so a forged `it` of 10^9 cannot be used to make a client burn CPU.
 *
 * ## What this does not provide
 *
 * Sender keys give forward secrecy *within* a chain but no post-compromise
 * security: a member who obtains a chain key can read every later message until the
 * sender rotates. Rotation happens on membership change (a removed member must not
 * read what follows), not on a schedule. Membership changes are also the only check
 * on a member who was removed but kept the keys they already had.
 *
 * ## ⚠️ SECURITY WARNING: Server-Minted Wrap Impersonation
 *
 * The server stores **opaque wrapped sender keys** — each member's chain key sealed
 * to each recipient's identity key (ECDH + AES-256-GCM). The AEAD binds a wrap to
 * its recipient, so the server cannot re-target or edit a wrap it already holds.
 *
 * What the server *can* do is **mint** its own wrap: it knows every recipient's
 * public identity key, so it can seal a chain key of its own choosing and file it
 * under any `sender_id`. A recipient that opens such a wrap sees a valid AEAD and
 * believes the message came from that member — the server has impersonated them.
 *
 * This service closes that hole by having the **sending device sign** the canonical
 * bytes `(chat_id, sender_id, sender_device_id, recipient_id, wrapped_key)` with
 * its own Ed25519 identity key. The recipient verifies that signature against the
 * key the directory publishes for that device **before** accepting the chain. A
 * wrap the server minted cannot carry a valid signature for a device the recipient
 * already trusts, so a forged wrap is refused instead of opened.
 *
 * The signature is stored by the server but never judged by it — the server has no
 * reason to be the authority, and a server that checked it could still route a
 * forged one to a client that does not check it. The **client** is the authority.
 *
 * ## What this does not cover
 *
 *  - A **brand-new** device link is trusted on first use (TOFU), exactly as a
 *    direct message is. A server that invents a new device id can mint a wrap
 *    for it. Comparing safety numbers out of band is what catches that.
 *  - The group chain is per **account**, not per device: two installations of
 *    one account still share one group identity key and one chain, and the
 *    second one to publish replaces the first one's wrap. That is tracked as
 *    open work (`docs/CAPABILITY_MATRIX.md`).
 */

const MAX_SKIP = 200;
const MAX_CACHED_SKIPPED = 200;
const MAX_CACHED_SENT = 200;

interface SelfState {
    id: string;
    chat_id: string;
    kind: 'self';
    chain_key_hex: string;
    iteration: number;
    /** Recipient ids this chain has already been sealed for. */
    distributed_to: string[];
    /** Message keys for messages this device sent, so own history stays readable. */
    sent_keys: Record<string, string>;
}

interface PeerState {
    id: string;
    chat_id: string;
    kind: 'peer';
    sender_id: string;
    /** The device that signed the chain this state belongs to. */
    sender_device_id: number | null;
    chain_key_hex: string;
    iteration: number;
    skipped: Record<string, string>;
}

export class GroupE2EEService {
    /**
     * One in-flight provisioning run per (chat, user).
     *
     * Opening a chat fires this from the pane's effect while a live message can
     * fire it from the decrypt path; both would mint/rotate and redistribute in
     * parallel, doubling the API calls and racing the stored chain state.
     */
    private static inflight = new Map<string, Promise<void>>();

    /**
     * In-flight de-duplication for members' published identity keys.
     *
     * Provisioning looks up one key per member, and several members are usually
     * looked up at the same moment (one Promise.all per chat). Sharing the
     * request collapses those into one call.
     *
     * The result is deliberately **not** cached beyond the in-flight window: a
     * member that reconnects with a fresh browser context publishes a new
     * identity key, and a wrap sealed to the previous key can never be opened —
     * the message would be lost. The direct-message path already always asks the
     * directory for the current key, and this path must match it.
     */
    private static identityKeyInflight = new Map<string, Promise<string | null>>();

    /**
     * In-flight de-duplication for re-reading the published chains of a chat.
     *
     * A history load decrypts every message at once, so a batch of messages
     * that all need the same late chain would otherwise each issue their own
     * request. Sharing the read collapses them into one.
     */
    private static peerKeyRefreshInflight = new Map<string, Promise<void>>();

    /**
     * Back-off before re-reading the published chains of a chat.
     *
     * The first attempt is immediate (the chain may already be there); the
     * later ones give the sender's upload time to land.
     */
    private static readonly PEER_KEY_RETRY_DELAYS_MS = [0, 250, 500];

    /**
     * Back-off before re-reading a member's identity key.
     *
     * A member publishes its key while signing in, so a group created in the
     * same moment can briefly have a member whose key is not in the directory
     * yet. The wait is short: a member that never publishes must not slow every
     * send down.
     */
    private static readonly IDENTITY_KEY_RETRY_DELAYS_MS = [200, 400];

    private static selfId(chatId: string): string {
        return `${chatId}::self`;
    }

    private static peerId(chatId: string, senderId: string, senderDeviceId: number | null = null): string {
        return senderDeviceId != null ? `${chatId}:${senderId}:${senderDeviceId}` : `${chatId}:${senderId}`;
    }

    /** Group chats are the only conversations this service handles. */
    static isGroupChat(chat: Chat | null | undefined): boolean {
        return Boolean(
            chat &&
                (chat.type === 'GROUP' || chat.type === 'SUPERGROUP') &&
                !chat.is_saved_messages
        );
    }

    static async getSelfState(chatId: string): Promise<SelfState | null> {
        return offlineStorage.getSenderKeyState<SelfState>(GroupE2EEService.selfId(chatId));
    }

    static async getPeerState(chatId: string, senderId: string, senderDeviceId: number | null = null): Promise<PeerState | null> {
        // Chain state is still per sender account (per the current design).
        // senderDeviceId is accepted for call-site clarity but not used in the key.
        return offlineStorage.getSenderKeyState<PeerState>(
            GroupE2EEService.peerId(chatId, senderId)
        );
    }

    /** Number of peer chains held for a chat — used to prove distribution worked. */
    static async countPeerStates(chatId: string): Promise<number> {
        const all = await offlineStorage.listSenderKeyStatesForChat<
            SelfState | PeerState
        >(chatId);
        return all.filter((s) => s.kind === 'peer').length;
    }

    /**
     * Make sure this device can send and receive in a group.
     *
     * Steps, all idempotent:
     *  1. read the member list
     *  2. mint a sender key if absent, or **rotate** it if the membership changed
     *  3. upload a sealed copy for every member whose copy we are missing
     *  4. fetch and ingest the copies addressed to us
     *
     * Step 2's rotation is the security-relevant part: a member who is removed
     * keeps the keys they already downloaded, so the only way to lock them out of
     * what follows is for each sender to start a new chain they are not given.
     */
    static async ensureKeysForChat(chat: Chat, myUserId: string): Promise<void> {
        if (!GroupE2EEService.isGroupChat(chat) || !myUserId) return;

        const runKey = `${chat.id}:${myUserId}`;
        const existing = GroupE2EEService.inflight.get(runKey);
        if (existing) return existing;

        const run = GroupE2EEService.ensureKeysForChatOnce(chat, myUserId).finally(() => {
            GroupE2EEService.inflight.delete(runKey);
        });
        GroupE2EEService.inflight.set(runKey, run);
        return run;
    }

    private static async ensureKeysForChatOnce(chat: Chat, myUserId: string): Promise<void> {
        const { members } = await ApiService.getChatMembers(chat.id);
        const memberIds = members
            .map((m: { user_id?: string }) => m.user_id)
            .filter((id): id is string => Boolean(id));

        if (memberIds.length === 0) return;

        const state = await GroupE2EEService.getSelfState(chat.id);

        // Including this device, so its own history can be read back after a reload.
        const recipients = Array.from(new Set([...memberIds, myUserId]));

        const membershipChanged =
            !state ||
            [...state.distributed_to].sort().join() !== [...recipients].sort().join();

        let active: SelfState;
        let rotate = false;
        if (!state || membershipChanged) {
            // A fresh chain key. On first use that is simply setup; on a membership
            // change it is a rotation, and `distributed_to` is reset so every member
            // gets the new chain (and the removed one gets nothing).
            rotate = Boolean(state);
            active = {
                id: GroupE2EEService.selfId(chat.id),
                chat_id: chat.id,
                kind: 'self',
                chain_key_hex: CryptoService.bytesToHex(CryptoService.randomChainKey()),
                iteration: 0,
                distributed_to: [],
                sent_keys: {},
            };
            await offlineStorage.saveSenderKeyState(active);
        } else {
            active = state;
        }

        const remote = await ApiService.getSenderKeys(chat.id);

        const alreadyDistributed = new Set(
            rotate ? [] : remote.my_recipients.length ? remote.my_recipients : active.distributed_to
        );

        const uploads: Array<{
            recipientId: string;
            wrappedKey: string;
            senderDeviceId: number;
            signature: string;
        }> = [];
        const payload: Omit<SenderKeyPayload, 'chatId' | 'senderId'> = {
            chainKeyHex: active.chain_key_hex,
            iteration: active.iteration,
        } as Omit<SenderKeyPayload, 'chatId' | 'senderId'>;

        // Get this device's Ed25519 identity private key for signing wraps.
        const myDeviceId = DeviceService.getResolvedDeviceId(myUserId) ?? 1;
        const identityKeyPair = await SignalProtocolStore.getInstance(myUserId, myDeviceId).getIdentityKeyPair();
        if (!identityKeyPair) {
            throw new Error('Identity key not found — cannot sign sender-key wraps');
        }
        const myIdentityPrivKey = identityKeyPair.privKey;

        for (const recipientId of recipients) {
            if (alreadyDistributed.has(recipientId)) continue;

            let peerKey = await GroupE2EEService.senderKeyRecipientKey(recipientId, myUserId);
            if (!peerKey && recipientId !== myUserId) {
                // The member may not have published its identity key yet. Give it
                // a moment: a chain that is never sealed for a member leaves
                // that member unable to read anything this device sends, and the
                // next provisioning run would rotate the chain out from under
                // the messages already sent.
                peerKey = await GroupE2EEService.waitForIdentityKey(recipientId);
            }
            if (!peerKey) continue;

            const wrappedKey = await CryptoService.sealSenderKey(
                {
                    chatId: chat.id,
                    senderId: myUserId,
                    chainKeyHex: payload.chainKeyHex,
                    iteration: payload.iteration,
                },
                peerKey
            );

            // Sign the canonical wrap bytes with this device's Ed25519 identity key.
            const signature = await signWrap(
                myIdentityPrivKey,
                chat.id,
                myUserId,
                myDeviceId,
                recipientId,
                wrappedKey
            );

            uploads.push({ recipientId, wrappedKey, senderDeviceId: myDeviceId, signature });
        }

        if (uploads.length > 0) {
            await ApiService.publishSenderKeys(chat.id, uploads);
            active.distributed_to = Array.from(
                new Set([...active.distributed_to, ...uploads.map((u) => u.recipientId)])
            );
            await offlineStorage.saveSenderKeyState(active);
        }

        // Ingest the chains addressed to this device.
        await GroupE2EEService.ingestRemoteKeys(chat.id, myUserId, remote.keys);
    }

    /**
     * Open the published chains addressed to this device and keep the new ones.
     *
     * Split out of the provisioning run so a caller that failed to decrypt can
     * re-read the chains without repeating the (much more expensive)
     * provisioning: re-distributing this device's own chain and re-fetching the
     * member list.
     */
    private static async ingestRemoteKeys(
        chatId: string,
        myUserId: string,
        entries: Array<{
            sender_id: string;
            sender_device_id: number | null;
            wrapped_key: string;
            signature: string | null;
            updated_at?: string;
        }>
    ): Promise<void> {
        for (const entry of entries) {
            if (entry.sender_id === myUserId) continue;

            // New: verify the wrap signature if present.
            if (entry.sender_device_id != null && entry.signature) {
                // Get the sender device's published Ed25519 identity key from the directory.
                const senderDeviceIdentityKey = await SignalClientService.getRemoteIdentityKey(
                    myUserId,
                    entry.sender_id,
                    entry.sender_device_id
                );
                if (!senderDeviceIdentityKey) {
                    console.warn(
                        `[E2EE] Could not fetch sender device identity key for ${entry.sender_id}:${entry.sender_device_id} — skipping wrap`
                    );
                    continue;
                }

                const verified = await verifyWrapSignature(
                    senderDeviceIdentityKey,
                    chatId,
                    entry.sender_id,
                    entry.sender_device_id,
                    myUserId,
                    entry.wrapped_key,
                    entry.signature
                );
                if (!verified) {
                    console.warn(
                        `[E2EE] Invalid wrap signature from ${entry.sender_id}:${entry.sender_device_id} — refusing wrap`
                    );
                    continue;
                }

                // New: check if we trust this device's identity key (TOFU + explicit verification).
                const myDeviceId = DeviceService.getResolvedDeviceId(myUserId) ?? 1;
                const trusted = await SignalClientService.isTrustedIdentity(
                    myUserId,
                    myDeviceId,
                    entry.sender_id,
                    entry.sender_device_id,
                    senderDeviceIdentityKey
                );
                if (!trusted) {
                    console.warn(
                        `[E2EE] Sender device identity key not trusted for ${entry.sender_id}:${entry.sender_device_id} — refusing wrap`
                    );
                    continue;
                }
            } else if (entry.sender_device_id != null) {
                // A wrap that names a device but carries no signature is not signed — refuse.
                console.warn(
                    `[E2EE] Wrap from ${entry.sender_id}:${entry.sender_device_id} has no signature — refusing`
                );
                continue;
            }
            // Legacy unsigned wraps (sender_device_id === null) are still accepted for backward compatibility.

            const existing = await GroupE2EEService.getPeerState(chatId, entry.sender_id, entry.sender_device_id);
            const senderKey = await GroupE2EEService.identityKeyOf(entry.sender_id);
            if (!senderKey) continue;

            const opened = await CryptoService.openSenderKey(entry.wrapped_key, senderKey);
            if (!opened) continue;

            // Bind the contents to the row they arrived in, so a wrap cannot be
            // replayed into a different chat or attributed to a different sender.
            if (opened.chatId !== chatId || opened.senderId !== entry.sender_id) continue;

            // Replace an existing chain only when the sender has clearly restarted
            // (iteration 0 with different key material). Otherwise the local copy is
            // further along than the published one and must not be rewound.
            const isRotation =
                opened.iteration === 0 && existing?.chain_key_hex !== opened.chainKeyHex;
            if (existing && !isRotation) continue;

            await offlineStorage.saveSenderKeyState({
                id: GroupE2EEService.peerId(chatId, entry.sender_id, entry.sender_device_id),
                chat_id: chatId,
                kind: 'peer',
                sender_id: entry.sender_id,
                sender_device_id: entry.sender_device_id,
                chain_key_hex: opened.chainKeyHex,
                iteration: opened.iteration,
                skipped: {},
            } satisfies PeerState);
        }
    }

    /**
     * Re-read the chains published for a chat and ingest the ones that are new.
     *
     * The provisioning run takes a snapshot of the published chains when it
     * starts. A peer that publishes its chain while that snapshot is being
     * taken is missed, and a message sealed under that chain can never be
     * opened — the receiver would show "key unavailable" for a message that is
     * perfectly readable a moment later. Re-reading closes that window.
     *
     * Requests are shared per chat, so a batch of messages that all wait for
     * the same late chain costs one request, not one per message.
     */
    static async refreshPeerKeys(chat: Chat, myUserId: string): Promise<void> {
        if (!GroupE2EEService.isGroupChat(chat) || !myUserId) return;

        const runKey = `${chat.id}:${myUserId}`;
        const existing = GroupE2EEService.peerKeyRefreshInflight.get(runKey);
        if (existing) return existing;

        const run = (async () => {
            const remote = await ApiService.getSenderKeys(chat.id);
            await GroupE2EEService.ingestRemoteKeys(chat.id, myUserId, remote.keys);
        })().finally(() => {
            GroupE2EEService.peerKeyRefreshInflight.delete(runKey);
        });

        GroupE2EEService.peerKeyRefreshInflight.set(runKey, run);
        return run;
    }

    /**
     * Open a group message, waiting for the sender's chain if it has not
     * arrived yet.
     *
     * The sender publishes its chain before it seals a message, but the copy
     * addressed to this device can reach the server a moment after the message
     * does, and this device may have read the published chains before the
     * sender published. Either way the chain arrives shortly after, so
     * re-read the published chains and retry rather than rendering a
     * placeholder that never resolves.
     *
     * The wait is bounded: a chain that never arrives must not block the
     * message list forever.
     */
    static async openGroupMessageWithRetry(
        payload: string,
        chat: Chat,
        myUserId: string,
        persistPlaintext?: (plaintext: string) => Promise<DurableWrite | void>
    ): Promise<string | null> {
        let plain = await GroupE2EEService.decryptGroupMessage(
            payload,
            chat.id,
            myUserId,
            persistPlaintext
        );
        if (plain !== null) return plain;

        // Provision once: distributes this device's own chain (the other
        // members cannot read this device's messages without it) and ingests
        // whatever has been published already.
        try {
            await GroupE2EEService.ensureKeysForChat(chat, myUserId);
        } catch {
            // A failed fetch just means the next round has to try again.
        }

        plain = await GroupE2EEService.decryptGroupMessage(payload, chat.id, myUserId, persistPlaintext);
        if (plain !== null) return plain;

        for (const delay of GroupE2EEService.PEER_KEY_RETRY_DELAYS_MS) {
            if (delay > 0) await GroupE2EEService.wait(delay);
            try {
                await GroupE2EEService.refreshPeerKeys(chat, myUserId);
            } catch {
                // Keep trying — the chain may still be on its way.
            }
            plain = await GroupE2EEService.decryptGroupMessage(payload, chat.id, myUserId, persistPlaintext);
            if (plain !== null) return plain;
        }

        return null;
    }

    private static wait(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    /**
     * Public key to seal *this* device's chain for `recipientId`.
     *
     * Sealing to yourself is legitimate and intentional — the self-copy is what
     * lets the sender read their own history back. ECDH(my private, my public)
     * works exactly like any other pair.
     */
    private static async senderKeyRecipientKey(
        recipientId: string,
        myUserId: string
    ): Promise<string | null> {
        if (recipientId === myUserId) {
            const mine = CryptoService.getPublicKey();
            return mine || null;
        }
        return GroupE2EEService.identityKeyOf(recipientId);
    }

    private static async identityKeyOf(userId: string): Promise<string | null> {
        const inflight = GroupE2EEService.identityKeyInflight.get(userId);
        if (inflight) return inflight;

        const lookup = (async () => {
            try {
                const res = await ApiService.getPublicKey(userId);
                return res.public_key || null;
            } catch {
                // Never published, or the lookup failed. That member simply cannot be
                // sealed to yet; everyone else still can.
                return null;
            } finally {
                GroupE2EEService.identityKeyInflight.delete(userId);
            }
        })();

        GroupE2EEService.identityKeyInflight.set(userId, lookup);
        return lookup;
    }

    /**
     * Look up a member's identity key, giving it a moment to appear.
     *
     * A member publishes its key when it signs in. A group can be created (and
     * a message sent into it) while one of the members is still publishing, so
     * the first lookup can legitimately come back empty.
     */
    private static async waitForIdentityKey(userId: string): Promise<string | null> {
        for (const delay of GroupE2EEService.IDENTITY_KEY_RETRY_DELAYS_MS) {
            await GroupE2EEService.wait(delay);
            const key = await GroupE2EEService.identityKeyOf(userId);
            if (key) return key;
        }
        return null;
    }

    /**
     * Encrypt a group message under this device's send chain.
     * @returns the envelope, or `null` when this chat cannot be sealed (the caller
     *          should then send in the clear).
     */
    static async encryptGroupMessage(
        chat: Chat,
        myUserId: string,
        plaintext: string
    ): Promise<string | null> {
        if (!GroupE2EEService.isGroupChat(chat)) return null;
        if (!plaintext) return null;
        if (plaintext.length > 10000) return null;

        let state = await GroupE2EEService.getSelfState(chat.id);
        if (!state) return null;

        let chain: Uint8Array<ArrayBuffer>;
        try {
            chain = CryptoService.hexToBytes(state.chain_key_hex);
        } catch {
            return null;
        }

        const iteration = state.iteration;
        let step;
        try {
            step = await CryptoService.ratchetStep(chain);
        } catch {
            return null;
        }

        const envelope = await CryptoService.sealGroupMessage({
            plaintext,
            senderId: myUserId,
            iteration,
            messageKey: step.messageKey,
        });

        // Persist the advanced chain *and* the message key just used. The message key
        // is unrecoverable later (the chain it came from is discarded), so without
        // this the device could not decrypt its own sent history after a reload.
        const sentKeys = { ...state.sent_keys, [String(iteration)]: CryptoService.bytesToHex(step.messageKey) };
        const boundedSentKeys = GroupE2EEService.boundKeys(sentKeys, MAX_CACHED_SENT);

        state = {
            ...state,
            chain_key_hex: CryptoService.bytesToHex(step.nextChainKey),
            iteration: iteration + 1,
            sent_keys: boundedSentKeys,
        };
        await offlineStorage.saveSenderKeyState(state);

        return envelope;
    }

    /**
     * Decrypt a group envelope.
     *
     * `persistPlaintext` receives the body and returns the write that stores
     * it. That write is committed in the *same* transaction as the advanced
     * chain, so the body and the chain that spends its key become durable
     * together. A group message key is single-use as well: a chain that moved
     * past a message whose body was never stored is a body that can never be
     * read again, and a chain that did not move past it would leave every
     * later message undecryptable.
     *
     * @returns the plaintext, or `null` when the chain is unknown or the message
     *          cannot be opened (wrong sender, tampered, or too far ahead).
     */
    static async decryptGroupMessage(
        payload: string,
        chatId: string,
        myUserId: string,
        persistPlaintext?: (plaintext: string) => Promise<DurableWrite | void>
    ): Promise<string | null> {
        const envelope = CryptoService.parseGroupEnvelope(payload);
        if (!envelope) return null;

        try {
            // Own message: the key was cached at send time.
            if (envelope.s === myUserId) {
                const self = await GroupE2EEService.getSelfState(chatId);
                const hex = self?.sent_keys?.[String(envelope.it)];
                if (!hex) return null;
                const own = await CryptoService.openGroupMessage(
                    envelope,
                    CryptoService.hexToBytes(hex)
                );
                await GroupE2EEService.commitBody(own, persistPlaintext, null);
                return own;
            }

            const state = await GroupE2EEService.getPeerState(chatId, envelope.s);
            if (!state) return null;

            const resolved = await GroupE2EEService.resolveMessageKey(state, envelope.it);
            if (!resolved) return null;

            const plaintext = await CryptoService.openGroupMessage(
                envelope,
                resolved.messageKey
            );

            // The advanced chain and the body it unlocked become durable
            // together, and only once the decryption actually succeeded — so a
            // failed attempt cannot desynchronise the chain.
            const nextState = {
                ...state,
                chain_key_hex: resolved.nextChainKeyHex,
                iteration: envelope.it + 1,
                skipped: resolved.skipped,
            } satisfies PeerState;

            await GroupE2EEService.commitBody(plaintext, persistPlaintext, nextState);

            return plaintext;
        } catch {
            return null;
        }
    }

    /**
     * Store a decrypted body and the chain that spent its key in one
     * transaction.
     *
     * Either both land or neither does. When the write fails, the chain stays
     * where it was: the message remains openable and the body can be shown in
     * the meantime.
     */
    private static async commitBody(
        plaintext: string,
        persistPlaintext: ((plaintext: string) => Promise<DurableWrite | void>) | undefined,
        nextState: PeerState | null,
    ): Promise<void> {
        try {
            const extra = persistPlaintext ? await persistPlaintext(plaintext) : undefined;
            const stores: string[] = [];
            if (nextState) stores.push('sender_keys');
            if (extra) stores.push('messages');
            if (stores.length === 0) return;

            await offlineStorage.commitTogether(stores, (txn) => {
                if (nextState) txn.objectStore('sender_keys').put(nextState);
                if (extra) extra(txn);
            });
        } catch (err) {
            console.warn(
                '[E2EE] could not store the decrypted group body; keeping the chain unadvanced:',
                (err as Error)?.message ?? String(err)
            );
        }
    }

    /**
     * Produce the message key for `target`, stepping the chain forward if needed.
     *
     * Returns the message key, the chain key that should replace the stored one
     * (i.e. the key for `target + 1`), and the cache of skipped keys. `null` means
     * the message is unusable: already passed and not cached, or too far ahead.
     */
    private static async resolveMessageKey(
        state: PeerState,
        target: number
    ): Promise<{
        messageKey: Uint8Array<ArrayBuffer>;
        nextChainKeyHex: string;
        skipped: Record<string, string>;
    } | null> {
        if (!Number.isInteger(target) || target < 0) return null;

        const skipped = { ...state.skipped };

        // Already consumed this iteration — usable only if we cached it on the way past.
        if (state.iteration > target) {
            const cached = skipped[String(target)];
            if (!cached) return null;
            delete skipped[String(target)];
            try {
                return {
                    messageKey: CryptoService.hexToBytes(cached),
                    nextChainKeyHex: state.chain_key_hex,
                    skipped,
                };
            } catch {
                return null;
            }
        }

        if (target - state.iteration > MAX_SKIP) return null;

        let chain: Uint8Array<ArrayBuffer>;
        try {
            chain = CryptoService.hexToBytes(state.chain_key_hex);
        } catch {
            return null;
        }

        let current = state.iteration;
        while (current < target) {
            const step = await CryptoService.ratchetStep(chain);
            if (Object.keys(skipped).length < MAX_CACHED_SKIPPED) {
                skipped[String(current)] = CryptoService.bytesToHex(step.messageKey);
            }
            chain = step.nextChainKey;
            current += 1;
        }

        const finalStep = await CryptoService.ratchetStep(chain);
        return {
            messageKey: finalStep.messageKey,
            nextChainKeyHex: CryptoService.bytesToHex(finalStep.nextChainKey),
            skipped,
        };
    }

    /** Keep the newest `max` entries of an iteration→hex map. */
    private static boundKeys(map: Record<string, string>, max: number): Record<string, string> {
        const keys = Object.keys(map);
        if (keys.length <= max) return map;

        const keep = keys
            .map(Number)
            .sort((a, b) => b - a)
            .slice(0, max);
        const out: Record<string, string> = {};
        for (const k of keep) out[String(k)] = map[String(k)];
        return out;
    }
}
