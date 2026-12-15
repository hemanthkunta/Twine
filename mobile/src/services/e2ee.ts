import api from './api';
import {
  base64ToBytes,
  bytesToBase64,
  loadLibsignal,
  parseGroupEnvelope,
  utf8Decode,
  utf8Encode,
} from './crypto';
import { ensureTextDecoderSupportsUtf16Le } from './textDecoderPolyfill';
import { GroupE2EEService } from './e2eeGroup.service';
import { IdentityService } from './identity';
import OfflineStorageService from './offlineStorage';
import { PeerDeviceGoneError, SignalClientService } from './signalClient';
import { DeviceService } from './device';
import { openWithRetry } from './openRetry';
import { Chat, Message } from '../types';

/**
 * Orchestrates E2EE on top of the Signal Protocol library and the `/keys`
 * directory.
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
 * - **Block sending** if the identity key changes without re-verification
 * - Show "[Untrusted identity — message not decrypted]" for messages from unverified peers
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
 *
 * Two mechanisms, chosen by chat type:
 *  - **Direct** — Signal Protocol Double Ratchet per device pair.
 *  - **Group** — per-sender ratchets, distributed as sealed copies.
 *
 * Both match the browser client's construction byte for byte, so a mobile
 * client and the browser client can exchange encrypted messages.
 */

/** Returned instead of a ciphertext when the chat is not E2EE-enabled. */
export const PLAINTEXT_MARKER = '__PLAINTEXT__';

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
   * consumes the message key and the group sender chain advances, so a second
   * open of the same message fails ("Message key not found. The counter was
   * repeated") and the message is shown as a placeholder even though it was
   * decrypted successfully a moment earlier.
   *
   * The same message is opened from several places at once — the chat list and
   * the conversation pane both decrypt history — so the open has to be
   * single-flight across all of them.
   */
  private static opening = new Map<string, Promise<string>>();

  /**
   * In-flight group-key provisioning, keyed like `opening`.
   *
   * Provisioning fetches the members' published sender chains and retries the
   * open, so it is single-flight per message too: two callers retrying at once
   * would open the same message twice, and the second open fails because the
   * sender chain already advanced past it.
   */
  private static provisioning = new Map<string, Promise<string | null>>();

  /**
   * Plaintext already recovered in this session, keyed the same way as
   * `opening`. Signal message keys are single-use, and the same message
   * legitimately arrives twice — once over the WebSocket, then again inside
   * the history page (or in a chat-list preview). Replaying the ratchet for
   * the second copy fails, so the first successful open is remembered here.
   */
  private static opened = new Map<string, string>();

  /** In-flight key publication, keyed by local user and device. */
  private static publishing = new Map<string, Promise<void>>();

  /** Drop cached lookups (logout / account switch). */
  static reset(): void {
    SignalClientService.reset();
    IdentityService.reset();
    DeviceService.reset();
    E2EEService.publishing.clear();
    E2EEService.opening.clear();
    E2EEService.provisioning.clear();
    E2EEService.opened.clear();
  }

  /**
   * Publish this device's key material.
   *
   * Idempotent: the same key material is reused and the identity key is
   * republished unchanged.
   */
  static async ensureIdentityPublished(userId: string, deviceId: number): Promise<void> {
    const resolved = await DeviceService.ensureE2eeDeviceId(userId);
    const targetDeviceId = resolved > 0 ? resolved : deviceId;
    const key = `${userId}:${targetDeviceId}`;

    const pending = E2EEService.publishing.get(key);
    if (pending) return pending;

    const run = (async () => {
      const publicKey = await IdentityService.ensureIdentityKey(userId);
      await api.publishPublicKey(publicKey);
      const published = await SignalClientService.publishPreKeyBundle(
        userId,
        targetDeviceId,
      );
      if (!published) throw new Error('The server did not accept the pre-key bundle');
    })().finally(() => E2EEService.publishing.delete(key));

    E2EEService.publishing.set(key, run);
    return run;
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
        !chat.is_saved_messages,
    );
  }

  /** Whether this chat is one we can actually seal. */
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
   * Seal an outgoing body for a chat.
   *
   * @returns the envelope (base64), or {@link PLAINTEXT_MARKER} when the chat
   *          is not E2EE-enabled and plaintext is therefore correct.
   * @throws if encryption fails for an E2EE-eligible chat (fail closed).
   */
  static async sealForChat(
    text: string,
    chat: Chat | null | undefined,
    myUserId: string,
    myDeviceId: number,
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
      // Not an E2EE conversation: plaintext is the correct thing to send.
      return PLAINTEXT_MARKER;
    }

    const peerId = chat!.peer_user!.id;
    if (peerId === myUserId) {
      throw new Error('Cannot send message to self');
    }

    const peerDevices = await SignalClientService.listDevices(peerId, {
      forceRefresh: true,
    });
    const activePeerDevices = SignalClientService.selectSealTargets(peerDevices);
    if (activePeerDevices.length === 0) {
      throw new Error('Peer has no active devices');
    }

    const store = SignalClientService.getStore(myUserId, myDeviceId);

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
          : await SignalClientService.getRemoteIdentityKey(peerId, peerDevice.deviceId);
      } catch (err: any) {
        console.warn(
          `[E2EE] could not read the identity key of peer device ${peerDevice.deviceId}: ${err?.message ?? err}`,
        );
        continue;
      }
      if (!remoteIdentityKey) {
        console.warn(
          `[E2EE] peer device ${peerDevice.deviceId} has no readable identity key — sealing for the remaining devices`,
        );
        continue;
      }

      const trusted = await store.isTrustedIdentity(
        `${peerId}:${peerDevice.deviceId}`,
        remoteIdentityKey,
        1,
      );
      if (!trusted) {
        console.warn(
          `[E2EE] peer device ${peerDevice.deviceId} is not trusted — sealing for the remaining devices. Verify that safety number to include it again.`,
        );
        continue;
      }
      trustedDevices.push(peerDevice);
    }

    if (trustedDevices.length === 0) {
      throw new Error('No trusted device available for this peer');
    }

    try {
      ensureTextDecoderSupportsUtf16Le();
      // The library is pulled in with a **synchronous** `require` inside
      // `loadLibsignal()`. A dynamic `import()` asks Metro for a *second
      // chunk*, and a chunk that cannot be fetched makes the Expo Go
      // development runtime try to reload — where `DevSettings` is undefined
      // and the phone dies with "Cannot read property 'reload' of
      // undefined". The phone hit exactly that on a real device.
      const libsignal = await loadLibsignal();
      const sealTargets: typeof activePeerDevices = [];

      // A device that was removed while the list was cached must not wedge the
      // send. Skip it and seal for the installations that are still present.
      for (const peerDevice of trustedDevices) {
        try {
          await SignalClientService.ensureSession(
            myUserId,
            myDeviceId,
            peerId,
            peerDevice.deviceId,
          );
          sealTargets.push(peerDevice);
        } catch (err) {
          if (err instanceof PeerDeviceGoneError) {
            console.warn(
              `[E2EE] peer device ${peerDevice.deviceId} is gone — sealing for the remaining devices`,
            );
            SignalClientService.invalidatePeerDevices(peerId);
            continue;
          }
          throw err;
        }
      }

      if (sealTargets.length === 0) {
        throw new Error('Peer has no reachable devices');
      }

      const envelopes: Array<{ deviceId: number; envelope: string }> = [];
      for (const peerDevice of sealTargets) {
        const remoteAddress = new libsignal.SignalProtocolAddress(
          peerId,
          peerDevice.deviceId,
        );
        try {
          const envelope = await SignalClientService.encrypt(
            myUserId,
            myDeviceId,
            remoteAddress,
            text,
          );
          envelopes.push({ deviceId: peerDevice.deviceId, envelope });
        } catch (err: any) {
          // A device whose session cannot be established must not cost the
          // message its other recipients. The envelope is simply missing for
          // that device; it stays readable on the others.
          console.warn(
            `[E2EE] could not seal for peer device ${peerDevice.deviceId}: ${err?.message ?? err}`,
          );
        }
      }
      if (envelopes.length === 0) {
        throw new Error('Peer has no reachable devices');
      }
      const payload = JSON.stringify({
        type: 'multi_device',
        senderDeviceId: myDeviceId,
        envelopes,
      });
      return bytesToBase64(utf8Encode(payload));
    } catch (err) {
      console.error('E2EE: Signal sealing failed', err);
      throw new Error('Failed to encrypt message');
    }
  }

  /**
   * Open a sealed message in place, writing the result to `content_text`.
   */
  static async decryptIncoming(
    message: Message,
    myUserId: string,
    myDeviceId: number,
    peerUserId?: string | null,
    chat?: Chat | null,
    options?: { provisionGroupKeys?: boolean },
  ): Promise<void> {
    const payload = message.ciphertext_payload;
    if (!payload || message.content_text) return;

    // The device id is part of the Signal address: the envelope is looked up
    // by it, and so is the session that opens it. A caller that passes a stale
    // id — the default of 0, or the id of a previously signed-in account —
    // therefore looks for an envelope that was never addressed to this
    // installation and reports "no envelope for this device". The id the
    // server confirmed for this account is authoritative.
    const resolvedDeviceId = DeviceService.getResolvedDeviceId(myUserId);
    if (resolvedDeviceId && resolvedDeviceId !== myDeviceId) {
      console.warn(
        `[E2EE] device id mismatch for ${myUserId}: using ${resolvedDeviceId} instead of ${myDeviceId}`,
      );
      myDeviceId = resolvedDeviceId;
    }

    const mayProvision = options?.provisionGroupKeys !== false;
    const cacheKey = `${myUserId}:${myDeviceId}:${message.id}:${payload}`;

    const known = E2EEService.opened.get(cacheKey);
    if (known) {
      message.content_text = known;
      return;
    }

    // Phase 1 — open the message. Shared by every caller, because opening
    // advances ratchet state and a second open of the same message fails.
    let pending = E2EEService.opening.get(cacheKey);
    if (!pending) {
      pending = E2EEService.openMessage(
        message,
        myUserId,
        myDeviceId,
        cacheKey,
        peerUserId,
      ).finally(() => E2EEService.opening.delete(cacheKey));
      E2EEService.opening.set(cacheKey, pending);
    }
    let opened = await pending;

    // Phase 2 — only the conversation pane may fetch missing group keys and
    // retry. The retry is safe because phase 1 failed *without* consuming any
    // key, and it is single-flight for the same reason phase 1 is.
    if (
      mayProvision &&
      !isPlaintext(opened) &&
      chat &&
      parseGroupEnvelope(payload)
    ) {
      opened = await E2EEService.provisionGroupMessage(
        message,
        myUserId,
        chat,
        cacheKey,
      );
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
    message: Message,
    myUserId: string,
    myDeviceId: number,
    cacheKey: string,
    peerUserId?: string | null,
  ): Promise<string> {
    try {
      await E2EEService.decryptIncomingOnce(
        message,
        myUserId,
        myDeviceId,
        peerUserId,
      );
    } catch (err: any) {
      console.warn(
        '[E2EE] failed to open message:',
        message.id,
        err?.message ?? String(err),
      );
      message.content_text = '[Unable to decrypt this message]';
    }

    const opened = message.content_text ?? '[Encrypted message]';
    if (isPlaintext(opened)) {
      // Cap the cache: this is a per-session convenience, not a store.
      if (E2EEService.opened.size > 5000) E2EEService.opened.clear();
      E2EEService.opened.set(cacheKey, opened);
    }
    return opened;
  }

  /**
   * Fetch the members' published sender chains and retry the open.
   */
  private static async provisionGroupMessage(
    message: Message,
    myUserId: string,
    chat: Chat,
    cacheKey: string,
  ): Promise<string> {
    let pending = E2EEService.provisioning.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        try {
          return await GroupE2EEService.openGroupMessageWithRetry(
            message.ciphertext_payload!,
            chat,
            myUserId,
            // The body has to be taken before the group chain moves past this
            // message.
            async (body) => {
              message.content_text = body;
              await OfflineStorageService.saveMessageLocally(myUserId, message);
            },
          );
        } catch {
          return null;
        }
      })().finally(() => E2EEService.provisioning.delete(cacheKey));
      E2EEService.provisioning.set(cacheKey, pending);
    }

    const plain = await pending;
    if (!plain) {
      return message.content_text ?? '[Encrypted message — key unavailable]';
    }

    message.content_text = plain;
    if (E2EEService.opened.size > 5000) E2EEService.opened.clear();
    E2EEService.opened.set(cacheKey, plain);
    return plain;
  }

  private static async decryptIncomingOnce(
    message: Message,
    myUserId: string,
    myDeviceId: number,
    peerUserId?: string | null,
  ): Promise<void> {
    const payload = message.ciphertext_payload;
    if (!payload || message.content_text) return;

    // A Signal message key is single-use: once the body has been read, it can
    // never be read again. The server only keeps the ciphertext, so the body
    // has to come from the local cache — otherwise every restart turns the
    // conversation back into placeholders.
    const cached = await OfflineStorageService.findKnownBody(myUserId, message);
    if (cached) {
      message.content_text = cached;
      return;
    }

    // Group messages carry their own sender and ratchet iteration, so they take
    // a different path and never touch the peer-key lookup below.
    if (parseGroupEnvelope(payload)) {
      // No key provisioning here: the open is shared by every caller, and only
      // the conversation pane may fetch the members' published chains (and
      // retry) - see `provisionGroupMessage`.
      const plain = await GroupE2EEService.decryptGroupMessage(
        payload,
        message.chat_id,
        myUserId,
        // The body has to be taken before the group chain moves past this
        // message.
        async (body) => {
          message.content_text = body;
          await OfflineStorageService.saveMessageLocally(myUserId, message);
        },
      );
      message.content_text = plain ?? '[Encrypted message — key unavailable]';
      return;
    }

    const keyOwnerId = message.sender_id === myUserId ? peerUserId : message.sender_id;
    if (!keyOwnerId) {
      message.content_text = '[Encrypted message]';
      return;
    }

    if (message.sender_id === myUserId) {
      message.content_text = '[Encrypted message — local history unavailable]';
      return;
    }

    let envelopeData: any = null;
    try {
      envelopeData = JSON.parse(utf8Decode(base64ToBytes(payload)));
    } catch {
      envelopeData = null;
    }

    let currentPayload = payload;
    let senderDeviceId = 1;
    if (envelopeData && envelopeData.type === 'multi_device' && envelopeData.envelopes) {
      senderDeviceId =
        Number.isInteger(envelopeData.senderDeviceId) && envelopeData.senderDeviceId > 0
          ? envelopeData.senderDeviceId
          : 1;
      const myEnvelope = envelopeData.envelopes.find(
        (entry: { deviceId: number }) => entry.deviceId === myDeviceId,
      );
      if (!myEnvelope) {
        message.content_text = '[No envelope for this device]';
        return;
      }
      currentPayload = myEnvelope.envelope;
    } else if (envelopeData && [1, 3].includes(envelopeData.type)) {
      senderDeviceId = 1;
    }

    try {
      const parsed = JSON.parse(utf8Decode(base64ToBytes(currentPayload)));
      if (![1, 3].includes(parsed.type) || !Array.isArray(parsed.body)) {
        throw new Error('Invalid envelope');
      }
    } catch {
      message.content_text = '[Unable to decrypt this message]';
      return;
    }

    try {
      ensureTextDecoderSupportsUtf16Le();
      // The same synchronous `require` as the seal path above — a dynamic
      // `import()` here would split the bundle a second time.
      const libsignal = await loadLibsignal();
      const remoteAddress = new libsignal.SignalProtocolAddress(
        keyOwnerId,
        senderDeviceId,
      );

      const remoteIdentityKey = await SignalClientService.getRemoteIdentityKey(
        keyOwnerId,
        senderDeviceId,
      );
      if (!remoteIdentityKey) {
        message.content_text = '[Untrusted identity — no public key]';
        return;
      }

      const store = SignalClientService.getStore(myUserId, myDeviceId);
      const trusted = await store.isTrustedIdentity(
        `${keyOwnerId}:${senderDeviceId}`,
        remoteIdentityKey,
        0,
      );
      if (!trusted) {
        message.content_text = '[Untrusted identity — message not decrypted]';
        return;
      }

      // A plain message can arrive before the pre-key message that
      // establishes the session: the two travel as separate frames and the
      // identity lookup in front of the open is asynchronous, so the order
      // they reach the cipher is not the order they were sent. The crypto
      // backend then reports an opaque error for a message that opens
      // perfectly well once the session exists — so the open is retried,
      // briefly and only while the failure says "not yet". The wait happens
      // outside the session queue, so the pre-key message waiting behind it
      // is still processed.
      message.content_text = await openWithRetry(() =>
        SignalClientService.decrypt(
          myUserId,
          myDeviceId,
          remoteAddress,
          currentPayload,
          // The body has to be taken *before* the ratchet that spends this
          // message's key becomes durable. Otherwise an app that dies in
          // between leaves a ratchet that moved past a message whose body
          // was never shown — and a Signal message key is single-use, so
          // that body could never be read again.
          async (plaintext) => {
            message.content_text = plaintext;
            // The body is kept in the local cache for the same reason: it is
            // the only copy that survives a restart.
            await OfflineStorageService.saveMessageLocally(myUserId, message);
          },
        ),
      );
    } catch (err: any) {
      // Stale session, tampered ciphertext, or rotated identity key.
      //
      // The reason is worth keeping: "Unable to decrypt this message" on its
      // own cannot be told apart from a key that never arrived, a spent
      // message key or a rejected identity — and those need different fixes.
      console.warn(
        `[E2EE] could not decrypt a message from ${keyOwnerId}:${senderDeviceId}: ${
          err?.message ?? err
        }`,
      );
      message.content_text = '[Unable to decrypt this message]';
    }
  }

  /** Open a batch of messages, e.g. loaded history. */
  static async decryptAll(
    messages: Message[],
    myUserId: string,
    myDeviceId: number,
    peerUserId?: string | null,
    chat?: Chat | null,
  ): Promise<Message[]> {
    await Promise.all(
      messages.map((message) =>
        E2EEService.decryptIncoming(message, myUserId, myDeviceId, peerUserId, chat),
      ),
    );
    return messages;
  }
}

export default E2EEService;
