/**
 * Channel analytics must describe the channel that is really there.
 *
 * The dashboard used to show made-up numbers: 2,450 subscribers, 1,840
 * views in the last day, an 8.4% engagement rate and a sine wave standing in
 * for the hourly traffic. This suite pins the numbers to the data the server
 * holds — the members, the posts, the reactions and the view counters.
 *
 * Run: npm run test:analytics
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'twine-analytics-'));
process.env.DB_PATH = path.join(directory, 'test.db');
process.env.UPLOADS_DIR = path.join(directory, 'uploads');
process.env.NODE_ENV = 'test';
// The view counters are read from Redis. Pointing the client at a port
// nothing listens on keeps the suite on the in-memory store, so the seeded
// counters cannot end up in one store while the dashboard reads the other.
process.env.REDIS_PORT = '6390';

const { db, initDatabase } = await import('../db/index.js');
const { ChannelAnalyticsService } = await import('../services/analytics.service.js');
const { RedisService } = await import('../services/redis.service.js');
const { router } = await import('../http/routes.js');

initDatabase();

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail?: string): void {
    if (ok) {
        console.log(`PASS ${name}`);
        passed++;
    } else {
        console.log(`FAIL ${name}`);
        if (detail) console.log(`     ${detail}`);
        failed++;
    }
}

/** The SQLite timestamp format ('YYYY-MM-DD HH:MM:SS', UTC). */
function sqliteTimestamp(date: Date): string {
    return date.toISOString().slice(0, 19).replace('T', ' ');
}

/** The four-hour bucket an hour of the day falls into. */
function bucketOf(date: Date): number {
    return Math.floor(date.getUTCHours() / 4);
}

/**
 * Write a view counter and make sure it can be read back.
 *
 * The Redis client starts on its in-memory store and connects a moment
 * later; a counter written before the connection and read after it would
 * land in two different stores. Writing and reading back until both agree
 * makes the seed independent of when the connection happens.
 */
async function seedViews(messageId: string, views: number): Promise<void> {
    const redis = RedisService.getInstance();
    for (let attempt = 0; attempt < 40; attempt++) {
        await redis.setViews(messageId, views);
        if ((await redis.getViews(messageId)) === views) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`the view counter of ${messageId} could not be seeded`);
}

const alice = 'usr_alice_001';
const bob = 'usr_bob_002';
const charlie = 'truth_charlie';

db.prepare(
    'INSERT INTO users(id,phone_number,username,display_name) VALUES(?,?,?,?)'
).run(charlie, 'truth_charlie', 'truth_charlie', 'Truth Charlie');

// A channel with three members and a title of its own.
db.prepare(
    "INSERT INTO chats(id,type,title,description,creator_id,is_e2ee) VALUES(?,?,?,?,?,0)"
).run('truth_channel', 'CHANNEL', 'Truth Channel', 'The real numbers', alice);
for (const [index, userId] of [alice, bob, charlie].entries()) {
    db.prepare(
        'INSERT INTO chat_members(id,chat_id,user_id,role) VALUES(?,?,?,?)'
    ).run(`truth_cm_${index}`, 'truth_channel', userId, index === 0 ? 'OWNER' : 'MEMBER');
}

// A channel without a single post, for the "there is nothing to report" case.
db.prepare(
    "INSERT INTO chats(id,type,title,creator_id,is_e2ee) VALUES(?,?,?,?,0)"
).run('truth_empty', 'CHANNEL', 'Empty Channel', alice);
db.prepare('INSERT INTO chat_members(id,chat_id,user_id,role) VALUES(?,?,?,?)').run(
    'truth_cm_empty',
    'truth_empty',
    alice,
    'OWNER'
);

// Four posts with known ages, views and reactions.
const posts = [
    { id: 'truth_msg_1', ageHours: 2, views: 10, reactions: 2 },
    { id: 'truth_msg_2', ageHours: 5, views: 5, reactions: 1 },
    { id: 'truth_msg_3', ageHours: 8, views: 0, reactions: 0 },
    { id: 'truth_msg_4', ageHours: 72, views: 7, reactions: 0 },
];

for (const post of posts) {
    const createdAt = new Date(Date.now() - post.ageHours * 60 * 60 * 1000);
    db.prepare(
        "INSERT INTO messages(id,chat_id,sender_id,type,content_text,created_at) VALUES(?,?,?,?,?,?)"
    ).run(post.id, 'truth_channel', alice, 'TEXT', `post ${post.id}`, sqliteTimestamp(createdAt));
    await seedViews(post.id, post.views);
}

// Two reactions on the first post and one on the second.
const reactionRows = [
    ['truth_r_1', 'truth_msg_1', alice, '👍'],
    ['truth_r_2', 'truth_msg_1', bob, '🔥'],
    ['truth_r_3', 'truth_msg_2', charlie, '👍'],
];
for (const row of reactionRows) {
    db.prepare(
        'INSERT INTO message_reactions(id,message_id,user_id,emoji) VALUES(?,?,?,?)'
    ).run(...row);
}

const analytics = await ChannelAnalyticsService.getChannelAnalytics(
    'truth_channel',
    'Truth Channel'
);

// --- the members ---------------------------------------------------------
check(
    'the subscriber count is the real member count',
    analytics.subscriberCount === 3,
    `expected 3, got ${analytics.subscriberCount}`
);
check(
    'the subscriber count is not the old hardcoded 2450',
    analytics.subscriberCount !== 2450,
    `got ${analytics.subscriberCount}`
);

// --- the views -----------------------------------------------------------
const expectedTotalViews = posts.reduce((sum, post) => sum + post.views, 0);
check(
    'the total views are the sum of the real view counters',
    analytics.totalViews === expectedTotalViews,
    `expected ${expectedTotalViews}, got ${analytics.totalViews}`
);
const expectedRecentViews = posts
    .filter((post) => post.ageHours <= 24)
    .reduce((sum, post) => sum + post.views, 0);
check(
    'the last-24h views are the views of the posts published in that window',
    analytics.viewsLast24h === expectedRecentViews,
    `expected ${expectedRecentViews}, got ${analytics.viewsLast24h}`
);
check(
    'the last-24h views are not the old hardcoded 1840',
    analytics.viewsLast24h !== 1840,
    `got ${analytics.viewsLast24h}`
);

// --- the histogram -------------------------------------------------------
const expectedBuckets = new Array(6).fill(0);
for (const post of posts) {
    const createdAt = new Date(Date.now() - post.ageHours * 60 * 60 * 1000);
    expectedBuckets[bucketOf(createdAt)] += post.views;
}
const bucketed = analytics.viewsByHour.map((bucket) => bucket.views);
check(
    'the hourly buckets hold the real views of the posts published in them',
    JSON.stringify(bucketed) === JSON.stringify(expectedBuckets),
    `expected ${JSON.stringify(expectedBuckets)}, got ${JSON.stringify(bucketed)}`
);
check(
    'the hourly buckets carry the labels the dashboard renders',
    analytics.viewsByHour.map((bucket) => bucket.hour).join(',') ===
        '00:00,04:00,08:00,12:00,16:00,20:00',
    `got ${analytics.viewsByHour.map((bucket) => bucket.hour).join(',')}`
);

// --- the engagement ------------------------------------------------------
const expectedRate = Math.round(((3 / posts.length) * 1000) / 10);
check(
    'the engagement rate is reactions per 100 posts',
    analytics.engagementRate === expectedRate,
    `expected ${expectedRate}, got ${analytics.engagementRate}`
);
check(
    'the engagement rate is not the old hardcoded 8.4%',
    analytics.engagementRate !== 8.4,
    `got ${analytics.engagementRate}`
);

const empty = await ChannelAnalyticsService.getChannelAnalytics('truth_empty', 'Empty Channel');
check(
    'a channel without posts has no engagement rate at all',
    empty.engagementRate === null,
    `expected null, got ${empty.engagementRate}`
);
check(
    'a channel without posts has no views',
    empty.totalViews === 0 && empty.viewsLast24h === 0,
    `expected 0/0, got ${empty.totalViews}/${empty.viewsLast24h}`
);
check(
    'a channel without posts still reports its real subscriber count',
    empty.subscriberCount === 1,
    `expected 1, got ${empty.subscriberCount}`
);

// --- the top posts -------------------------------------------------------
check(
    'the top posts are ordered by their real views',
    analytics.topPosts.length === 4 &&
        analytics.topPosts[0].id === 'truth_msg_1' &&
        analytics.topPosts[0].views === 10,
    `got ${JSON.stringify(analytics.topPosts.map((post) => [post.id, post.views]))}`
);
check(
    'a post nobody read shows zero views, not the old fallback of 120',
    analytics.topPosts.some((post) => post.id === 'truth_msg_3' && post.views === 0),
    `got ${JSON.stringify(analytics.topPosts.map((post) => [post.id, post.views]))}`
);
check(
    'the reactions of the posts are the real ones',
    analytics.totalReactions === 3 && analytics.messageCount === posts.length,
    `got ${analytics.totalReactions} reactions on ${analytics.messageCount} posts`
);

// --- a greeting the server stored as a legacy placeholder ------------------
// A group or channel's creation greeting has no peer session to seal it
// with, so the server stores its own legacy `[ENCRYPTED:base64]` placeholder
// in the plaintext column. The dashboard used to render that blob raw — a
// base64 string where a preview of the post belongs.
db.prepare(
    "INSERT INTO chats(id,type,title,creator_id,is_e2ee) VALUES(?,?,?,?,0)"
).run('truth_greeting', 'CHANNEL', 'Greeting Channel', alice);
db.prepare('INSERT INTO chat_members(id,chat_id,user_id,role) VALUES(?,?,?,?)').run(
    'truth_cm_greeting',
    'truth_greeting',
    alice,
    'OWNER'
);
const greeting = 'Channel "Greeting Channel" created.';
db.prepare(
    "INSERT INTO messages(id,chat_id,sender_id,type,content_text,created_at) VALUES(?,?,?,?,?,?)"
).run(
    'truth_msg_greeting',
    'truth_greeting',
    alice,
    'SYSTEM',
    `[ENCRYPTED:${Buffer.from(greeting, 'utf8').toString('base64')}]`,
    sqliteTimestamp(new Date())
);

const greetingAnalytics = await ChannelAnalyticsService.getChannelAnalytics(
    'truth_greeting',
    'Greeting Channel'
);
const greetingPreview = greetingAnalytics.topPosts[0]?.text ?? '';
check(
    'a greeting stored as the legacy placeholder is previewed as its text',
    greetingPreview === greeting,
    `expected ${JSON.stringify(greeting)}, got ${JSON.stringify(greetingPreview)}`
);
check(
    'the dashboard never renders a raw [ENCRYPTED:...] placeholder',
    !JSON.stringify(greetingAnalytics).includes('[ENCRYPTED:'),
    JSON.stringify(greetingAnalytics)
);

// --- the shape of the answer ---------------------------------------------
const serialised = JSON.stringify(analytics);
check(
    'the answer contains none of the old invented figures',
    !serialised.includes('8.4%') &&
        !serialised.includes('2450') &&
        !serialised.includes('1840'),
    serialised
);

// --- the route -----------------------------------------------------------
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', router);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

const login = await fetch(`${base}/auth/demo-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: alice }),
});
const loginBody = (await login.json()) as { accessToken?: string; token?: string };
const token = loginBody.accessToken ?? loginBody.token ?? '';

let routeAnswered = false;
let routeDetail = 'the route did not answer with the real numbers';
if (token) {
    const response = await fetch(`${base}/channels/truth_channel/analytics`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    const raw = await response.text();
    if (response.status === 200) {
        const body = JSON.parse(raw) as {
            subscriberCount: number;
            totalViews: number;
            channelTitle: string;
        };
        routeAnswered =
            body.subscriberCount === 3 &&
            body.totalViews === expectedTotalViews &&
            body.channelTitle === 'Truth Channel';
        if (!routeAnswered) routeDetail = `the route answered ${raw}`;
    } else {
        routeDetail = `the route answered ${response.status}: ${raw}`;
    }
} else {
    routeDetail = 'the demo login did not return a token';
}

check('the route answers with the real analytics', routeAnswered, routeDetail);

console.log('===============================================================');
console.log(`Total checks: ${passed + failed} | Passed: ${passed} | Failed: ${failed}`);
console.log('===============================================================');

server.close();
process.exit(failed === 0 ? 0 : 1);
