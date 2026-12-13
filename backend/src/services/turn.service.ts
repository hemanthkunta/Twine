import crypto from 'node:crypto';
import { config } from '../config/index.js';

export interface TurnCredentialResponse {
    urls: string[];
    username: string;
    credential: string;
    ttl: number;
    /**
     * True when at least one of the URLs is a RELAY (`turn:` / `turns:`).
     *
     * A STUN-only answer is not broken — it works on a home network — but it
     * cannot carry a call through a symmetric NAT or a firewall that blocks
     * the direct path. The client shows this to the user instead of letting
     * the call die without an explanation.
     */
    relay_available: boolean;
}

/** True for a URL that relays media (`turn:` / `turns:`). */
export const isRelayUrl = (url: string): boolean => /^turns?:/i.test(url.trim());

/** One ICE server entry as a provider may describe it. */
interface ProviderIceServer {
    urls?: string | string[];
    username?: string;
    credential?: string;
    /** Some providers spell the password "password". */
    password?: string;
}

/**
 * Flatten a provider answer into the URLs and the credentials it carries.
 *
 * A managed provider answers with an ARRAY of ICE servers: the STUN entry
 * comes first and carries NO credentials, the TURN entries follow and carry
 * the username/credential pair. The old code read `data[0]` — the STUN
 * entry — so the managed path handed out a relay configuration with no
 * username and no credential at all, and the client (which requires both
 * before it adds the entry) silently fell back to STUN only.
 */
export const parseProviderIceServers = (
    payload: unknown
): { urls: string[]; username: string; credential: string } => {
    const entries: ProviderIceServer[] = [];
    if (Array.isArray(payload)) {
        entries.push(...(payload as ProviderIceServer[]));
    } else if (payload && typeof payload === 'object') {
        const obj = payload as ProviderIceServer & { iceServers?: ProviderIceServer[] };
        if (Array.isArray(obj.iceServers)) {
            entries.push(...obj.iceServers);
        } else {
            entries.push(obj);
        }
    }

    const urls: string[] = [];
    let username = '';
    let credential = '';

    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const raw = entry.urls;
        const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : [];
        for (const url of list) {
            if (typeof url === 'string' && url.trim()) {
                urls.push(url.trim());
            }
        }
        if (!username && typeof entry.username === 'string' && entry.username.trim()) {
            username = entry.username.trim();
        }
        const secret = entry.credential ?? entry.password;
        if (!credential && typeof secret === 'string' && secret.trim()) {
            credential = secret.trim();
        }
    }

    return { urls, username, credential };
};

/**
 * TURN Time-Limited Ephemeral Credential Service
 *
 * Mode A: Self-Hosted Coturn (HMAC-SHA1 Shared Secret Scheme)
 * -------------------------------------------------------------
 * Coturn turnserver.conf must have:
 *   use-auth-secret
 *   static-auth-secret=<exact same string as process.env.TURN_SHARED_SECRET>
 *   lt-cred-mech
 *   realm=turn.yourdomain.com
 *
 * Mode B: Managed Provider API (e.g. Metered.ca / Twilio)
 * -------------------------------------------------------------
 * When METERED_API_KEY and METERED_APP_NAME are configured,
 * queries provider REST endpoint for provider-issued time-limited credentials.
 */
export class TurnService {
    public static async generateCredentials(userId: string): Promise<TurnCredentialResponse> {
        // Mode B: Managed Metered Provider API if configured
        if (config.meteredApiKey && config.meteredAppName) {
            try {
                const url = `https://${config.meteredAppName}.metered.live/api/v1/turn/credentials?apiKey=${config.meteredApiKey}`;
                const res = await fetch(url);
                if (!res.ok) {
                    throw new Error(`Metered API returned status ${res.status}`);
                }
                const data = await res.json();
                const { urls, username, credential } = parseProviderIceServers(data);

                // A provider answer without a credentialed relay is useless:
                // the client needs the username and the credential to use it.
                if (urls.length > 0 && username && credential) {
                    return {
                        urls,
                        username,
                        credential,
                        ttl: config.turnTtl,
                        relay_available: urls.some(isRelayUrl),
                    };
                }
                console.warn(
                    '[TurnService] Managed provider answered without a credentialed relay — falling back to coturn HMAC scheme.'
                );
            } catch (err) {
                console.error('[TurnService] Managed provider API fetch failed, falling back to coturn HMAC scheme:', err);
            }
        }

        // Mode A: Standard RFC 5766 / Coturn REST API (HMAC-SHA1 shared secret)
        const ttl = config.turnTtl || 3600; // 1 hour TTL
        const expiry = Math.floor(Date.now() / 1000) + ttl;
        const username = `${expiry}:${userId}`;

        const hmac = crypto.createHmac('sha1', config.turnSharedSecret);
        hmac.update(username);
        const credential = hmac.digest('base64');

        return {
            urls: config.turnUrls,
            username,
            credential,
            ttl,
            relay_available: config.turnUrls.some(isRelayUrl),
        };
    }
}
