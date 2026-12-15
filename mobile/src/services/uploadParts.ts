import { sha256 } from '@noble/hashes/sha2';

export const partSize = 2 * 1024 * 1024;
type Media = { url: string; fileName: string; fileSize: number; mimeType: string };
type Reply = { offset: number; media?: Media };

export async function uploadParts(data: string, fileName: string, mimeType: string,
  send: (body: object) => Promise<Reply>) {
  if (data.length > Math.ceil(50 * 1024 * 1024 / 3) * 4 || data.length % 4)
    throw Error('Invalid attachment size');
  // Hash the exact base64 text the gateway validates, one chunk at a time.
  const hash = sha256.create();
  for (let i = 0; i < data.length; i += partSize) {
    const chunk = data.slice(i, i + partSize);
    const bytes = new Uint8Array(chunk.length);
    for (let j = 0; j < chunk.length; j++) bytes[j] = chunk.charCodeAt(j);
    hash.update(bytes);
  }
  const digest = Array.from(hash.digest(), b => b.toString(16).padStart(2, '0')).join('');
  const metadata = { digest, length: data.length, fileName, mimeType };
  let { offset } = await send(metadata);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % partSize || offset >= data.length)
    throw Error('Invalid upload checkpoint');
  while (offset < data.length) {
    const end = Math.min(offset + partSize, data.length);
    const reply = await send({ ...metadata, offset, data: data.slice(offset, end) });
    if (reply.offset !== end) throw Error('Upload checkpoint mismatch');
    if (end === data.length && reply.media?.url) return { media: reply.media };
    offset = end;
  }
  throw Error('Upload did not complete');
}
