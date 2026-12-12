import { WebSocket } from 'ws';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'twine-sync-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = join(dir, 'sync.db');
process.env.UPLOADS_DIR = join(dir, 'uploads');
const { db, initDatabase } = await import('../db/index.js');
const { AuthService } = await import('../services/auth.service.js');
const { ChatService } = await import('../services/chat.service.js');
const { MetricsService } = await import('../services/metrics.service.js');
const { setupWebSocketGateway } = await import('../ws/gateway.js');
initDatabase();
const server = createServer();
const gateway = setupWebSocketGateway(server);
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const WS_URL = `ws://127.0.0.1:${address.port}/ws`;
process.on('exit', () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
});

async function runCrossPlatformSyncSuite() {
    console.log('\n===============================================================');
    console.log('🔄 RUNNING CROSS-PLATFORM (WEB & ANDROID) REAL-TIME SYNC SUITE');
    console.log('===============================================================\n');

    const aliceToken = AuthService.login('alice', 'password123').token;
    const bobToken = AuthService.login('bob', 'password123').token;
    const chat = await ChatService.getOrCreateDirectChat('usr_alice_001', 'usr_bob_002');

    // The sync assertions compare literal message text.
    db.run('UPDATE chats SET is_e2ee = 0 WHERE id = ?', [chat.id]);

    function connectClient(
        name: string,
        token: string,
        deviceId: string
    ): Promise<{
        ws: WebSocket;
        receiveFrame: (type: string, timeoutMs?: number) => Promise<any>;
    }> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(WS_URL);
            const listeners = new Map<string, (payload: any) => void>();

            ws.on('open', () => {
                ws.send(
                    JSON.stringify({
                        type: 'auth:handshake',
                        payload: { token, device_id: deviceId },
                        correlation_id: `corr_${Date.now()}`,
                    })
                );
            });

            ws.on('message', (raw: string) => {
                try {
                    const frame = JSON.parse(raw.toString());
                    if (listeners.has(frame.type)) {
                        const cb = listeners.get(frame.type)!;
                        listeners.delete(frame.type);
                        cb(frame.payload);
                    }
                } catch (e) {
                    console.error(`[${name}] error parsing frame:`, e);
                }
            });

            ws.on('error', reject);

            const receiveFrame = (type: string, timeoutMs = 3000): Promise<any> => {
                return new Promise((res, rej) => {
                    const timer = setTimeout(() => {
                        listeners.delete(type);
                        rej(new Error(`Timeout waiting for ${type} on ${name}`));
                    }, timeoutMs);

                    listeners.set(type, (payload) => {
                        clearTimeout(timer);
                        res(payload);
                    });
                });
            };

            // Wait for auth ack
            receiveFrame('auth:ack')
                .then(() => {
                    resolve({ ws, receiveFrame });
                })
                .catch(reject);
        });
    }

    const results: { testName: string; latencyMs: number; passed: boolean }[] = [];

    try {
        console.log(
            '▶ [1/6] Connecting Alice (Web Desktop), Alice (Android Mobile), and Bob (Android Mobile)...'
        );
        const aliceWeb = await connectClient('Alice (Web)', aliceToken, 'device_web_chrome_01');
        const aliceAndroid = await connectClient(
            'Alice (Android)',
            aliceToken,
            'device_android_pixel_02'
        );
        const bobAndroid = await connectClient(
            'Bob (Android)',
            bobToken,
            'device_android_galaxy_03'
        );
        console.log('  ✅ All 3 multi-device clients authenticated over WebSockets.\n');

        assert.match(MetricsService.getMetricsText(), /aerogram_ws_messages_received_total 3\n/);
        const start = Date.now();
        const call = { call_id: 'call-sync', target_user_id: 'usr_bob_002', call_type: 'video', offer: {type:'offer', sdp:'test'} };
        const incoming = bobAndroid.receiveFrame('webrtc:incoming_call');
        aliceWeb.ws.send(JSON.stringify({ type: 'webrtc:call_user', payload: call }));
        assert.deepEqual((await incoming).offer, call.offer);
        const accepted = aliceWeb.receiveFrame('webrtc:call_accepted');
        bobAndroid.ws.send(JSON.stringify({type: 'webrtc:answer', payload: {
            call_id: call.call_id, target_user_id: 'usr_alice_001', answer: {type:'answer', sdp:'reply'}
        }}));
        assert.equal((await accepted).answer.sdp, 'reply');
        const ended = bobAndroid.receiveFrame('webrtc:call_ended');
        aliceWeb.ws.send(JSON.stringify({type:'webrtc:hangup', payload: {...call, reason:'ended'}}));
        assert.equal((await ended).call_id, call.call_id);
        results.push({testName: 'Video offer, answer and hangup', latencyMs: Date.now() - start, passed: true});

        // Test 1: Web -> Android Real-time Message Sync
        console.log(
            '▶ [2/6] Test: Message sent on Alice Web -> instantly synced to Alice Android & Bob Android...'
        );
        const t0 = Date.now();
        const androidPromise = aliceAndroid.receiveFrame('chat:new_message');
        const bobPromise = bobAndroid.receiveFrame('chat:new_message');

        aliceWeb.ws.send(
            JSON.stringify({
                type: 'chat:send_message',
                payload: {
                    temp_id: `temp_${Date.now()}`,
                    chat_id: chat.id,
                    content: 'Cross-platform sync verification: Hello from Web Desktop!',
                    type: 'TEXT',
                },
            })
        );

        const [aliceAndroidPayload, bobPayload] = await Promise.all([androidPromise, bobPromise]);
        const t1 = Date.now() - t0;
        const msgId = aliceAndroidPayload.message.id;

        if (
            aliceAndroidPayload.message.content_text ===
            'Cross-platform sync verification: Hello from Web Desktop!'
        ) {
            console.log(`  ✅ Alice Android synced message in ${t1}ms (Payload matched)`);
            results.push({
                testName: 'Message Sync (Web -> Android)',
                latencyMs: t1,
                passed: true,
            });
        }

        // Test 2: Android -> Web Real-time Message Edit
        console.log(
            '▶ [3/6] Test: Message edited on Alice Android -> instantly updated on Alice Web & Bob Android...'
        );
        const tEdit0 = Date.now();
        const webEditPromise = aliceWeb.receiveFrame('chat:message_edited');
        const bobEditPromise = bobAndroid.receiveFrame('chat:message_edited');

        aliceAndroid.ws.send(
            JSON.stringify({
                type: 'chat:edit_message',
                payload: {
                    message_id: msgId,
                    chat_id: chat.id,
                    content_text:
                        'Cross-platform sync verification: Edited from Android Mobile! 🚀',
                },
            })
        );

        const [webEditPayload] = await Promise.all([webEditPromise, bobEditPromise]);
        const tEdit1 = Date.now() - tEdit0;

        if (webEditPayload.message.content_text.includes('Edited from Android Mobile')) {
            console.log(`  ✅ Alice Web synced message edit in ${tEdit1}ms`);
            results.push({
                testName: 'Message Edit Sync (Android -> Web)',
                latencyMs: tEdit1,
                passed: true,
            });
        }

        // Test 3: Reaction Sync across devices
        console.log(
            '▶ [4/6] Test: Bob reacts with ❤️ on Android -> Alice Web & Alice Android receive reaction...'
        );
        const tReact0 = Date.now();
        const aliceWebReact = aliceWeb.receiveFrame('chat:reaction_updated');
        const aliceAndroidReact = aliceAndroid.receiveFrame('chat:reaction_updated');

        bobAndroid.ws.send(
            JSON.stringify({
                type: 'chat:react',
                payload: {
                    message_id: msgId,
                    emoji: '❤️',
                },
            })
        );

        await Promise.all([aliceWebReact, aliceAndroidReact]);
        const tReact1 = Date.now() - tReact0;
        console.log(`  ✅ Reaction synced across all devices in ${tReact1}ms`);
        results.push({ testName: 'Reaction Interaction Sync', latencyMs: tReact1, passed: true });

        // Test 4: Read Receipt Sync across devices
        console.log(
            '▶ [5/6] Test: Read receipt marked on Bob Android -> Alice Web & Android receive DELIVERED/READ update...'
        );
        const tReceipt0 = Date.now();
        const aliceWebReceipt = aliceWeb.receiveFrame('chat:receipt_update');
        const aliceAndroidReceipt = aliceAndroid.receiveFrame('chat:receipt_update');

        bobAndroid.ws.send(
            JSON.stringify({
                type: 'chat:read_receipt',
                payload: {
                    chat_id: chat.id,
                    message_id: msgId,
                },
            })
        );

        await Promise.all([aliceWebReceipt, aliceAndroidReceipt]);
        const tReceipt1 = Date.now() - tReceipt0;
        console.log(`  ✅ Read receipt synced across all devices in ${tReceipt1}ms`);
        results.push({ testName: 'Read Receipt Sync', latencyMs: tReceipt1, passed: true });

        // Test 5: Message Deletion Sync
        console.log(
            '▶ [6/6] Test: Alice deletes message on Web -> Deleted on Alice Android & Bob Android...'
        );
        const tDel0 = Date.now();
        const aliceAndroidDel = aliceAndroid.receiveFrame('chat:message_deleted');
        const bobDel = bobAndroid.receiveFrame('chat:message_deleted');

        aliceWeb.ws.send(
            JSON.stringify({
                type: 'chat:delete_message',
                payload: {
                    message_id: msgId,
                },
            })
        );

        await Promise.all([aliceAndroidDel, bobDel]);
        const tDel1 = Date.now() - tDel0;
        console.log(`  ✅ Message deletion synced across all devices in ${tDel1}ms`);
        results.push({ testName: 'Message Deletion Sync', latencyMs: tDel1, passed: true });

        assert.equal(results.length, 6);
        const { PresenceService } = await import('../services/presence.service.js');
        // Simulate a device disconnecting between the open check and send().
        const stale = PresenceService.registerConnection('usr_charlie_003', {
            readyState: WebSocket.OPEN,
            send() { throw new Error('simulated disconnect'); }
        } as unknown as WebSocket);
        const offlineStart = Date.now();
        const offline = aliceWeb.receiveFrame('webrtc:call_ended');
        aliceWeb.ws.send(JSON.stringify({type:'webrtc:call_user', payload: {...call, target_user_id:'usr_charlie_003'}}));
        assert.equal((await offline).reason, 'offline');
        PresenceService.removeConnection(stale);
        results.push({testName: 'Disconnected callee feedback', latencyMs: Date.now() - offlineStart, passed: true});
        aliceWeb.ws.close();
        aliceAndroid.ws.close();
        bobAndroid.ws.close();
        await new Promise<void>(resolve => gateway.close(() => resolve()));
        server.close();
        assert.match(MetricsService.getMetricsText(), /aerogram_ws_active_connections 0\n/);

        console.log('\n===============================================================');
        console.log('📊 CROSS-PLATFORM INTERCONNECTION & SYNC SUMMARY:');
        console.log('===============================================================');
        for (const r of results) {
            console.log(`  ✅ [PASS] ${r.testName} (Latency: ${r.latencyMs}ms)`);
        }
        console.log(
            `\nTotal Cross-Platform Tests: ${results.length} | Passed: ${results.length} | Failed: 0\n`
        );
    } catch (err) {
        console.error('❌ Cross-Platform Sync Test Failed:', err);
        process.exit(1);
    }

    // Open Redis/SQLite handles keep the event loop alive, so exit explicitly
    // instead of leaving the process to hang after a successful run.
    process.exit(0);
}

runCrossPlatformSyncSuite().catch((err) => {
    console.error('Fatal Cross-Platform Sync Failure:', err);
    process.exit(1);
});
