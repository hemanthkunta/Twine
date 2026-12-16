import {File,FileMode} from 'expo-file-system';
import {sha256} from '@noble/hashes/sha2';
import {bytesToBase64} from './crypto';
import api from './api';

export const largePart = 4 * 1024 * 1024;
export const documentLimit = 2 ** 31;
export const inlineLimit = 50 * 1024 * 1024;
export type TransferControls = {signal?:AbortSignal; progress?:(text:string)=>void; current?:()=>boolean};
type Document = {uri:string;size:number;fileName:string;mimeType:string};
type Reply = {offset:number; media?:{url:string;fileSize:number;fileName:string;mimeType:string}};
const hex = (digest:Uint8Array) => Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('');
const pause = () => new Promise<void>(resolve=>setTimeout(resolve,0));

export async function uploadLargeDocument(doc:Document, controls:TransferControls={}) {
  const {size:length,fileName,mimeType}=doc;
  if (!Number.isSafeInteger(length) || length<=inlineLimit || length>documentLimit || mimeType==='application/json')
    throw Error('Unsupported large document');
  const active = () => !controls.current || controls.current();
  const check = () => {
    if (!active() || controls.signal?.aborted) throw Error('Document upload cancelled');
  };
  check();
  const handle = new File(doc.uri).open(FileMode.ReadOnly);
  let metadata: {digest:string;length:number;fileName:string;mimeType:string}|undefined;
  const post = (body:object) => api.call<Reply>('POST','/media/large',body);
  try {
    if (handle.size !== length) throw Error('Open a local copy of this file to upload it.');
    const whole = sha256.create();
    const block = 256 * 1024;
    const checksums:string[] = [];
    for (let offset=0;offset<length;offset+=largePart) {
      const part = sha256.create();
      const end=Math.min(offset+largePart,length);
      for(let n=offset;n<end;n+=block) {
        check();
        const count=Math.min(block,end-n);
        const buffer=handle.readBytes(count);
        if(buffer.length!==count) throw Error('File changed during upload');
        whole.update(buffer);
        part.update(buffer);
        await pause();
      }
      checksums.push(hex(part.digest()));
      controls.progress?.('Checking file '+Math.floor(end*100/length)+'%');
    }
    check();
    metadata={digest:hex(whole.digest()),length,fileName,mimeType};
    let reply=await post(metadata);
    check();
    if(!Number.isSafeInteger(reply.offset) || reply.offset<0 || reply.offset>length ||
       (reply.offset!==length && reply.offset%largePart!==0)) throw Error('Invalid upload checkpoint');
    if(reply.offset<length) handle.offset=reply.offset;
    while(reply.offset<length) {
      const offset=reply.offset;
      const end=Math.min(offset+largePart,length);
      const blocks:string[]=[];
      // Three-byte alignment prevents padding within a single part.
      const slice=48*1024;
      for(let n=offset;n<end;n+=slice) {
        check();
        const count=Math.min(slice,end-n);
        const buffer=handle.readBytes(count);
        if(buffer.length!==count) throw Error('File changed during upload');
        blocks.push(bytesToBase64(buffer));
        if(blocks.length%4===0) await pause();
      }
      check();
      reply=await post({...metadata,offset,checksum:checksums[offset/largePart],data:blocks.join('')});
      check();
      if(reply.offset!==end) throw Error('Upload checkpoint mismatch');
      controls.progress?.('Uploading '+Math.floor(end*100/length)+'%');
    }
    if(!reply.media?.url || reply.media.fileSize!==length) throw Error('Upload was not confirmed');
    return {media:reply.media};
  } catch(error) {
    if(metadata && controls.signal?.aborted && active()) await post({...metadata,cancel:true}).catch(()=>{});
    throw error;
  } finally { handle.close(); }
}
