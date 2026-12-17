import { MediaInputError } from './media.service.js';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const partSize = 2 * 1024 * 1024; // Base64 characters, aligned to a quartet.
const maxLength = Math.ceil(50 * 1024 * 1024 / 3) * 4;
type Pending = { dir: string; digest: string; length: number; offset: number; expires: number };
const pending = new Map<string, Pending>();
const busy = new Set<string>();

async function discard(user: string, entry: Pending) {
    await rm(entry.dir, { recursive: true, force: true });
    pending.delete(user);
}

setInterval(() => {
    for (const [user, entry] of pending) {
        if (busy.has(user) || entry.expires > Date.now()) continue;
        busy.add(user);
        void discard(user, entry).catch(() => console.warn('Upload cleanup deferred')).finally(() => busy.delete(user));
    }
}, 60000).unref();

// One bounded partial upload per account. A retry asks for its committed
// offset, so a disconnected response never causes the same bytes to append twice.
export async function acceptPart(user: string, input: any) {
    const { digest, length, offset, data } = input ?? {};
    if (length > maxLength) throw new MediaInputError('File too large', 413);
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
        !Number.isSafeInteger(length) || length < 4 || length > maxLength || length % 4 !== 0) {
        throw new MediaInputError('Invalid upload size or digest');
    }
    if (busy.has(user)) throw new MediaInputError('Upload in progress', 409);
    busy.add(user);
    try {
        let entry = pending.get(user);
        if (entry && (entry.digest !== digest || entry.length !== length || entry.expires < Date.now())) {
            if (offset !== undefined) throw new MediaInputError('Restart this upload');
            await discard(user, entry);
            entry = undefined;
        }
        if (offset === undefined) return { offset: entry?.offset ?? 0 };
        if (offset !== (entry?.offset ?? 0) || typeof data !== 'string' ||
            data.length !== Math.min(partSize, length - offset) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
            throw new MediaInputError('Invalid upload part');
        }
        if (!entry) {
            if (pending.size >= 32) throw new MediaInputError('Upload capacity reached', 503);
            const dir = await mkdtemp(join(tmpdir(), 'twine-part-'));
            entry = { dir, length, digest, offset: 0, expires: Date.now() };
            pending.set(user, entry);
        }
        const file = join(entry.dir, 'body');
        entry.expires = Date.now() + 30 * 60_000;
        try {
            await writeFile(file, data, { flag: 'a', mode: 0o600 });
        } catch (error) {
            await discard(user, entry);
            throw error;
        }
        entry.offset += data.length;
        if (entry.offset < length) return { offset: entry.offset };
        const body = await readFile(file, 'ascii');
        await discard(user, entry);
        if (createHash('sha256').update(body).digest('hex') !== digest) throw new MediaInputError('Upload checksum mismatch');
        return { offset: length, body };
    } finally { busy.delete(user); }
}
