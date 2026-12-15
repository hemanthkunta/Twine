import { gatewayStore } from '../db/gatewayStore.js';
import { BaseService } from './base.service.js';
import { RedisService } from './redis.service.js';
import { SignalProtocolService } from './signalProtocol.service.js';

/**
 * The analytics a channel dashboard shows.
 *
 * Every number here is computed from the data the server actually holds.
 * A value that cannot be computed is `null` — never a placeholder number.
 */
export interface ChannelAnalytics {
    /** The channel's real title. */
    channelTitle: string;
    /** The real number of members of the channel. */
    subscriberCount: number;
    /** The sum of the real view counters of every post in the channel. */
    totalViews: number;
    /**
     * The sum of the real view counters of the posts published in the last
     * 24 hours.
     *
     * The window is applied to the post, not to the view event: a view
     * counter is a plain number with no timestamp, so the server cannot say
     * *when* a post was viewed. Counting the views of the posts published in
     * the window is the closest true statement the stored data supports.
     */
    viewsLast24h: number;
    /**
     * Reactions per 100 posts — 12.5 means "the channel's posts collect
     * 12.5 reactions each, per hundred posts".
     *
     * `null` when the channel has no posts: there is no rate to speak of.
     */
    engagementRate: number | null;
    /** The real number of posts the rate is computed from. */
    messageCount: number;
    /** The real number of reactions on those posts. */
    totalReactions: number;
    /** The posts with the most views. */
    topPosts: { id: string; text: string; views: number; reactions: number }[];
    /**
     * The channel's views, bucketed by the hour the post was published.
     *
     * Six four-hour buckets in UTC, so the buckets cover a whole day.
     */
    viewsByHour: { hour: string; views: number }[];
}

/** One post of the channel, with the numbers the dashboard needs. */
interface ChannelPost {
    id: string;
    content_text: string | null;
    ciphertext_payload: string | null;
    media_url: string | null;
    /** The hour of the day (UTC) the post was published, 0–23. */
    hour_of_day: number;
    /** Whether the post was published in the last 24 hours. */
    is_recent: number;
    reactions: number;
}

/**
 * The six four-hour buckets the dashboard renders.
 *
 * The labels are the start of each bucket, so '04:00' covers 04:00–07:59.
 */
const HOUR_BUCKETS = ['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'];

/** How many view counters are read from Redis in one round trip. */
const VIEW_BATCH_SIZE = 500;

/**
 * The timestamp column is written in two shapes: SQLite's own
 * `datetime('now')` ('YYYY-MM-DD HH:MM:SS') and JavaScript's
 * `toISOString()` ('YYYY-MM-DDTHH:MM:SS.sssZ'). Both mean UTC, but SQLite
 * only parses the first one directly, so the second is normalised first.
 */
const SQL_UTC_TIMESTAMP = `replace(replace(m.created_at, 'T', ' '), 'Z', '')`;

export class ChannelAnalyticsService {
    /**
     * Compute the dashboard numbers for a channel.
     *
     * The numbers come from three stores the server already keeps:
     *
     *   - `chat_members` for the subscriber count,
     *   - `messages` and `message_reactions` for the posts and their
     *     reactions,
     *   - the Redis view counters (`views:<messageId>`) for the views.
     */
    static async getChannelAnalytics(
        chatId: string,
        channelTitle: string,
        viewerId?: string
    ): Promise<ChannelAnalytics> {
        const pg = gatewayStore;
        const subscriberCount = pg
            ? Number((await pg.query('SELECT COUNT(*) AS count FROM chat_members WHERE chat_id=$1',[chatId])).rows[0].count)
            : BaseService.queryOne<{count:number}>('SELECT COUNT(*) AS count FROM chat_members WHERE chat_id=?',[chatId])?.count ?? 0;
        const hour = pg ? 'EXTRACT(HOUR FROM m.created_at::timestamp)::int'
            : `CAST(strftime('%H', ${SQL_UTC_TIMESTAMP}) AS INTEGER)`;
        const recent = pg ? "m.created_at::timestamp >= (statement_timestamp() AT TIME ZONE 'UTC') - interval '24 hours'"
            : `${SQL_UTC_TIMESTAMP} >= datetime('now','-1 day')`;
        const live = pg ? "m.expires_at::timestamp > (statement_timestamp() AT TIME ZONE 'UTC')"
            : "datetime(m.expires_at) > datetime('now')";
        const sql = `SELECT m.id,m.content_text,m.ciphertext_payload,m.media_url,
            ${hour} AS hour_of_day, CASE WHEN ${recent} THEN 1 ELSE 0 END AS is_recent,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM message_reactions mr WHERE mr.message_id=m.id) AS reactions
            FROM messages m WHERE m.chat_id=${pg?'$1':'?'} AND m.is_deleted=0
            AND (m.expires_at IS NULL OR ${live})
            ${viewerId ? `AND EXISTS (SELECT 1 FROM chat_members cm WHERE cm.chat_id=m.chat_id
                AND cm.user_id=${pg?'$2':'?'} AND m.created_at>COALESCE(cm.cleared_at,''))` : ''}`;
        const args = viewerId ? [chatId,viewerId] : [chatId];
        const posts: ChannelPost[] = pg ? (await pg.query(sql,args)).rows : BaseService.query<ChannelPost>(sql,args);

        const views = await this.readViewCounters(posts.map((post) => post.id));

        let totalViews = 0;
        let viewsLast24h = 0;
        let totalReactions = 0;
        const bucketViews = new Array<number>(HOUR_BUCKETS.length).fill(0);

        for (const post of posts) {
            const viewCount = views.get(post.id) ?? 0;
            totalViews += viewCount;
            totalReactions += post.reactions;

            if (post.is_recent) {
                viewsLast24h += viewCount;
            }

            const bucket = this.bucketIndex(post.hour_of_day);
            if (bucket !== null) {
                bucketViews[bucket] += viewCount;
            }
        }

        // Reactions per 100 posts. Without a post there is nothing to divide
        // by, so the rate is unknown rather than zero.
        const engagementRate =
            posts.length > 0
                ? Math.round((totalReactions / posts.length) * 1000) / 10
                : null;

        const topPosts = posts
            .map((post) => ({
                id: post.id,
                text: this.previewOf(post),
                views: views.get(post.id) ?? 0,
                reactions: post.reactions,
            }))
            .sort(
                (a, b) =>
                    b.views - a.views ||
                    b.reactions - a.reactions ||
                    a.id.localeCompare(b.id)
            )
            .slice(0, 5);

        return {
            channelTitle,
            subscriberCount,
            totalViews,
            viewsLast24h,
            engagementRate,
            messageCount: posts.length,
            totalReactions,
            topPosts,
            viewsByHour: HOUR_BUCKETS.map((hour, index) => ({
                hour,
                views: bucketViews[index],
            })),
        };
    }

    /**
     * Read the view counter of every post.
     *
     * The counters are read in batches so that a channel with thousands of
     * posts does not turn into one enormous Redis request.
     */
    private static async readViewCounters(
        messageIds: string[]
    ): Promise<Map<string, number>> {
        const views = new Map<string, number>();
        if (messageIds.length === 0) return views;

        const redis = RedisService.getInstance();
        for (let i = 0; i < messageIds.length; i += VIEW_BATCH_SIZE) {
            const batch = messageIds.slice(i, i + VIEW_BATCH_SIZE);
            const batchViews = await redis.getViewsBatch(batch);
            for (const [id, count] of batchViews) {
                views.set(id, count);
            }
        }
        return views;
    }

    /**
     * The four-hour bucket an hour of the day falls into.
     *
     * `null` when the stored timestamp cannot be read — the post is then
     * left out of the histogram instead of being counted in a wrong bucket.
     */
    private static bucketIndex(hourOfDay: number): number | null {
        if (!Number.isFinite(hourOfDay) || hourOfDay < 0 || hourOfDay > 23) {
            return null;
        }
        return Math.floor(hourOfDay / 4);
    }

    /** The one-line preview the dashboard shows for a post. */
    private static previewOf(post: ChannelPost): string {
        const text = post.content_text ?? '';
        if (text) {
            // A group or channel's creation greeting is stored as the
            // server's legacy `[ENCRYPTED:base64]` placeholder: there is no
            // peer session to seal a system notice with, so the server falls
            // back to a placeholder that carries the text under a base64
            // wrapper. The server can read it — but it must never be shown
            // raw, because a base64 blob in a dashboard is not a preview of
            // the post. The chat itself renders the greeting as text, and so
            // does the dashboard.
            const decoded = SignalProtocolService.decodeLegacyPlaceholder(text);
            if (decoded !== null) return decoded.slice(0, 60);
            // `isLegacyPlaceholder` is a type predicate. Handing it a `string`
            // would narrow the *false* branch to `never` (a `string` that is
            // not a `string`), so the check is made on an `unknown` alias and
            // the original text is left untouched.
            const raw: unknown = text;
            if (SignalProtocolService.isLegacyPlaceholder(raw)) return '[Encrypted message]';
            return text.slice(0, 60);
        }
        if (post.ciphertext_payload) return '[Encrypted message]';
        if (post.media_url) return '[Media Attachment]';
        return '[No text]';
    }
}
