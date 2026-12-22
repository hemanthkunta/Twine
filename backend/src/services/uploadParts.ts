import { MediaInputError } from './media.service.js';
import { createHash } from 'node:crypto';
import { db, postgresConfigured } from '../db/index.js';
import { gatewayStore } from '../db/gatewayStore.js';

const partSize = 2 * 1024 * 1024; // Base64 characters, aligned to a quartet.
const maxLength = Math.ceil(50 * 1024 * 1024 / 3) * 4;

type Part = { digest: string; length: number; offset?: number; data?: string };
type Result = { offset: number; body?: string };
type Query = [string, string[]];

// The same transaction runs synchronously on SQLite and asynchronously on PG.
// Never await with an open transaction on a pooled synchronous SQLite handle.
function* append(user: string, part: Part): Generator<Query, Result, any[]> {
    const { digest, length, offset, data } = part;
    const expires = new Date(Date.now() + 30 * 60_000).toISOString();
    yield ['DELETE FROM upload_parts WHERE expires <= ?', [new Date().toISOString()]];
    const [row] = yield [
        'SELECT digest,total,position_bytes FROM upload_parts WHERE user_id=? ORDER BY position_bytes DESC LIMIT 1',
        [user],
    ];
    let next = row ? Number(row.position_bytes) + partSize : 0;
    if (row && (row.digest !== digest || Number(row.total) !== length)) {
        if (offset !== undefined) throw new MediaInputError('Restart this upload');
        yield ['DELETE FROM upload_parts WHERE user_id=?', [user]];
        next = 0;
    }
    if (offset === undefined) return { offset: next };
    if (offset !== next || !data) throw new MediaInputError('Invalid upload part');
    if (offset + data.length === length) {
        const previous = yield ['SELECT payload FROM upload_parts WHERE user_id=? ORDER BY position_bytes', [user]];
        const body = previous.map(r => r.payload).join('') + data;
        yield ['DELETE FROM upload_parts WHERE user_id=?', [user]];
        return { offset: length, body };
    }
    if (offset === 0) {
        const [count] = yield ['SELECT COUNT(*) AS n FROM upload_parts WHERE position_bytes=0', []];
        if (Number(count.n) >= 32) throw new MediaInputError('Upload capacity reached', 503);
    } else {
        yield ['UPDATE upload_parts SET expires=? WHERE user_id=?', [expires, user]];
    }
    yield [`INSERT INTO upload_parts (user_id,digest,total,position_bytes,expires,payload)
            VALUES (?,?,?,?,?,?)`, [user, digest, String(length), String(offset), expires, data]];
    return { offset: offset + data.length };
}

async function commitPart(user: string, part: Part): Promise<Result> {
    const steps = append(user, part);
    if (gatewayStore) return gatewayStore.adminTransaction(async query => {
        // Serialize the short admission check as well as duplicate part writes.
        await query('LOCK TABLE upload_parts IN SHARE ROW EXCLUSIVE MODE', []);
        let step = steps.next();
        while (!step.done) {
            const [sql, params] = step.value;
            let index = 0;
            step = steps.next(await query(sql.replaceAll('?', () => '$' + (++index)), params));
        }
        return step.value;
    });
    return db.transaction(conn => {
        let step = steps.next();
        while (!step.done) {
            const [sql, params] = step.value;
            step = steps.next(conn.prepare(sql).all(...params));
        }
        return step.value;
    }, true);
}

setInterval(() => {
    const now = new Date().toISOString();
    if (gatewayStore) {
        void gatewayStore.query('DELETE FROM upload_parts WHERE expires <= $1', [now])
            .catch(() => console.warn('Upload cleanup deferred'));
    } else if (!postgresConfigured) {
        try { db.prepare('DELETE FROM upload_parts WHERE expires <= ?').run(now); }
        catch { console.warn('Upload cleanup deferred'); }
    }
}, 60_000).unref();

// One bounded partial upload per account. A retry asks for its committed
// offset, so a disconnected response never causes the same bytes to append twice.
export async function acceptPart(user: string, input: any) {
    const { digest, length, offset, data } = input ?? {};
    if (length > maxLength) throw new MediaInputError('File too large', 413);
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
        !Number.isSafeInteger(length) || length < 4 || length > maxLength || length % 4 !== 0) {
        throw new MediaInputError('Invalid upload size or digest');
    }
    if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || offset >= length ||
        offset % partSize !== 0 || typeof data !== 'string' ||
        data.length !== Math.min(partSize, length - offset) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))) {
        throw new MediaInputError('Invalid upload part');
    }
    const result = await commitPart(user, {digest, length, offset, data});
    // Discard corrupt partials on checksum failure, allowing a clean restart.
    if (result.body && createHash('sha256').update(result.body).digest('hex') !== digest) {
        throw new MediaInputError('Upload checksum mismatch');
    }
    return result;
}
