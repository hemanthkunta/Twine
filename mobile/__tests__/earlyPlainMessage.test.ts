import { beforeEach, describe, expect, it } from '@jest/globals';
import { loadLibsignal } from '../src/services/crypto';
import { SignalClientService } from '../src/services/signalClient';
import { SignalStore } from '../src/services/signalStore';
import { openWithRetry } from '../src/services/openRetry';
import { FakeServer } from '../test/helpers/fakeServer';
import { resetSecureStore } from '../test/mocks/expo-secure-store';

const ALICE = 'usr_alice_001';
const BOB = 'usr_bob_002';

/**
 * A plain message can arrive before the pre-key message that establishes the
 * session.
 *
 * The pre-key message (type 3) is what creates the session; a plain message
 * (type 1) can only be opened afterwards. The two travel as separate frames,
 * and the client does not open them in a guaranteed order — the socket hands
 * a frame to its handler without waiting, and the identity lookup in front of
 * the open is asynchronous.
 *
 * When the plain message reaches the cipher first, the crypto backend
 * reports an opaque error. The *same* ciphertext opens as soon as the session
 * exists — so the open has to be retried, briefly and only while the failure
 * says "not yet".
 *
 * This is the failure the browser hit in production: a message that never
 * opened, with the reason buried in an opaque cipher error.
 */
describe('a plain message that arrives before the pre-key message', () => {
  let server: FakeServer;

  beforeEach(() => {
    resetSecureStore();
    SignalClientService.reset();
    server = new FakeServer();
    server.install();
  });

  it('fails on the first attempt and opens on a bounded retry', async () => {
    const libsignal = await loadLibsignal();

    const aliceBundle = await SignalClientService.generatePreKeyBundle(ALICE, 1, {
      preKeyCount: 3,
    });
    const bobBundle = await SignalClientService.generatePreKeyBundle(BOB, 1, {
      preKeyCount: 3,
    });
    server.reply('GET', `/keys/bundle/${ALICE}/1`, 200, { bundle: aliceBundle });
    server.reply('GET', `/keys/bundle/${BOB}/1`, 200, { bundle: bobBundle });

    // Alice initiates the session with Bob.
    await SignalClientService.ensureSession(ALICE, 1, BOB, 1);

    const aliceAddress = new libsignal.SignalProtocolAddress(ALICE, 1);
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, 1);

    // The first message carries the pre-key, the second is a plain message
    // on the session the first one establishes.
    const preKeyMessage = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'A1');
    const plainMessage = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'A2');

    // The plain message arrives first: there is no session yet.
    await expect(
      SignalClientService.decrypt(BOB, 1, aliceAddress, plainMessage, async () => {}),
    ).rejects.toThrow();

    // The pre-key message establishes the session.
    await expect(
      SignalClientService.decrypt(BOB, 1, aliceAddress, preKeyMessage, async () => {}),
    ).resolves.toBe('A1');

    // The plain message opens now — the very same ciphertext that failed a
    // moment ago.
    const opened = await openWithRetry(() =>
      SignalClientService.decrypt(BOB, 1, aliceAddress, plainMessage, async () => {}),
    );
    expect(opened).toBe('A2');
  });

  it('never retries a message whose key was already spent', async () => {
    // The key was spent by an earlier read: the body is gone for good, and
    // the retry must not pretend otherwise.
    let attempts = 0;
    await expect(
      openWithRetry(
        async () => {
          attempts++;
          throw Object.assign(new Error('counter was repeated'), {
            name: 'MessageCounterError',
          });
        },
        { delays: [0] },
      ),
    ).rejects.toThrow(/counter was repeated/);
    expect(attempts).toBe(1);
  });

  it('keeps both sides readable when they start a session at the same time', async () => {
    const libsignal = await loadLibsignal();

    const aliceBundle = await SignalClientService.generatePreKeyBundle(ALICE, 1, {
      preKeyCount: 3,
    });
    const bobBundle = await SignalClientService.generatePreKeyBundle(BOB, 1, {
      preKeyCount: 3,
    });
    server.reply('GET', `/keys/bundle/${ALICE}/1`, 200, { bundle: aliceBundle });
    server.reply('GET', `/keys/bundle/${BOB}/1`, 200, { bundle: bobBundle });

    // Both sides initiate at the same moment.
    await SignalClientService.ensureSession(ALICE, 1, BOB, 1);
    await SignalClientService.ensureSession(BOB, 1, ALICE, 1);

    const aliceAddress = new libsignal.SignalProtocolAddress(ALICE, 1);
    const bobAddress = new libsignal.SignalProtocolAddress(BOB, 1);

    const aliceFirst = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'A1');
    const aliceSecond = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'A2');
    const bobFirst = await SignalClientService.encrypt(BOB, 1, aliceAddress, 'B1');

    await expect(
      SignalClientService.decrypt(BOB, 1, aliceAddress, aliceFirst, async () => {}),
    ).resolves.toBe('A1');
    await expect(
      SignalClientService.decrypt(BOB, 1, aliceAddress, aliceSecond, async () => {}),
    ).resolves.toBe('A2');
    await expect(
      SignalClientService.decrypt(ALICE, 1, bobAddress, bobFirst, async () => {}),
    ).resolves.toBe('B1');

    // And the conversation keeps working in both directions.
    const aliceThird = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'A3');
    const bobSecond = await SignalClientService.encrypt(BOB, 1, aliceAddress, 'B2');
    await expect(
      SignalClientService.decrypt(BOB, 1, aliceAddress, aliceThird, async () => {}),
    ).resolves.toBe('A3');
    await expect(SignalClientService.decrypt(ALICE, 1, bobAddress, bobSecond)).resolves.toBe('B2');
    // A session that did not open the last message must still be usable
    // when both peers send again before either side receives the reply.
    for (let i=4;i<=8;i++) {
      const a = await SignalClientService.encrypt(ALICE, 1, bobAddress, 'A'+i);
      const b = await SignalClientService.encrypt(BOB, 1, aliceAddress, 'B'+i);
      await expect(SignalClientService.decrypt(BOB, 1, aliceAddress, a)).resolves.toBe('A'+i);
      await expect(SignalClientService.decrypt(ALICE, 1, bobAddress, b)).resolves.toBe('B'+i);
    }
  });
});
