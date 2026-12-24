import crypto from 'node:crypto';
import { db } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';
import { getLogger } from './logger.service.js';
import webPush from 'web-push';
import { PresenceService } from './presence.service.js';
import { clusterBroker } from './cluster.service.js';

const logger = getLogger();

export interface PushSubscriptionPayload {
    endpoint: string;
    keys: {
        p256dh: string;
        auth: string;
    };
    userId: string;
}

export class PushNotificationService {
    static getPublicKey(): string | null {
        return process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT
            ? process.env.VAPID_PUBLIC_KEY : null;
    }

    static async removeSubscription(userId: string, endpoint: string) {
        if (gatewayStore) {
            await gatewayStore.query('DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2',[userId,endpoint]);
            return;
        }
        db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
    }

    static async notifyOfflineMessage(chatId: string, senderId: string, messageId: string) {
        try {
            const members = gatewayStore ? (await gatewayStore.query(
                'SELECT user_id FROM chat_members WHERE chat_id=$1 AND user_id<>$2 AND is_muted=0',[chatId,senderId])).rows
                : db.prepare('SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id != ? AND is_muted = 0')
                .all(chatId, senderId) as { user_id: string }[];
            for (let i=0;i<members.length;i+=100) {
                const ids = members.slice(i,i+100).map(m=>String(m.user_id));
                const online = await clusterBroker.onlineAmong(ids).catch(()=>new Set<string>());
                await Promise.all(ids.filter(id=>!online.has(id) && !PresenceService.isUserOnline(id)).map(id =>
                    Promise.allSettled([
                        this.sendPush(id, 'Twine', 'You have a new message', { chatId, messageId }),
                        this.notifyMobile(id),
                    ]).then(results=>{
                        if (results.some(r=>r.status==='rejected')) logger.warn('Offline notification provider failed');
                    })
                ));
            }
        } catch (error) {
            logger.error({ error }, 'Offline push dispatch failed');
        }
    }

    static async notifyMobile(userId: string) {
        const rows = gatewayStore ? (await gatewayStore.query(
            'SELECT DISTINCT push_token FROM user_sessions WHERE user_id=$1 AND is_revoked=0 AND push_token IS NOT NULL',[userId])).rows
            : db.prepare(`SELECT DISTINCT push_token FROM user_sessions
            WHERE user_id=? AND is_revoked=0 AND push_token IS NOT NULL`).all(userId) as { push_token: string }[];
        const tokens = rows.map(row => row.push_token).filter(t => /^(Expo|Exponent)PushToken\[[\w-]{8,200}\]$/.test(t));
        for (let i = 0; i < tokens.length; i += 100) {
            const batch = tokens.slice(i, i + 100);
            // Never include message text, account names or conversation IDs.
            const result = await fetch('https://exp.host/--/api/v2/push/send', {
                method: 'POST', signal: AbortSignal.timeout(10000),
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(batch.map(to => ({ to, title: 'Twine', body: 'You have a new message', sound: 'default' }))),
            });
            if (!result.ok) throw Error('Mobile notification provider returned ' + result.status);
            const tickets = await result.json() as { data?: { status?: string; details?: { error?: string } }[] };
            if (!Array.isArray(tickets.data) || tickets.data.length !== batch.length)
                throw Error('Incomplete mobile notification acknowledgement');
            let retry = false;
            for (const [index,ticket] of (tickets.data ?? []).entries()) {
                if (ticket.details?.error === 'DeviceNotRegistered' && batch[index]) {
                    if (gatewayStore) await gatewayStore.query(
                        'UPDATE user_sessions SET push_token=NULL WHERE user_id=$1 AND push_token=$2',[userId,batch[index]]);
                    else db.prepare('UPDATE user_sessions SET push_token=NULL WHERE user_id=? AND push_token=?')
                        .run(userId, batch[index]);
                } else if (ticket.status !== 'ok') retry = true;
            }
            if (retry) throw Error('Mobile notification was not accepted');
        }
    }

    static async saveSubscription(sub: PushSubscriptionPayload) {
        if (
            !sub ||
            typeof sub.userId !== 'string' ||
            !sub.userId ||
            typeof sub.endpoint !== 'string' ||
            !sub.endpoint ||
            !sub.keys ||
            typeof sub.keys.p256dh !== 'string' ||
            !sub.keys.p256dh ||
            typeof sub.keys.auth !== 'string' ||
            !sub.keys.auth
        ) {
            throw new Error('Invalid push subscription');
        }
        const endpoint = new URL(sub.endpoint);
        const trustedHost = endpoint.hostname === 'fcm.googleapis.com' ||
            endpoint.hostname === 'updates.push.services.mozilla.com' ||
            endpoint.hostname.endsWith('.push.apple.com') ||
            endpoint.hostname.endsWith('.notify.windows.com');
        if (endpoint.protocol !== 'https:' || endpoint.port || endpoint.username || endpoint.password || !trustedHost ||
            Buffer.from(sub.keys.p256dh, 'base64url').length !== 65 ||
            Buffer.from(sub.keys.auth, 'base64url').length !== 16) {
            throw new Error('Invalid push subscription endpoint or keys');
        }

        if (gatewayStore) {
            const result = await gatewayStore.query(`INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth)
                SELECT $1,id,$3,$4,$5 FROM users WHERE id=$2
                ON CONFLICT(endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh=EXCLUDED.p256dh,
                    auth=EXCLUDED.auth,updated_at=to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')`,
                ['push_'+crypto.randomUUID(),sub.userId,sub.endpoint,sub.keys.p256dh,sub.keys.auth]);
            if (!result.rowCount) throw Error('User not found');
            return {success:true};
        }
        // Make sure the authenticated user actually exists.
        const user = db.prepare('SELECT id FROM users WHERE id = ?').get(sub.userId) as
            | { id: string }
            | undefined;

        if (!user) {
            throw new Error('User not found');
        }

        const existing = db
            .prepare(
                `
                SELECT id
                FROM push_subscriptions
                WHERE endpoint = ?
                LIMIT 1
                `
            )
            .get(sub.endpoint) as { id: string } | undefined;

        if (existing) {
            db.prepare(
                `
                UPDATE push_subscriptions
                SET
                    user_id = ?,
                    p256dh = ?,
                    auth = ?,
                    updated_at = datetime('now')
                WHERE id = ?
                `
            ).run(sub.userId, sub.keys.p256dh, sub.keys.auth, existing.id);
        } else {
            const id = `push_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

            db.prepare(
                `
                INSERT INTO push_subscriptions
                    (id, user_id, endpoint, p256dh, auth)
                VALUES (?, ?, ?, ?, ?)
                `
            ).run(id, sub.userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth);
        }

        logger.debug('Push subscription saved');

        return { success: true };
    }

    static async getSubscriptions(userId: string): Promise<PushSubscriptionPayload[]> {
        const rows = gatewayStore ? (await gatewayStore.query(
            'SELECT user_id,endpoint,p256dh,auth FROM push_subscriptions WHERE user_id=$1 ORDER BY updated_at DESC',[userId])).rows : db
            .prepare(
                `
                SELECT user_id, endpoint, p256dh, auth
                FROM push_subscriptions
                WHERE user_id = ?
                ORDER BY updated_at DESC
                `
            )
            .all(userId) as Array<{
            user_id: string;
            endpoint: string;
            p256dh: string;
            auth: string;
        }>;

        return rows.map((row) => ({
            userId: row.user_id,
            endpoint: row.endpoint,
            keys: {
                p256dh: row.p256dh,
                auth: row.auth,
            },
        }));
    }

    static async sendPush(userId: string, title: string, body: string, data?: unknown) {
        const subscriptions = await this.getSubscriptions(userId);

        if (subscriptions.length === 0) {
            logger.debug('No push subscription');

            return {
                sent: false,
                reason: 'no_subscription',
            };
        }

        const publicKey = this.getPublicKey();
        if (!publicKey) return { sent: false, reason: 'provider_not_configured' };
        const results = await Promise.all(subscriptions.map(async (sub) => {
            try {
                await webPush.sendNotification(sub, JSON.stringify({ title, body, data }), {
                    vapidDetails: { subject: process.env.VAPID_SUBJECT!, publicKey, privateKey: process.env.VAPID_PRIVATE_KEY! },
                    TTL: 3600, timeout: 10000,
                });
                return true;
            } catch (error: any) {
                if (error.statusCode === 404 || error.statusCode === 410) await this.removeSubscription(userId, sub.endpoint);
                logger.warn({ statusCode: error.statusCode }, 'Push provider rejected delivery');
                return false;
            }
        }));
        const delivered = results.filter(Boolean).length;
        return { sent: delivered > 0, subscriptionCount: subscriptions.length, delivered, failed: results.length - delivered };
    }
}
