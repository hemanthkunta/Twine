import {afterEach,expect,it,jest} from '@jest/globals';
import {createHash} from 'node:crypto';
import {File} from 'expo-file-system';
import api from '../src/services/api';
import {largePart,uploadLargeDocument} from '../src/services/largeDocument';

jest.mock('expo-file-system',()=>({
  FileMode:{ReadOnly:'r'},
  File:class MockDocument {
    static closed=false;
    offset=0;
    size=13*4194304+7;
    open(){return this;}
    readBytes(n:number){
      if(n>262144 || this.offset+n>this.size) throw Error('Out of bounds');
      this.offset+=n;
      return new Uint8Array(n);
    }
    close(){MockDocument.closed=true;}
  },
}));
afterEach(()=>{jest.restoreAllMocks();});
const doc={fileName:'sample.pdf',mimeType:'application/pdf',size:13*largePart+7,uri:'file:///sample.pdf'};
it('hashes a large document, resumes at the confirmed offset and verifies completion',async()=>{
  const hash=createHash('sha256');
  for(let i=0;i<13;i++) hash.update(Buffer.alloc(largePart));
  hash.update(Buffer.alloc(7));
  const media={url:'/uploads/sample.pdf',fileSize:doc.size};
  const call=jest.spyOn(api,'call').mockResolvedValueOnce({offset:13*largePart}).mockResolvedValueOnce({offset:doc.size,media});
  expect(await uploadLargeDocument(doc)).toEqual({media});
  expect(call.mock.calls[0][2]).toMatchObject({length:doc.size,digest:hash.digest('hex')});
  expect(call.mock.calls[1][2]).toMatchObject({data:Buffer.alloc(7).toString('base64'),offset:13*largePart,
    checksum:createHash('sha256').update(Buffer.alloc(7)).digest('hex')});
  expect((File as any).closed).toBe(true);
},60000);
it('rejects oversized and structured JSON documents before opening',async()=>{
  await expect(uploadLargeDocument({...doc,size:2**31+1})).rejects.toThrow('Unsupported');
  await expect(uploadLargeDocument({...doc,mimeType:'application/json'})).rejects.toThrow('Unsupported');
});
