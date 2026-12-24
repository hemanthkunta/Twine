import { createHash } from 'node:crypto';
import { mkdir, readdir, stat, truncate, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { sharedSpool, withSpool } from './sharedSpool.js';

const partSize = 2 * 1024 * 1024; // Base64 characters, aligned to a quartet.
const maxLength = Math.ceil(50 * 1024 * 1024 / 3) * 4;
type Pending = { file: string; digest: string; length: number; offset: number; expires: number };
const pending = new Map<string, Pending>();
const busy = new Set<string>();
const ttl = 30 * 60_000;
const hash = (value:string) => createHash('sha256').update(value).digest('hex');
// Private spool, separate from the directory that serves media.
const root = process.env.TWINE_PARTS_DIR || join(homedir(), '.twine', 'parts',
    hash(resolve(process.env.DB_PATH || 'messaging.db')));

async function recover() {
    await mkdir(root, {recursive:true, mode:0o700});
    for (const item of await readdir(root, {withFileTypes:true})) {
        const match = /^([a-f0-9]{64})-([a-f0-9]{64})-(\d{1,8})\.part$/.exec(item.name);
        if (!match || !item.isFile()) continue;
        const [, user, digest, size] = match;
        const file = join(root, item.name);
        const info = await stat(file);
        const length = Number(size);
        const expires = info.mtimeMs + ttl;
        // Drop a torn write. Replay the final part if the process died before
        // the media service could validate and publish the completed body.
        const offset = Math.floor(Math.min(info.size, length - 1) / partSize) * partSize;
        if (expires <= Date.now() || offset <= 0 || length > maxLength || length % 4 ||
            info.size > length || pending.has(user) || pending.size >= 32) {
            await rm(file, {force:true});
            continue;
        }
        if (offset !== info.size) await truncate(file, offset);
        pending.set(user, { file, digest, length, offset, expires });
    }
}
const ready = sharedSpool ? Promise.resolve(true) : recover().then(() => true, () => {
    console.warn('Partial upload recovery unavailable');
    return false;
});

async function discard(user: string, entry: Pending) {
    await rm(entry.file, { force: true });
    pending.delete(user);
}

setInterval(() => {
    if (sharedSpool) {
        void withSpool('parts',async ()=>{
            pending.clear();
            await recover();
        }).catch(()=>console.warn('Shared upload cleanup deferred'));
        return;
    }
    for (const [user, entry] of pending) {
        if (busy.has(user) || entry.expires > Date.now()) continue;
        busy.add(user);
        void discard(user, entry).catch(() => console.warn('Upload cleanup deferred')).finally(() => busy.delete(user));
    }
}, 60000).unref();

// One bounded partial upload per account. A retry asks for its committed
// offset, so a disconnected response never causes the same bytes to append twice.
export async function acceptPart<T>(account: string, input: any, publish: (body: string) => Promise<T>) {
    if (!sharedSpool) return appendPart(account,input,publish);
    return withSpool('parts',async ()=>{
        // Another process may have committed or canceled since this worker's
        // previous request. Never trust its cached offsets.
        pending.clear();
        await recover();
        return appendPart(account,input,publish);
    });
}

async function appendPart<T>(account:string,input:any,publish:(body:string)=>Promise<T>) {
    if (!await ready) throw Error('Partial storage unavailable');
    const user = hash(account);
    const { digest, length, offset, data } = input ?? {};
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
        !Number.isSafeInteger(length) || length < 4 || length > maxLength || length % 4 !== 0) {
        throw Error('Invalid upload size or digest');
    }
    if (busy.has(user)) throw Error('Upload in progress');
    busy.add(user);
    try {
        let entry = pending.get(user);
        if (input.cancel === true) {
            if (entry && entry.digest === digest && entry.length === length) await discard(user, entry);
            return { offset: 0 };
        }
        if (entry && entry.expires <= Date.now()) {
            await discard(user, entry);
            entry = undefined;
        }
        const matches = entry?.digest === digest && entry.length === length;
        const checkpoint = matches ? entry!.offset : 0;
        // A progress query or malformed first chunk must never evict another
        // device's resumable file. Replace it only for a valid new transfer.
        if (offset === undefined) return { offset: checkpoint };
        if (offset !== checkpoint || typeof data !== 'string' ||
            data.length !== Math.min(partSize, length - offset) ||
            (offset + data.length < length && data.includes('=')) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
            throw Error('Invalid upload part');
        }
        if (entry && !matches) {
            await discard(user, entry);
            entry = undefined;
        }
        if (!entry) {
            if (pending.size >= 32) throw Error('Upload capacity reached');
            const file = join(root, user + '-' + digest + '-' + length + '.part');
            entry = { file, length, digest, offset: 0, expires: Date.now() };
            pending.set(user, entry);
        }
        const file = entry.file;
        entry.expires = Date.now() + ttl;
        try {
            await writeFile(file, data, { flag: offset === 0 ? 'wx' : 'a', mode: 0o600, flush: true });
        } catch (error) {
            if (offset === 0 && (error as NodeJS.ErrnoException).code === 'EEXIST') pending.delete(user);
            else await discard(user, entry);
            throw error;
        }
        entry.offset += data.length;
        if (entry.offset < length) return { offset: entry.offset };
        // Keep the account lock through storage and ownership registration.
        // On failure the client can replay just the last chunk, as after a restart.
        let media: T;
        try {
            const body = await readFile(file, 'ascii');
            if (hash(body) !== digest) {
                await discard(user, entry);
                throw Error('Upload checksum mismatch');
            }
            media = await publish(body);
        } catch (error) {
            if (pending.has(user)) {
                if (!offset) await discard(user, entry);
                else {
                    try {
                        await truncate(file, offset);
                        entry.offset = offset;
                    } catch {
                        await discard(user, entry);
                    }
                }
            }
            throw error;
        }
        await discard(user, entry);
        return { offset: length, media };
    } finally { busy.delete(user); }
}
