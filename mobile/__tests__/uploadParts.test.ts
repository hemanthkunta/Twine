import { expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';
import { partSize, uploadParts } from '../src/services/uploadParts';

it('resumes from the confirmed offset with the server SHA-256 representation', async () => {
  const data = 'A'.repeat(partSize) + 'YQ==';
  const file = {url:'/uploads/a',fileName:'a',fileSize:1,mimeType:'text/plain'};
  const requests: object[] = [];
  const result = await uploadParts(data, file.fileName, file.mimeType, async body => {
    requests.push(body);
    return requests.length === 1 ? {offset:partSize} : {offset:data.length,media:file};
  });
  expect(result.media).toEqual(file);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({digest:createHash('sha256').update(data).digest('hex')});
  expect(requests[1]).toMatchObject({offset:partSize,data:'YQ=='});
});

it('rejects misaligned or stalled checkpoints', async () => {
  await expect(uploadParts('AAAA','a','text/plain',async () => ({offset:1}))).rejects.toThrow('checkpoint');
  await expect(uploadParts('AAAA','a','text/plain',async () => ({offset:0}))).rejects.toThrow('mismatch');
});
