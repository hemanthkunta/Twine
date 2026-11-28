import api from './api';
import {
  bytesToHex,
  hexToBytes,
  openGroupMessage,
  openSenderKey,
  parseGroupEnvelope,
  ratchetStep,
  sealGroupMessage,
  sealSenderKey,
} from './crypto';
import { randomBytes } from './cryptoPolyfill';
import { IdentityService } from './identity';
import { GroupSelfState, SignalStore } from './signalStore';
import { Chat } from '../types';

/**
 * Group E2EE via sender keys.
 *
 * A group has no single shared secret — if it did, every member could
 * impersonate every other. Instead each member mints their **own** chain key
 * (their "sender key") and distributes one copy to each other member, sealed
 * to that recipient's identity key. Messages are then encrypted under the
 * sender's own ratchet, so a member can only ever produce messages as
 * themselves.
 *
 * The ratchet, the envelope format and the distribution protocol are the same
 * as the browser client's (`client/src/services/e2eeGroup.service.ts`), so a
 * mobile member and a browser member can read each other's group messages.
 *
 * ## ⚠️ SECURITY WARNING: Server-Substitution Risk
 *
 * The server stores **opaque wrapped sender keys** — each member's chain key sealed
 * to each recipient's identity key. These wraps are **unsigned** and the server
 * **can substitute** a wrap addressed to member A with a wrap addressed to member B
 * under the *same* sender_id. The client validates the binding (chatId + senderId)
 * when opening a wrap, but **cannot detect** if the server replaced one valid wrap
 * with another valid wrap for a different recipient.
 *
 * **Impact:** A malicious or compromised server can:
 *   - Replace a recipient's copy of a sender's chain key with another member's copy
 *   - This allows the server to read messages intended for the substituted recipient
 *   - The attack requires the server to have the *other* member's valid wrap
 *
 * **Mitigation:** This is an inherent limitation of the sender-key design without
 * additional authentication (e.g., group membership attestations signed by all
 * members, or an external key transparency log). Users who require protection
 * against a malicious server should:
 *   1. Verify safety numbers for all direct-message peers (establishes trust chain)
 *   2. Understand that group E2EE security assumes an honest-but-curious server
 *   3. Consider that group messages are encrypted to the *server's copy* of keys
 *
 * This risk is documented per the Signal sender-keys specification and is not
 * a flaw in our implementation — it is a property of the threat model.
 */

const MAX_SKIP = 200;
const MAX_CACHED_SKIPPED = 200;
const MAX_CACHED_SENT = 200;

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

  /** Group chats are the only conversations this service handles. */
  static isGroupChat(chat: Chat | null | undefined): boolean {
    return Boolean(
      chat &&
        (chat.type === 'GROUP' || chat.type === 'SUPERGROUP') &&
        !chat.is_saved_messages,
    );
  }

  /**
   * Make sure this device can send and receive in a group.
   *
   * Steps, all idempotent:
   *  1. read the member list
   *  2. mint a sender key if absent, or **rotate** it if the membership changed
   *  3. upload a sealed copy for every member whose copy we are missing
   *  4. fetch and ingest the copies addressed to us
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
    const members = await api.getChatMembers(chat.id);
    const memberIds = (members?.members ?? [])
      .map((member) => member.user_id)
      .filter((id): id is string => Boolean(id));

    if (memberIds.length === 0) return;

    const state = await SignalStore.getGroupSelfState(chat.id);

    // Including this device, so its own history can be read back after a reload.
    const recipients = Array.from(new Set([...memberIds, myUserId]));

    const membershipChanged =
      !state ||
      [...state.distributedTo].sort().join() !== [...recipients].sort().join();

    // `active` is always a usable state: either the stored one, or the fresh
    // chain minted below. Declaring it non-nullable and assigning it in both
    // branches keeps the compiler from carrying a `null` into the code below.
    let active: GroupSelfState;
    let rotate = false;
    if (!state || membershipChanged) {
      // A fresh chain key. On first use that is simply setup; on a membership
      // change it is a rotation, and `distributedTo` is reset so every member
      // gets the new chain (and the removed one gets nothing).
      rotate = Boolean(state);
      active = {
        chainKeyHex: bytesToHex(randomBytes(32)),
        iteration: 0,
        distributedTo: [],
        sentKeys: {},
      };
      await SignalStore.putGroupSelfState(chat.id, active);
    } else {
      active = state;
    }

    const remote = await api.getSenderKeys(chat.id);

    const alreadyDistributed = new Set(
      rotate ? [] : remote?.my_recipients?.length ? remote.my_recipients : active.distributedTo,
    );

    const uploads: Array<{ recipientId: string; wrappedKey: string }> = [];

    for (const recipientId of recipients) {
      if (alreadyDistributed.has(recipientId)) continue;

      let peerKey =
        recipientId === myUserId
          ? IdentityService.getPublicKey()
          : await IdentityService.identityKeyOf(recipientId);
      if (!peerKey && recipientId !== myUserId) {
        // The member may not have published its identity key yet. Give it a
        // moment: a chain that is never sealed for a member leaves that member
        // unable to read anything this device sends, and the next provisioning
        // run would rotate the chain out from under the messages already sent.
        peerKey = await GroupE2EEService.waitForIdentityKey(recipientId);
      }
      if (!peerKey) continue;

      const sharedKey = await IdentityService.deriveSharedKey(peerKey);
      const wrappedKey = sealSenderKey(
        {
          chatId: chat.id,
          senderId: myUserId,
          chainKeyHex: active.chainKeyHex,
          iteration: active.iteration,
        },
        sharedKey,
      );
      uploads.push({ recipientId, wrappedKey });
    }

    if (uploads.length > 0) {
      await api.publishSenderKeys(
        chat.id,
        uploads,
      );
      active = {
        ...active,
        distributedTo: Array.from(
          new Set([...active.distributedTo, ...uploads.map((u) => u.recipientId)]),
        ),
      };
      await SignalStore.putGroupSelfState(chat.id, active);
    }

    // Ingest the chains addressed to this device.
    await GroupE2EEService.ingestRemoteKeys(chat.id, myUserId, remote?.keys ?? []);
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
    entries: Array<{ sender_id: string; wrapped_key: string; updated_at?: string }>,
  ): Promise<void> {
    for (const entry of entries) {
      if (entry.sender_id === myUserId) continue;

      const existing = await SignalStore.getGroupPeerState(chatId, entry.sender_id);
      const senderKey = await IdentityService.identityKeyOf(entry.sender_id);
      if (!senderKey) continue;

      const sharedKey = await IdentityService.deriveSharedKey(senderKey);
      const opened = openSenderKey(entry.wrapped_key, sharedKey);
      if (!opened) continue;

      // Bind the contents to the row they arrived in, so a wrap cannot be
      // replayed into a different chat or attributed to a different sender.
      if (opened.chatId !== chatId || opened.senderId !== entry.sender_id) continue;

      // Replace an existing chain only when the sender has clearly restarted
      // (iteration 0 with different key material). Otherwise the local copy is
      // further along than the published one and must not be rewound.
      const isRotation =
        opened.iteration === 0 && existing?.chainKeyHex !== opened.chainKeyHex;
      if (existing && !isRotation) continue;

      await SignalStore.putGroupPeerState(chatId, entry.sender_id, {
        chainKeyHex: opened.chainKeyHex,
        iteration: opened.iteration,
        skipped: {},
      });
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
      const remote = await api.getSenderKeys(chat.id);
      await GroupE2EEService.ingestRemoteKeys(
        chat.id,
        myUserId,
        remote?.keys ?? [],
      );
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
    persistPlaintext?: (plaintext: string) => Promise<void>,
  ): Promise<string | null> {
    let plain = await GroupE2EEService.decryptGroupMessage(
      payload,
      chat.id,
      myUserId,
      persistPlaintext,
    );
    if (plain !== null) return plain;

    // Provision once: distributes this device's own chain (the other members
    // cannot read this device's messages without it) and ingests whatever has
    // been published already.
    try {
      await GroupE2EEService.ensureKeysForChat(chat, myUserId);
    } catch {
      // A failed fetch just means the next round has to try again.
    }

    plain = await GroupE2EEService.decryptGroupMessage(
      payload,
      chat.id,
      myUserId,
      persistPlaintext,
    );
    if (plain !== null) return plain;

    for (const delay of GroupE2EEService.PEER_KEY_RETRY_DELAYS_MS) {
      if (delay > 0) await GroupE2EEService.wait(delay);
      try {
        await GroupE2EEService.refreshPeerKeys(chat, myUserId);
      } catch {
        // Keep trying — the chain may still be on its way.
      }
      plain = await GroupE2EEService.decryptGroupMessage(
        payload,
        chat.id,
        myUserId,
        persistPlaintext,
      );
      if (plain !== null) return plain;
    }

    return null;
  }

  private static wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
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
      const key = await IdentityService.identityKeyOf(userId);
      if (key) return key;
    }
    return null;
  }

  /**
   * Encrypt a group message under this device's send chain.
   * Returns `null` when the chat cannot be sealed.
   */
  static async encryptGroupMessage(
    chat: Chat,
    myUserId: string,
    plaintext: string,
  ): Promise<string | null> {
    if (!GroupE2EEService.isGroupChat(chat)) return null;
    if (!plaintext) return null;
    if (plaintext.length > 10000) return null;

    const state = await SignalStore.getGroupSelfState(chat.id);
    if (!state) return null;

    let chain: Uint8Array;
    try {
      chain = hexToBytes(state.chainKeyHex);
    } catch {
      return null;
    }

    const iteration = state.iteration;
    let step: { messageKey: Uint8Array; nextChainKey: Uint8Array };
    try {
      step = ratchetStep(chain);
    } catch {
      return null;
    }

    const envelope = sealGroupMessage({
      plaintext,
      senderId: myUserId,
      iteration,
      messageKey: step.messageKey,
    });

    // Persist the advanced chain *and* the message key just used. The message
    // key is unrecoverable later (the chain it came from is discarded), so
    // without this the device could not decrypt its own sent history after a
    // reload.
    const sentKeys = {
      ...state.sentKeys,
      [String(iteration)]: bytesToHex(step.messageKey),
    };

    await SignalStore.putGroupSelfState(chat.id, {
      ...state,
      chainKeyHex: bytesToHex(step.nextChainKey),
      iteration: iteration + 1,
      sentKeys: GroupE2EEService.boundKeys(sentKeys, MAX_CACHED_SENT),
    });

    return envelope;
  }

  /**
   * Decrypt a group envelope.
   *
   * `persistPlaintext` receives the body *before* the chain is advanced. A
   * group message key is single-use as well: a chain that moved past a
   * message whose body was never taken is a body that can never be read
   * again, and a chain that did not move past it would leave every later
   * message undecryptable.
   *
   * Returns `null` when the chain is unknown or the message cannot be opened.
   */
  static async decryptGroupMessage(
    payload: string,
    chatId: string,
    myUserId: string,
    persistPlaintext?: (plaintext: string) => Promise<void>,
  ): Promise<string | null> {
    const envelope = parseGroupEnvelope(payload);
    if (!envelope) return null;

    try {
      // Own message: the key was cached at send time.
      if (envelope.s === myUserId) {
        const self = await SignalStore.getGroupSelfState(chatId);
        const hex = self?.sentKeys?.[String(envelope.it)];
        if (!hex) return null;
        const own = openGroupMessage(envelope, hexToBytes(hex));
        if (persistPlaintext) await persistPlaintext(own);
        return own;
      }

      const state = await SignalStore.getGroupPeerState(chatId, envelope.s);
      if (!state) return null;

      const resolved = await GroupE2EEService.resolveMessageKey(state, envelope.it);
      if (!resolved) return null;

      const plaintext = openGroupMessage(envelope, resolved.messageKey);

      // Take the body first: if that fails, the chain stays where it is and
      // the message remains openable.
      if (persistPlaintext) await persistPlaintext(plaintext);

      // Only commit the advanced state once the body has been taken and the
      // decryption actually succeeded, so a failed attempt cannot
      // desynchronise the chain.
      await SignalStore.putGroupPeerState(chatId, envelope.s, {
        chainKeyHex: resolved.nextChainKeyHex,
        iteration: envelope.it + 1,
        skipped: resolved.skipped,
      });

      return plaintext;
    } catch {
      return null;
    }
  }

  /**
   * Produce the message key for `target`, stepping the chain forward if needed.
   */
  private static async resolveMessageKey(
    state: { chainKeyHex: string; iteration: number; skipped: Record<string, string> },
    target: number,
  ): Promise<{
    messageKey: Uint8Array;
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
          messageKey: hexToBytes(cached),
          nextChainKeyHex: state.chainKeyHex,
          skipped,
        };
      } catch {
        return null;
      }
    }

    if (target - state.iteration > MAX_SKIP) return null;

    let chain: Uint8Array;
    try {
      chain = hexToBytes(state.chainKeyHex);
    } catch {
      return null;
    }

    let current = state.iteration;
    while (current < target) {
      const step = ratchetStep(chain);
      if (Object.keys(skipped).length < MAX_CACHED_SKIPPED) {
        skipped[String(current)] = bytesToHex(step.messageKey);
      }
      chain = step.nextChainKey;
      current += 1;
    }

    const finalStep = ratchetStep(chain);
    return {
      messageKey: finalStep.messageKey,
      nextChainKeyHex: bytesToHex(finalStep.nextChainKey),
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
    for (const key of keep) out[String(key)] = map[String(key)];
    return out;
  }
}

export default GroupE2EEService;
