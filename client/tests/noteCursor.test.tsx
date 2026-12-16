import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {useNoteCursor} from '../src/services/useNoteCursor';

it('shares only after opt-in, drops pending movement on hide and expires remote positions',async()=>{
    vi.useFakeTimers();
    const root=createRoot(document.createElement('div'));
    const send=vi.fn();
    let receive!:(frame:object)=>void;
    const wire={send,on:(_type:string,handler:typeof receive)=>{receive=handler;return vi.fn();}};
    let cursor!:ReturnType<typeof useNoteCursor>;
    function Editor({open}:{open:boolean}) {
        cursor=useNoteCursor('room',open,wire);
        return null;
    }
    const show=(open:boolean)=>act(async()=>{root.render(<Editor open={open}/>);});
    const tick=(ms:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms);});
    try {
        await show(true);
        cursor.move(4);
        await tick(300);
        expect(send).not.toHaveBeenCalled();
        await act(async()=>cursor.toggle());
        cursor.move(5);
        cursor.move(7);
        await tick(300);
        expect(send).toHaveBeenCalledWith('chat:note_cursor',{chat_id:'room',offset:7});
        const peer={chat_id:'room',user_id:'other',name:'Other',offset:3};
        await act(async()=>{receive({...peer,chat_id:'unrelated'});});
        expect(cursor.peers).toHaveLength(0);
        await act(async()=>{receive({payload:peer});});
        expect(cursor.peers).toHaveLength(1);
        await tick(6600);
        expect(cursor.peers).toHaveLength(0);
        cursor.move(9);
        await show(false);
        await tick(400);
        await show(true);
        expect(cursor.enabled).toBe(false);
        expect(send).toHaveBeenCalledOnce();
    } finally {await act(async()=>root.unmount());vi.useRealTimers();}
});
