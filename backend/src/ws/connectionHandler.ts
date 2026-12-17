import { WebSocket, RawData } from 'ws';
import { MetricsService } from '../services/metrics.service.js';
import { ConnectedClient, PresenceService } from '../services/presence.service.js';
import {
    checkNewConnectionRate,
    getConnectionCount,
    incrementConnectionCount,
    decrementConnectionCount,
    MAX_CONCURRENT_CONNECTIONS_PER_IP,
} from './rateLimiter.js';
import { handleMessage } from './messageHandler.js';

import { gatewayStore } from '../db/gatewayStore.js';
import { AuthService } from '../services/auth.service.js';
import { pgLifetime } from '../services/releasePolicy.js';

export function handleConnection(socket: WebSocket, ip: string) {
    // Check rate limits: new connection rate and concurrent connections
    if (
        !checkNewConnectionRate(ip) ||
        getConnectionCount(ip) >= MAX_CONCURRENT_CONNECTIONS_PER_IP
    ) {
        // Send error and close
        const sendError = (code: string, message: string) => {
            if (socket.readyState === WebSocket.OPEN) {
                socket.send(
                    JSON.stringify({
                        type: 'error',
                        payload: { code, message },
                    })
                );
            }
        };
        sendError(
            'TOO_MANY_CONNECTIONS',
            'Too many WebSocket connections from this IP. Please try again later.'
        );
        socket.close(4000, 'Too many connections');
        return;
    }
    incrementConnectionCount(ip);

    MetricsService.incrementWsConnections();

    let clientSession: { userId: string; deviceId?: string } | null = null;
    let registeredClient: ConnectedClient | null = null;

    const deadline = setTimeout(() => {
        if (!clientSession) socket.terminate();
    }, 15000);
    const check = setInterval(async () => {
        const client = registeredClient;
        if (!client?.sessionId) return;
        try {
            const valid = gatewayStore
                ? (await gatewayStore.query("SELECT 1 FROM user_sessions WHERE id=$1 AND user_id=$2 AND is_revoked=0 AND " + pgLifetime,
                    [client.sessionId,client.userId])).rows.length === 1
                : AuthService.isSessionValid(client.sessionId, client.userId);
            if (!valid) socket.close(4001, 'Session expired');
        } catch { socket.close(1011, 'Session check unavailable'); }
    }, 30000);
    let attempts = 0;
    let authenticating = false;
    socket.on('message', async (raw: RawData) => {
        if (!clientSession && (++attempts > 6 || Buffer.byteLength(raw.toString()) > 16384 || authenticating)) {
            socket.terminate();
            return;
        }
        if (!clientSession) authenticating = true;
        try {
            const result = await handleMessage(
                socket,
                raw.toString(),
                clientSession,
                registeredClient,
                ip
            );
            if (socket.readyState !== WebSocket.OPEN) {
                if (result.registeredClient && !registeredClient) PresenceService.removeConnection(result.registeredClient);
                return;
            }
            clientSession = result.clientSession;
            registeredClient = result.registeredClient;
        } catch (err) {
            // handleMessage should not throw, but just in case
            console.error('Error in handleMessage:', err);
        } finally { authenticating = false; }
    });

    socket.on('close', (code: number, reason: Buffer) => {
        clearTimeout(deadline);
        clearInterval(check);
        console.warn(
            `[WebSocket] CLOSED user=${clientSession?.userId || 'unauthenticated'} ` +
                `code=${code} reason=${reason.toString()}`
        );

        MetricsService.decrementWsConnections();

        if (registeredClient) {
            PresenceService.removeConnection(registeredClient);
            registeredClient = null;
        }
        decrementConnectionCount(ip);
    });

    socket.on('error', (err: Error) => {
        // The close event owns cleanup, including on transport errors.
        socket.terminate();
    });
}
