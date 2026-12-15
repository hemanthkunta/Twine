import { beforeEach, describe, expect, it } from '@jest/globals';
import { bytesToBase64, loadLibsignal, utf8Encode } from '../src/services/crypto';
import { E2EEService } from '../src/services/e2ee';
import OfflineStorageService from '../src/services/offlineStorage';
import { SignalClientService } from '../src/services/signalClient';
import { Chat, Message } from '../src/types';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetAsyncStorage } from '../test/mocks/async-storage';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/** Alice's browser installation and Bob's phone. */
const ALICE_DEVICE = 1;
const BOB_DEVICE = 2;

const CHAT_ID = 'chat_alice_bob';

function chat(): Chat {
  return {
    id: CHAT_ID,
    type: 'DIRECT',
    is_saved_messages: false,
    peer_user: { id: ALICE } as Chat['peer_user'],
  } as Chat;
}

function incomingMessage(ciphertextPayload: string): Message {
  return {
    id: 'msg_from_browser',
    chat_id: CHAT_ID,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: '',
    ciphertext_payload: ciphertextPayload,
    is_deleted: false,
    is_edited: false,
    status: 'SENT',
    created_at: '2026-11-28T10:22:40.000Z',
    updated_at: '2026-11-28T10:22:40.000Z',
  };
}

/**
 * The body of a sealed message has to survive a restart.
 *
 * A Signal message key is single-use: once the body has been read, it can
 * never be read again, and the server only ever holds the ciphertext. A
 * client that does not keep the body locally therefore shows a placeholder
 * for every message after a restart — which is exactly what the phone did.
 */
describe('mobile sealed history', () => {
  let server: FakeServer;

  beforeEach(() => {
    resetSecureStore();
    resetAsyncStorage();
    SignalClientService.reset();
    E2EEService.reset();
    OfflineStorageService.dropMemoryCache();
    server = new FakeServer();
    server.install();
  });

  /** Alice seals a message for Bob's phone, as the browser client does. */
  async function sealFromBrowser(body: string): Promise<string> {
    const alice = await SignalClientService.generatePreKeyBundle(ALICE, ALICE_DEVICE, {
      preKeyCount: 3,
    });
    const bob = await SignalClientService.generatePreKeyBundle(BOB, BOB_DEVICE, {
      preKeyCount: 3,
    });
    server.reply('GET', `/keys/bundle/${ALICE}/${ALICE_DEVICE}`, 200, { bundle: alice });
    server.reply('GET', `/keys/bundle/${BOB}/${BOB_DEVICE}`, 200, { bundle: bob });
    server.reply('GET', `/keys/devices/${BOB}`, 200, {
      devices: [{ deviceId: BOB_DEVICE, deviceName: 'Phone', publicKey: bob.identityKey,
        identityKey: bob.identityKey, registrationId: bob.registrationId, connected: true,
        isRevoked: false, lastSeenAt: new Date().toISOString() }],
    });
    server.reply('GET', `/keys/devices/${ALICE}`, 200, {
      devices: [
        {
          deviceId: ALICE_DEVICE,
          deviceName: 'Browser',
          publicKey: alice.identityKey,
          isRevoked: false,
          identityKey: alice.identityKey,
          registrationId: alice.registrationId,
          connected: true,
          lastSeenAt: new Date().toISOString(),
        },
      ],
    });

    expect(await SignalClientService.ensureSession(BOB, BOB_DEVICE, ALICE, ALICE_DEVICE)).toBe(
      true,
    );
    expect(await SignalClientService.ensureSession(ALICE, ALICE_DEVICE, BOB, BOB_DEVICE)).toBe(
      true,
    );

    return encryptVersion(body);
  }

  async function encryptVersion(body: string): Promise<string> {
    const libsignal = await loadLibsignal();
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, BOB_DEVICE);
    const envelope = await SignalClientService.encrypt(
      ALICE,
      ALICE_DEVICE,
      bobAddress,
      body,
    );

    // The browser wraps the per-device envelopes in a `multi_device` envelope.
    return bytesToBase64(
      utf8Encode(
        JSON.stringify({
          type: 'multi_device',
          senderDeviceId: ALICE_DEVICE,
          envelopes: [{ deviceId: BOB_DEVICE, envelope }],
        }),
      ),
    );
  }

  it('opens a revised envelope with the same id and keeps the revision across restart', async () => {
    const first = incomingMessage(await sealFromBrowser('before edit'));
    await E2EEService.decryptIncoming(first, BOB, BOB_DEVICE, ALICE, chat());
    expect(first.content_text).toBe('before edit');
    const outgoing = {...chat(),peer_user:{...chat().peer_user!,id:BOB}};
    const edit = await E2EEService.sealEdit(first,'after edit',outgoing,ALICE,ALICE_DEVICE);
    expect(edit.previous_ciphertext_payload).toBe(first.ciphertext_payload);
    expect(JSON.stringify(edit)).not.toContain('after edit');
    const payload = edit.ciphertext_payload;
    const echo = incomingMessage(payload);
    await E2EEService.decryptIncoming(echo,ALICE,ALICE_DEVICE,BOB,outgoing);
    expect(echo.content_text).toBe('after edit');
    const revised = incomingMessage(payload);
    expect(await OfflineStorageService.findKnownBody(BOB, revised)).toBeNull();
    await E2EEService.decryptIncoming(revised, BOB, BOB_DEVICE, ALICE, chat());
    expect(revised.content_text).toBe('after edit');
    E2EEService.reset();
    OfflineStorageService.dropMemoryCache();
    const reopened = incomingMessage(payload);
    await E2EEService.decryptIncoming(reopened, BOB, BOB_DEVICE, ALICE, chat());
    expect(reopened.content_text).toBe('after edit');
    expect(await OfflineStorageService.findKnownBody(BOB, first)).toBeNull();
  });

  it('shows a body again after the app was restarted', async () => {
    const payload = await sealFromBrowser('reply from the browser');

    const first = incomingMessage(payload);
    await E2EEService.decryptIncoming(first, BOB, BOB_DEVICE, ALICE, chat());
    expect(first.content_text).toBe('reply from the browser');

    // The app is restarted: the in-memory state is gone, the device (and the
    // ratchet that already spent this message's key) is not.
    E2EEService.reset();
    OfflineStorageService.dropMemoryCache();

    const afterRestart = incomingMessage(payload);
    await E2EEService.decryptIncoming(afterRestart, BOB, BOB_DEVICE, ALICE, chat());

    expect(afterRestart.content_text).toBe('reply from the browser');
  });

  it('cannot read the body twice without the cache', async () => {
    const payload = await sealFromBrowser('single use');

    const first = incomingMessage(payload);
    await E2EEService.decryptIncoming(first, BOB, BOB_DEVICE, ALICE, chat());
    expect(first.content_text).toBe('single use');

    // Without the local copy the message is unreadable: the key was spent.
    await OfflineStorageService.clearAll();
    E2EEService.reset();
    OfflineStorageService.dropMemoryCache();

    const withoutCache = incomingMessage(payload);
    await E2EEService.decryptIncoming(withoutCache, BOB, BOB_DEVICE, ALICE, chat());

    expect(withoutCache.content_text).toBe('[Unable to decrypt this message]');
  });
});
