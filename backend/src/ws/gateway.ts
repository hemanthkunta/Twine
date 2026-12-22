import { WebSocketServer, WebSocket } from 'ws';
import { Server } from 'node:http';
import { handleConnection } from './connectionHandler.js';
import { handleDashboardConnect, handleDashboardDisconnect, handleDashboardPing } from './handlers/dashboardHandler.js';
import { ConnectedClient } from '../services/presence.service.js';

/** How often the server checks that a socket is still alive. */
export const HEARTBEAT_INTERVAL_MS = 30_000;

export interface WebSocketGatewayOptions {
    /**
     * How often the heartbeat runs. The default is 30 seconds; the option
     * exists so the regression suite can drive the heartbeat in milliseconds
     * instead of waiting half a minute for it.
     */
    heartbeatIntervalMs?: number;
}

export function setupWebSocketGateway(server: Server, options: WebSocketGatewayOptions = {}) {
    const heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
    const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2 * 1024 * 1024 });

    wss.on('connection', (socket: WebSocket) => {
        /**
         * The heartbeat.
         *
         * Without one a half-open connection — a phone that went into a lift,
         * a network that dropped the packets without closing the TCP stream —
         * stays "open" on both sides for ever. The client believes it is
         * connected, a send is handed to a socket that goes nowhere, and the
         * message is lost without a word: the server never sees the frame and
         * the client never gets an answer.
         *
         * Every WebSocket client answers a ping at the protocol level (the
         * browsers and React Native both do), so a ping that is not answered
         * proves that the connection is dead. The socket is then terminated,
         * which the client sees as a close and answers with its own reconnect
         * — the phone's backoff, the browser's backoff.
         */
        let alive = true;
        socket.on('pong', () => {
            alive = true;
        });

        const heartbeat = setInterval(() => {
            if (!alive) {
                // The last ping was never answered: the connection is dead
                // even though nobody closed it.
                socket.terminate();
                return;
            }
            alive = false;
            if (socket.readyState === WebSocket.OPEN) socket.ping();
        }, heartbeatIntervalMs);
        // The heartbeat must not hold the process open on its own.
        const maybeUnref = heartbeat as unknown as { unref?: () => void };
        if (typeof maybeUnref?.unref === 'function') maybeUnref.unref();

        socket.on('close', () => clearInterval(heartbeat));

        handleConnection(socket);
    });

    console.log('⚡ Complete WebSocket Gateway initialized at /ws');
    console.log('📊 Dashboard WebSocket connections supported via message types');
    return wss;
}
