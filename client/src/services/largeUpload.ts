import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

export const partBytes = 4 * 1024 * 1024;
export const regularLimit = 50 * 1024 * 1024;
export const largeLimit = 2 ** 31;
export type LargeReply = {offset:number; media?:{url:string}};
type Send = (body:object, signal?:AbortSignal)=>Promise<LargeReply>;

function base64(bytes:Uint8Array) {
    const blocks:string[] = [];
    // Every non-final block contains a multiple of three bytes.
    for (let i=0; i<bytes.length; i+=24576) {
        blocks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
    }
    return blocks.join('');
}

export async function largeUpload(file:File, signal:AbortSignal, progress:(percent:number)=>void, send:Send) {
    const length = file.size;
    if (!Number.isSafeInteger(length) || length<=regularLimit || length>largeLimit ||
        !file.type || file.type==='application/json') throw Error('Unsupported large file');
    const read = async (offset:number) => {
        signal.throwIfAborted();
        const end = Math.min(length,offset+partBytes);
        const chunk = new Uint8Array(await file.slice(offset,end).arrayBuffer());
        signal.throwIfAborted();
        if (chunk.length !== end-offset) throw Error('Incomplete file read');
        return chunk;
    };
    const hash = sha256.create();
    for (let offset=0; offset<length; offset+=partBytes) {
        hash.update(await read(offset));
        progress(Math.floor(20*Math.min(length,offset+partBytes)/length));
    }
    const meta = {length,digest:bytesToHex(hash.digest()),fileName:file.name,mimeType:file.type};
    try {
        signal.throwIfAborted();
        let reply = await send(meta,signal);
        while (true) {
            signal.throwIfAborted();
            const {offset,media} = reply;
            if (offset===length && media?.url) return media;
            if (!Number.isSafeInteger(offset) || offset<0 || offset>=length || offset%partBytes || media)
                throw Error('Invalid upload checkpoint');
            progress(20+Math.floor(offset*80/length));
            const chunk = await read(offset);
            reply = await send({...meta,offset,data:base64(chunk),checksum:bytesToHex(sha256(chunk))},signal);
            if (reply.offset!==offset+chunk.length) throw Error('Upload checkpoint mismatch');
        }
    } catch (error) {
        if (signal.aborted) void send({...meta,cancel:true}).catch(()=>{});
        throw error;
    }
}
