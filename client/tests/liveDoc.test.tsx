import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {collectDoc,encodeDoc,useLiveDoc,docLabel} from '../src/services/useLiveDoc';

const a = 'a'.repeat(32), b='b'.repeat(32), c='c'.repeat(32);
const row = (id:string,text:string,parents:string[]=[])=>({chat_id:'room',
    content_text:encodeDoc({chat:'room',id,text,parents})});
const first = row(a,'first'), left=row(b,'left',[a]), right=row(c,'right',[a]);
it('keeps two mounted editors in sync through delayed echoes and concurrent typing',async()=>{
    const root=createRoot(document.createElement('div'));
    const inbox:typeof first[]=[];
    const editors:ReturnType<typeof useLiveDoc>[]=[];
    function Peer({index,rows}:{index:number;rows:typeof first[]}) {
        editors[index]=useLiveDoc('room',rows,async content_text=>{
            inbox.push({chat_id:'room',content_text});
            return true;
        });
        return null;
    }
    const sync=(rows:typeof first[])=>act(async()=>{
        root.render(<><Peer index={0} rows={rows}/><Peer index={1} rows={rows}/></>);
    });
    try {
        await sync([first]);
        for (const text of ['one','two']) {
            await act(async()=>editors[0].edit(text));
            await act(async()=>editors[0].flush());
            expect(editors[0].status).toBe('idle');
        }
        await sync([first,inbox[1]]);
        expect(editors[0].text).toBe('two');
        await sync([first,inbox[1],inbox[0]]);
        expect(editors[1].text).toBe('two');
        await act(async()=>{editors[0].edit('alice');editors[1].edit('bob');});
        await act(async()=>editors[0].flush());
        await sync([first,...inbox]);
        expect(editors[1].status).toBe('conflict');
        expect(editors[1].text).toBe('bob');
        await act(async()=>editors[1].resolve('alice + bob'));
        await act(async()=>editors[1].flush());
        await sync([first,...inbox]);
        expect(editors.map(e=>e.text)).toEqual(['alice + bob','alice + bob']);
    } finally {await act(async()=>root.unmount());}
});
it('reconciles duplicates and concurrent revisions independently of arrival order',()=>{
    for (const rows of [[first,left,right],[right,left,first,right]]) {
        expect(collectDoc('room',rows).versions).toEqual(['left','right']);
        expect(collectDoc('room',[row('d'.repeat(32),'merged',[b,c]),...rows]).versions).toEqual(['merged']);
    }
    expect(collectDoc('room',[first,row(a,'different')]).invalid).toBe(true);
    expect(collectDoc('room',[{...first,is_deleted:true},{...left,is_edited:true},{...right,expires_at:'later'}]).ids).toEqual([]);
    expect(collectDoc('other',[{...first,chat_id:'other'}]).ids).toEqual([]);
    expect(docLabel('[Twine note v1] {}')).toBeNull();
    expect(docLabel(row(b,'@someone').content_text)).toContain('@someone');
});

it('pauses on remote changes, preserves refused edits, and delivers a merged version to another client',async()=>{
    vi.useFakeTimers();
    const root=createRoot(document.createElement('div'));
    const send=vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    let note!:ReturnType<typeof useLiveDoc>;
    function Screen({rows}:{rows:typeof first[]}) {
        note=useLiveDoc('room',rows,send);
        return null;
    }
    const render=(rows:typeof first[])=>act(async()=>{root.render(<Screen rows={rows}/>);});
    try {
        await render([first]);
        await act(async()=>note.edit('my edit'));
        await render([first,left]);
        await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
        expect(note.status).toBe('conflict');
        expect(note.text).toBe('my edit');
        expect(send).not.toHaveBeenCalled();
        await act(async()=>note.resolve('my edit + left'));
        await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
        expect(note.status).toBe('failed');
        expect(send).toHaveBeenCalledOnce();
        await act(async()=>note.flush());
        expect(send).toHaveBeenCalledTimes(2);
        const rows=[left,first,{chat_id:'room',content_text:send.mock.calls[1][0]}];
        expect(collectDoc('room',rows).versions).toEqual(['my edit + left']);
        await render(rows);
        expect(note.status).toBe('idle');
        expect(note.text).toBe('my edit + left');
    } finally {await act(async()=>root.unmount());vi.useRealTimers();}
});
