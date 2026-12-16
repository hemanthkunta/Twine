import {createHash} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {largeUpload,largeLimit,partBytes,regularLimit} from '../src/services/largeUpload';

it('hashes slices and resumes with the exact final bytes',async()=>{
    const tail = Uint8Array.of(0,255,1,2);
    const full = new Uint8Array(partBytes);
    const last = partBytes*13;
    const hash = createHash('sha256');
    for(let i=0;i<13;i++) hash.update(full);
    const digest = hash.update(tail).digest('hex');
    const slice = vi.fn((start:number,end:number)=>{
        expect(end-start).toBeLessThanOrEqual(partBytes);
        return {arrayBuffer:async()=>start===last?tail.buffer:full.buffer};
    });
    const file = {name:'book.pdf',type:'application/pdf',size:last+4,slice} as unknown as File;
    const send = vi.fn().mockResolvedValueOnce({offset:last})
        .mockResolvedValueOnce({offset:last+4,media:{url:'/uploads/book.pdf'}});
    await expect(largeUpload(file,new AbortController().signal,vi.fn(),send)).resolves.toEqual({url:'/uploads/book.pdf'});
    expect(send.mock.calls[1][0]).toMatchObject({digest,offset:last,data:Buffer.from(tail).toString('base64'),
        checksum:createHash('sha256').update(tail).digest('hex')});
    expect(slice).toHaveBeenCalledTimes(15);
},30000);

it('accepts the exact 2 GiB boundary, cancels during hashing and rejects oversized files',async()=>{
    const controller = new AbortController();
    const send = vi.fn();
    const file = {name:'big.pdf',type:'application/pdf',size:largeLimit,
        slice:vi.fn(()=>({arrayBuffer:async()=>{controller.abort();return new ArrayBuffer(1);}}))} as unknown as File;
    await expect(largeUpload(file,controller.signal,vi.fn(),send)).rejects.toMatchObject({name:'AbortError'});
    for(const size of [largeLimit+1,regularLimit]) {
        await expect(largeUpload({...file,size} as File,controller.signal,vi.fn(),send)).rejects.toThrow('Unsupported');
    }
    expect(file.slice).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
});
