import { getLogger } from './logger.service.js';
const logger = getLogger();

export interface MatrixEvent {
  roomId: string;
  sender: string;
  content: { body: string; msgtype: string };
  originServerTs: number;
}

/**
 * The Matrix/XMPP bridge.
 *
 * There is no bridge. No homeserver is configured, no XMPP gateway is
 * reachable and no event has ever been relayed — the previous version of
 * this service answered "enabled: true" with a fixed event count, which made
 * a missing feature look like a working one.
 *
 * The status route reports what is actually there, so a client can say what
 * it means. `relayToMatrix` stays as the seam a real bridge would implement,
 * but it reports the refusal instead of a fake success.
 */
export class FederationBridgeService {
    /** A homeserver would be configured here; there is none. */
    private static matrixServer: string | null = null;
    private static roomAlias: string | null = null;
    private static xmppBridge: string | null = null;
    private static syncedEvents = 0;

    static getBridgeStatus() {
        return {
            enabled: false,
            homeserver: this.matrixServer,
            roomAlias: this.roomAlias,
            xmppBridge: this.xmppBridge,
            federationConnected: false,
            syncedEventsCount: this.syncedEvents,
            lastSyncTime: null,
            supportedProtocols: ['Matrix (Matrix 1.8)', 'XMPP (XEP-0045 MUC)', 'ActivityPub (W3C)'],
            note: 'No Matrix homeserver or XMPP gateway is configured, so nothing is bridged. The protocols above are the ones the bridge is planned for.',
        };
    }

    static relayToMatrix(channelName: string, senderName: string, text: string) {
        logger.warn(
            `[Matrix Bridge] Dropped a message for #${channelName} from ${senderName}: no Matrix homeserver is configured.`
        );
        return {
            success: false as const,
            reason: 'No Matrix homeserver is configured, so the message was not relayed.',
        };
    }
}
