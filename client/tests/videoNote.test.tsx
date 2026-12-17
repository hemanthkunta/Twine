import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect, it, vi} from 'vitest';
import {VideoNoteRecorder} from '../src/components/VideoNoteRecorder';

it('retries denied capture without closing the recorder',async()=>{
    const getUserMedia=vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator',{mediaDevices:{getUserMedia}});
    vi.stubGlobal('MediaRecorder',{isTypeSupported:()=>true});
    const node=document.createElement('div');
    const root=createRoot(node);
    try {
        await act(async()=>{root.render(<VideoNoteRecorder close={vi.fn()} send={vi.fn()}/>);});
        await act(async()=>{Array.from(node.querySelectorAll('button')).find(b=>b.textContent==='Retry recording')!.click();});
        expect(getUserMedia).toHaveBeenCalledTimes(2);
    } finally {
        await act(async()=>root.unmount());
        vi.unstubAllGlobals();
    }
});

it('stops capture before review and sends only after confirmation', async () => {
    const stop = vi.fn(), send = vi.fn(), revoke = vi.fn();
    vi.stubGlobal('navigator',{mediaDevices:{getUserMedia:async () => ({getTracks:()=>[{stop}]})}});
    vi.stubGlobal('URL',{createObjectURL:()=> 'blob:preview',revokeObjectURL:revoke});
    vi.stubGlobal('MediaRecorder',class {
        static isTypeSupported() {return true;}
        state = 'inactive';
        ondataavailable!: (value:{data:Blob})=>void;
        onstop!: ()=>void;
        start() {this.state='recording';}
        stop() {
            this.state='inactive';
            this.ondataavailable({data:new Blob(['clip'])});
            this.onstop();
        }
    });
    const node=document.createElement('div');
    const root=createRoot(node);
    const press=(label:string)=>Array.from(node.querySelectorAll('button')).find(button=>button.textContent===label)!.click();
    try {
        await act(async()=>{root.render(<VideoNoteRecorder close={vi.fn()} send={send} />);});
        await act(async()=>{press('Stop recording');});
        expect(stop).toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        press('Send video note');
        expect(send).toHaveBeenCalledWith(expect.objectContaining({name:'video-note.mp4',size:4}));
    } finally {
        await act(async()=>root.unmount());
        vi.unstubAllGlobals();
    }
    expect(revoke).toHaveBeenCalledWith('blob:preview');
});
