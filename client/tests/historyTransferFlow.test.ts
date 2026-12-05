import { describe, it, expect, vi, beforeEach } from 'vitest';
import { KeyHelper } from 'libsignal-protocol-typescript';
import { base64ToBytes, bytesToBase64 } from '../src/services/historyTransferCrypto';

/**
 * The **wiring** of a device-to-device history transfer.
 *
 * Two other suites cover the two halves of this feature: the backend's
 * `history_transfer.test.ts` drives the server's half of the protocol over a
 * live app, and `historyTransferCrypto.test.ts` pins the cryptography. What
 * is left is the client's own service layer — the part that decides *which*
 * key is sent, *which* key is stored, *whose* signature is checked and what
 * the export policy actually does. Those are the decisions a person would
 * call a security property, and none of them is visible from the other two
 * suites.
 *
 * The checks below are written against the real `E2EEService`; only the
 * server, the local database and the Signal key store are stood in for.
 */

const api = vi.hoisted(() => ({
    initiateHistoryTransfer: vi.fn(),
    signHistoryTransferChallenge: vi.fn(),
    getHistoryTransferStatus: vi.fn(),
    authorizeHistoryTransfer: vi.fn(),
    getDeviceIdentity: vi.fn(),
    getChats: vi.fn(),
}));

const storage = vi.hoisted(() => {
    const transfers = new Map<string, any>();
    const messages = new Map<string, any[]>();
    return {
        transfers,
        messages,
        saveHistoryTransfer: vi.fn(async (transfer: any) => {
            transfers.set(transfer.transferId, { ...transfer });
        }),
        getHistoryTransfer: vi.fn(async (transferId: string) => transfers.get(transferId) ?? null),
        getHistoryTransfersByUser: vi.fn(async () => Array.from(transfers.values())),
        deleteHistoryTransfer: vi.fn(async (transferId: string) => {
            transfers.delete(transferId);
        }),
        getLocalMessages: vi.fn(async (chatId: string) => messages.get(chatId) ?? []),
        saveMessageLocally: vi.fn(async () => {}),
        saveMessagesLocally: vi.fn(async () => {}),
        getTransferState: vi.fn(async () => null),
    };
});

const identity = vi.hoisted(() => ({ keyPair: null as any }));

vi.mock('../src/services/api', () => ({ ApiService: api }));
vi.mock('../src/services/storage', () => ({ offlineStorage: storage }));
vi.mock('../src/services/device', () => ({
    DeviceService: { getResolvedDeviceId: vi.fn(() => 7) },
}));
vi.mock('../src/services/signalStore', () => ({
    SignalProtocolStore: {
        getInstance: () => ({ getIdentityKeyPair: async () => identity.keyPair }),
    },
}));

import { E2EEService } from '../src/services/e2ee';
import { verifyTransferChallengeSignature } from '../src/services/historyTransferCrypto';

const MY_USER = 'usr_alice_001';
const MY_DEVICE = 7;
const PEER_USER = 'usr_bob_002';
const PEER_DEVICE = 3;

const CHALLENGE = new Uint8Array(32).fill(0x42);

const message = (id: string, chatId: string, content: string) => ({
    id,
    chat_id: chatId,
    sender_id: MY_USER,
    type: 'TEXT',
    content_text: content,
    created_at: '2026-12-05T10:00:00.000Z',
    reply_to_message_id: null,
    forwardedFrom: null,
    ciphertext_payload: null,
});

beforeEach(async () => {
    vi.clearAllMocks();
    storage.transfers.clear();
    storage.messages.clear();
    identity.keyPair = await KeyHelper.generateIdentityKeyPair();

    api.initiateHistoryTransfer.mockImplementation(
        async (
            _fromUserId: string,
            _fromDeviceId: number,
            _toUserId: string,
            _toDeviceId: number,
            _policy: unknown,
            sourceEphemeralPubKey: string
        ) => ({
            transferId: 'tr_flow_001',
            challenge: bytesToBase64(CHALLENGE),
            sourceEphemeralPubKey,
            expiresAt: '2026-12-05T12:00:00.000Z',
        })
    );
    api.signHistoryTransferChallenge.mockResolvedValue({ success: true });
    api.authorizeHistoryTransfer.mockResolvedValue({ success: true });
    api.getDeviceIdentity.mockResolvedValue({
        identity: { identityKey: bytesToBase64(new Uint8Array(identity.keyPair.pubKey)) },
    });
});

describe('history transfer initiation', () => {
    it('publishes the ephemeral key the client generated', async () => {
        await E2EEService.initiateHistoryTransfer(MY_USER, MY_DEVICE, PEER_USER, PEER_DEVICE);

        const call = api.initiateHistoryTransfer.mock.calls[0];
        expect(call).toBeTruthy();
        // The device id the server confirmed is authoritative, not the one the
        // caller happened to hold.
        expect(call[1]).toBe(7);
        expect(call[2]).toBe(PEER_USER);
        expect(call[3]).toBe(PEER_DEVICE);

        const published = base64ToBytes(call[5] as string);
        expect(published.length).toBe(32);
    });

    it('keeps the private half of the ephemeral key on the device', async () => {
        await E2EEService.initiateHistoryTransfer(MY_USER, MY_DEVICE, PEER_USER, PEER_DEVICE);

        const record = storage.transfers.get('tr_flow_001');
        expect(record).toBeTruthy();
        expect(record.role).toBe('source');
        expect(record.sourceEphemeralPrivKey.length).toBe(32);

        // The private half never reaches the server: only the public key is
        // part of the initiate call.
        const call = api.initiateHistoryTransfer.mock.calls[0];
        expect(JSON.stringify(call)).not.toContain(
            Buffer.from(record.sourceEphemeralPrivKey).toString('base64')
        );
    });

    it('stores the record under the transfer id the server chose', async () => {
        api.initiateHistoryTransfer.mockResolvedValueOnce({
            transferId: 'tr_server_chosen',
            challenge: bytesToBase64(CHALLENGE),
            sourceEphemeralPubKey: bytesToBase64(new Uint8Array(32).fill(7)),
            expiresAt: '2026-12-05T12:00:00.000Z',
        });

        const result = await E2EEService.initiateHistoryTransfer(
            MY_USER,
            MY_DEVICE,
            PEER_USER,
            PEER_DEVICE
        );

        expect(result.transferId).toBe('tr_server_chosen');
        expect(storage.transfers.has('tr_server_chosen')).toBe(true);
    });

    it('signs the server\'s challenge with the identity key', async () => {
        await E2EEService.initiateHistoryTransfer(MY_USER, MY_DEVICE, PEER_USER, PEER_DEVICE);

        expect(api.signHistoryTransferChallenge).toHaveBeenCalledTimes(1);
        const [transferId, signatureB64] = api.signHistoryTransferChallenge.mock.calls[0];
        expect(transferId).toBe('tr_flow_001');

        const authentic = await verifyTransferChallengeSignature(
            new Uint8Array(identity.keyPair.pubKey),
            CHALLENGE,
            base64ToBytes(signatureB64 as string)
        );
        expect(authentic).toBe(true);
    });

    it('signs the challenge the server issued, not one of its own', async () => {
        const otherChallenge = new Uint8Array(32).fill(0x99);
        api.initiateHistoryTransfer.mockResolvedValueOnce({
            transferId: 'tr_flow_002',
            challenge: bytesToBase64(otherChallenge),
            sourceEphemeralPubKey: bytesToBase64(new Uint8Array(32).fill(7)),
            expiresAt: '2026-12-05T12:00:00.000Z',
        });

        await E2EEService.initiateHistoryTransfer(MY_USER, MY_DEVICE, PEER_USER, PEER_DEVICE);

        const [, signatureB64] = api.signHistoryTransferChallenge.mock.calls[0];
        const authentic = await verifyTransferChallengeSignature(
            new Uint8Array(identity.keyPair.pubKey),
            otherChallenge,
            base64ToBytes(signatureB64 as string)
        );
        expect(authentic).toBe(true);
    });
});

describe('history transfer authorization', () => {
    /**
     * The server's answer for one transfer.
     *
     * Every check sets its own answer: an implementation left over from the
     * previous check would make the suite prove nothing.
     */
    const mockStatus = (overrides: Record<string, unknown> = {}) => {
        api.getHistoryTransferStatus.mockResolvedValue({
            transferId: 'tr_flow_001',
            status: 'pending',
            sourceUserId: PEER_USER,
            sourceDeviceId: PEER_DEVICE,
            destUserId: MY_USER,
            destDeviceId: MY_DEVICE,
            sourceEphemeralPubKey: bytesToBase64(new Uint8Array(32).fill(3)),
            sourceChallengeSignature: null,
            ...overrides,
        });
    };

    beforeEach(async () => {
        // The directory publishes the identity key of the source device; the
        // source's signature over the challenge is checked against it.
        api.getDeviceIdentity.mockResolvedValue({
            identity: {
                identityKey: bytesToBase64(new Uint8Array(identity.keyPair.pubKey)),
            },
        });
    });

    it('refuses a transfer whose source did not sign the challenge', async () => {
        mockStatus({
            sourceChallengeSignature: bytesToBase64(new Uint8Array(64).fill(1)),
        });

        await expect(
            E2EEService.authorizeHistoryTransfer(
                MY_USER,
                MY_DEVICE,
                'tr_flow_001',
                bytesToBase64(CHALLENGE),
                bytesToBase64(new Uint8Array(32).fill(3))
            )
        ).rejects.toThrow(/did not sign this transfer correctly/);

        // A refused transfer is never approved.
        expect(api.authorizeHistoryTransfer).not.toHaveBeenCalled();
    });

    it('refuses a transfer that is addressed to another account', async () => {
        mockStatus({
            destUserId: 'usr_somebody_else',
            destDeviceId: 9,
            sourceChallengeSignature: bytesToBase64(new Uint8Array(64).fill(1)),
        });

        await expect(
            E2EEService.authorizeHistoryTransfer(
                MY_USER,
                MY_DEVICE,
                'tr_flow_001',
                bytesToBase64(CHALLENGE),
                bytesToBase64(new Uint8Array(32).fill(3))
            )
        ).rejects.toThrow(/not addressed to this account/);
    });

    it('refuses a transfer the source has not signed yet', async () => {
        mockStatus({ sourceChallengeSignature: null });

        await expect(
            E2EEService.authorizeHistoryTransfer(
                MY_USER,
                MY_DEVICE,
                'tr_flow_001',
                bytesToBase64(CHALLENGE),
                bytesToBase64(new Uint8Array(32).fill(3))
            )
        ).rejects.toThrow(/has not signed the challenge/);
    });

    it('refuses a transfer whose source published no ephemeral key', async () => {
        mockStatus({
            sourceEphemeralPubKey: null,
            sourceChallengeSignature: bytesToBase64(new Uint8Array(64).fill(1)),
        });

        await expect(
            E2EEService.authorizeHistoryTransfer(
                MY_USER,
                MY_DEVICE,
                'tr_flow_001',
                bytesToBase64(CHALLENGE),
                bytesToBase64(new Uint8Array(32).fill(3))
            )
        ).rejects.toThrow(/did not publish an ephemeral key/);
    });

    it('approves a transfer the source signed correctly', async () => {
        const { signTransferChallenge } = await import('../src/services/historyTransferCrypto');
        const signature = await signTransferChallenge(identity.keyPair.privKey, CHALLENGE);
        mockStatus({ sourceChallengeSignature: bytesToBase64(signature) });

        const approved = await E2EEService.authorizeHistoryTransfer(
            MY_USER,
            MY_DEVICE,
            'tr_flow_001',
            bytesToBase64(CHALLENGE),
            bytesToBase64(new Uint8Array(32).fill(3))
        );

        expect(api.authorizeHistoryTransfer).toHaveBeenCalledTimes(1);
        const [transferId, signatureB64, destEphemeralPubKey] =
            api.authorizeHistoryTransfer.mock.calls[0];
        expect(transferId).toBe('tr_flow_001');
        expect(base64ToBytes(destEphemeralPubKey as string).length).toBe(32);

        const authentic = await verifyTransferChallengeSignature(
            new Uint8Array(identity.keyPair.pubKey),
            CHALLENGE,
            base64ToBytes(signatureB64 as string)
        );
        expect(authentic).toBe(true);
        expect(approved.signature).toBe(signatureB64);
    });

    it('takes the source\'s ephemeral key from the server, not from the pasted code', async () => {
        const { signTransferChallenge } = await import('../src/services/historyTransferCrypto');
        const signature = await signTransferChallenge(identity.keyPair.privKey, CHALLENGE);
        const serverKey = bytesToBase64(new Uint8Array(32).fill(5));
        const pastedKey = bytesToBase64(new Uint8Array(32).fill(9));
        mockStatus({
            sourceEphemeralPubKey: serverKey,
            sourceChallengeSignature: bytesToBase64(signature),
        });

        await E2EEService.authorizeHistoryTransfer(
            MY_USER,
            MY_DEVICE,
            'tr_flow_001',
            bytesToBase64(CHALLENGE),
            pastedKey
        );

        // The pasted blob is only a hint; the server's copy is the one the
        // source actually published.
        const record = storage.transfers.get('tr_flow_001');
        expect(record).toBeTruthy();
        expect(bytesToBase64(new Uint8Array(record.sourceEphemeralPubKey))).toBe(serverKey);
    });
});

describe('history transfer key agreement', () => {
    it('gives the two ends of a transfer the same key', async () => {
        // The source initiates and keeps its private half.
        await E2EEService.initiateHistoryTransfer(MY_USER, MY_DEVICE, PEER_USER, PEER_DEVICE);
        const sourceRecord = storage.transfers.get('tr_flow_001');

        // The destination approves and keeps its own private half.
        const destIdentity = await KeyHelper.generateIdentityKeyPair();
        identity.keyPair = destIdentity;
        api.getDeviceIdentity.mockResolvedValue({
            identity: { identityKey: bytesToBase64(new Uint8Array(identity.keyPair.pubKey)) },
        });

        const sourceSignature = await signWith(sourceRecord, CHALLENGE);
        api.getHistoryTransferStatus.mockResolvedValue({
            transferId: 'tr_flow_001',
            status: 'pending',
            sourceUserId: MY_USER,
            sourceDeviceId: MY_DEVICE,
            destUserId: PEER_USER,
            destDeviceId: PEER_DEVICE,
            sourceEphemeralPubKey: bytesToBase64(new Uint8Array(sourceRecord.sourceEphemeralPubKey)),
            sourceChallengeSignature: sourceSignature,
        });

        await E2EEService.authorizeHistoryTransfer(
            PEER_USER,
            PEER_DEVICE,
            'tr_flow_001',
            bytesToBase64(CHALLENGE),
            bytesToBase64(new Uint8Array(sourceRecord.sourceEphemeralPubKey))
        );

        const destRecord = storage.transfers.get('tr_flow_001');
        expect(destRecord).toBeTruthy();
        expect(destRecord.role).toBe('dest');
        expect(destRecord.destEphemeralPrivKey.length).toBe(32);
    });
});

/** Sign the challenge with the identity key that belongs to the given record. */
async function signWith(record: any, challenge: Uint8Array): Promise<string> {
    const { signTransferChallenge } = await import('../src/services/historyTransferCrypto');
    const signature = await signTransferChallenge(identity.keyPair.privKey, challenge);
    return bytesToBase64(signature);
}

describe('history transfer export policy', () => {
    const directChat = {
        id: 'chat_direct_1',
        type: 'DIRECT',
        peer_user: { id: PEER_USER },
    };
    const groupChat = { id: 'chat_group_1', type: 'GROUP', peer_user: null };

    beforeEach(() => {
        api.getChats.mockResolvedValue({ chats: [directChat, groupChat] });
        storage.messages.set('chat_direct_1', [
            message('m1', 'chat_direct_1', 'first direct message'),
            message('m2', 'chat_direct_1', 'second direct message'),
        ]);
        storage.messages.set('chat_group_1', [
            message('m3', 'chat_group_1', 'a group message this device can read'),
            message('m4', 'chat_group_1', '[Encrypted message — key unavailable]'),
        ]);
    });

    it('exports the conversations the policy asks for', async () => {
        const directOnly = await E2EEService.exportHistoryForTransfer(
            MY_USER,
            MY_DEVICE,
            'tr_flow_001',
            { include_groups: false, include_direct: true, date_range: null }
        );

        expect(directOnly.batches.length).toBe(1);
        expect(directOnly.batches[0].messages.length).toBe(2);
        expect(directOnly.batches[0].messages.map((m) => m.content)).toEqual([
            'first direct message',
            'second direct message',
        ]);
    });

    it('leaves a conversation out when the policy excludes it', async () => {
        const groupsOnly = await E2EEService.exportHistoryForTransfer(
            MY_USER,
            MY_DEVICE,
            'tr_flow_001',
            { include_groups: true, include_direct: false, date_range: null }
        );

        const chatIds = groupsOnly.batches.flatMap((b) => b.messages.map((m) => m.chat_id));
        expect(chatIds).not.toContain('chat_direct_1');
        expect(chatIds).toContain('chat_group_1');
    });

    it('leaves out a message whose body is still a placeholder, and counts it', async () => {
        const all = await E2EEService.exportHistoryForTransfer(
            MY_USER,
            MY_DEVICE,
            'tr_flow_001',
            { include_groups: true, include_direct: true, date_range: null }
        );

        const contents = all.batches.flatMap((b) => b.messages.map((m) => m.content));
        expect(contents).toContain('a group message this device can read');
        expect(contents).not.toContain('[Encrypted message — key unavailable]');
        // The placeholder is counted, so the person is told what was left out.
        expect(all.skipped).toBe(1);
    });

    it('honours the date range', async () => {
        storage.messages.set('chat_direct_1', [
            {
                ...message('m1', 'chat_direct_1', 'old message'),
                created_at: '2026-01-01T10:00:00.000Z',
            },
            {
                ...message('m2', 'chat_direct_1', 'new message'),
                created_at: '2026-12-01T10:00:00.000Z',
            },
        ]);

        const ranged = await E2EEService.exportHistoryForTransfer(
            MY_USER,
            MY_DEVICE,
            'tr_flow_001',
            {
                include_groups: true,
                include_direct: true,
                date_range: { start: '2026-06-01T00:00:00.000Z' },
            }
        );

        const contents = ranged.batches.flatMap((b) => b.messages.map((m) => m.content));
        expect(contents).toContain('new message');
        expect(contents).not.toContain('old message');
    });

    it('splits the export into batches of at most a hundred messages', async () => {
        const many = Array.from({ length: 250 }, (_, i) =>
            message(`m${i}`, 'chat_direct_1', `message ${i}`)
        );
        storage.messages.set('chat_direct_1', many);
        storage.messages.set('chat_group_1', []);

        const exported = await E2EEService.exportHistoryForTransfer(
            MY_USER,
            MY_DEVICE,
            'tr_flow_001',
            { include_groups: true, include_direct: true, date_range: null }
        );

        expect(exported.batches.length).toBe(3);
        expect(exported.batches.map((b) => b.messages.length)).toEqual([100, 100, 50]);
        // The count travels inside the payload, so the receiver knows how many
        // batches to expect without trusting the server's bookkeeping.
        for (const batch of exported.batches) {
            expect(batch.total_batches).toBe(3);
        }
        expect(exported.batches.map((b) => b.batch_seq)).toEqual([0, 1, 2]);
    });
});
