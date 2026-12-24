import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir, readdir, rename, rm, stat, statfs, truncate, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {MediaService, UPLOADS_DIR} from './media.service.js';
import {getMediaStorage} from './media-storage.service.js';
import {sharedSpool,withSpool} from './sharedSpool.js';

const MiB = 1024 ** 2;
const part = 4 * MiB;
const limit = 2048 * MiB;
const staging = join(UPLOADS_DIR,'.pending-large');
const active = new Set<string>();
const hash = (value:string|Buffer) => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const lifetime = 24 * 3600_000;
const partial = /^([a-f0-9]{64})_([a-f0-9]{64})_(\d{8,10})\.part$/;
let admission = Promise.resolve();

export class LargeUploadError extends Error {
    constructor(message:string,readonly status=400) { super(message); }
}

async function info(file:string) {
    try { return await stat(file); }
    catch(error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') return null; throw error; }
}

export async function pruneLargeUploads() {
    return withSpool('large',pruneFiles);
}

async function pruneFiles() {
    const entries = await readdir(staging).catch(error=>{
        if (error.code==='ENOENT') return [];
        throw error;
    });
    for (const name of entries) {
        const match = partial.exec(name);
        if (!match || active.has(match[1])) continue;
        active.add(match[1]);
        try {
            const file = join(staging,name);
            const record = await info(file);
            if (record && record.mtimeMs+lifetime<Date.now()) await rm(file,{force:true});
        } finally { active.delete(match[1]); }
    }
}

// Reserve declared lengths, including work resumed after a restart. One
// gateway at a time owns the volume. No user-provided names become filesystem paths.
async function reserve(owner:string,file:string,length:number) {
    const previous = admission;
    let release!:()=>void;
    admission = new Promise<void>(resolve=>{release=resolve;});
    await previous;
    try {
        let reserved = length;
        for (const name of await readdir(staging)) {
            const match = partial.exec(name);
            if (!match) continue;
            const record = await info(join(staging,name));
            if (!record) continue;
            if (match[1]===owner) throw new LargeUploadError('Resume or cancel the previous large upload first.',409);
            reserved += Math.max(0,Number(match[3])-record.size);
        }
        const disk = await statfs(UPLOADS_DIR);
        if (reserved+512*MiB>disk.bavail*disk.bsize)
            throw new LargeUploadError('Insufficient free space on the file server.',507);
        let quota = length;
        for (const name of await readdir(UPLOADS_DIR)) {
            const existing = /^large_[a-f0-9]{64}_(\d{8,10})\.[a-z0-9]+$/.exec(name);
            if (existing) quota += Number(existing[1]);
        }
        for (const name of await readdir(staging)) quota+=Number(partial.exec(name)?.[3] ?? 0);
        if (quota>16*1024*MiB) throw new LargeUploadError('Large file storage quota reached.',507);
        await writeFile(file,'',{flag:'wx',mode:0o600});
    } finally { release(); }
}

export async function largeUpload(account:string,input:any,register:(url:string)=>Promise<void>) {
    return withSpool('large',()=>appendLarge(account,input,register));
}

async function appendLarge(account:string,input:any,register:(url:string)=>Promise<void>) {
    if (getMediaStorage().backend!=='local' || (process.env.GATEWAY_CLUSTER_NAMESPACE && !sharedSpool) ||
        (process.env.NODE_ENV==='production' && process.env.TWINE_LARGE_UPLOADS!=='1'))
        throw new LargeUploadError('Large uploads are unavailable on this server.',503);
    const {length,digest,fileName,mimeType,offset,data,checksum} = input ?? {};
    if (!account || !Number.isSafeInteger(length) || length<=50*MiB || length>limit ||
        typeof digest!=='string' || !digestPattern.test(digest) ||
        typeof fileName!=='string' || !fileName.trim() || fileName.length>255 || /[\\/\x00-\x1f]/.test(fileName) ||
        typeof mimeType!=='string') throw new LargeUploadError('Invalid large upload metadata.');
    const ext = MediaService.largeExtension(mimeType);
    if (!ext) throw new LargeUploadError('Unsupported large file type.');
    const owner = hash(account);
    const key = hash(JSON.stringify([account,digest,length,fileName,mimeType]));
    const file = join(staging,owner+'_'+key+'_'+length+'.part');
    const name = 'large_'+key+'_'+length+ext;
    const final = join(UPLOADS_DIR,name);
    const url = '/uploads/'+name;
    const completed = async () => {
        await register(url);
        return {offset:length,media:{url,fileName,fileSize:length,mimeType}};
    };
    if (active.has(owner)) throw new LargeUploadError('Upload in progress. Retry shortly.',409);
    active.add(owner);
    try {
        if (input.cancel===true) {
            await rm(file,{force:true});
            return {offset:0};
        }
        const published = await info(final);
        if (published) {
            if (published.size!==length) throw new LargeUploadError('Stored file size mismatch.',409);
            return await completed();
        }
        const pending = await info(file);
        let cursor = pending?.size ?? 0;
        if (pending && (pending.mtimeMs+lifetime<Date.now() || cursor>length)) {
            await rm(file,{force:true});
            cursor=0;
        } else if (cursor<length && cursor%part) {
            cursor-=cursor%part;
            await truncate(file,cursor);
        }
        if (cursor<length) {
            if (offset===undefined) return {offset:cursor};
            if (offset!==cursor) throw new LargeUploadError('Upload offset changed. Resume the file.',409);
            const size = Math.min(part,length-cursor);
            if (typeof data!=='string' || data.length!==Math.ceil(size/3)*4 ||
                typeof checksum!=='string' || !digestPattern.test(checksum)) throw new LargeUploadError('Invalid part.');
            const bytes = Buffer.from(data,'base64');
            if (bytes.length!==size || hash(bytes)!==checksum) throw new LargeUploadError('Part checksum mismatch.');
            if (!cursor) {
                if (!MediaService.largeExtension(mimeType,bytes)) throw new LargeUploadError('File signature mismatch.');
                await mkdir(staging,{recursive:true,mode:0o700});
                if (!await info(file)) await reserve(owner,file,length);
            }
            try { await writeFile(file,bytes,{flag:'a',flush:true}); }
            catch (error) { await truncate(file,cursor); throw error; }
            cursor+=size;
            if (cursor<length) return {offset:cursor};
        }
        const full = createHash('sha256');
        for await (const chunk of createReadStream(file,{highWaterMark:MiB})) full.update(chunk);
        if (full.digest('hex')!==digest) {
            await rm(file,{force:true});
            throw new LargeUploadError('File checksum mismatch. Restart the upload.');
        }
        await rename(file,final);
        return await completed();
    } finally { active.delete(owner); }
}

setInterval(()=>void pruneLargeUploads().catch(()=>console.warn('Large upload cleanup deferred')),3600_000).unref();
