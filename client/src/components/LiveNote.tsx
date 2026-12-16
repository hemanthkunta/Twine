import {Board} from './Board';
import React from 'react';
import {useNoteCursor} from '../services/useNoteCursor';
import type {Message} from '../types/index';
import {useLiveDoc} from '../services/useLiveDoc';

const labels = {
    idle:'Up to date with loaded messages', waiting:'Waiting to send…', sending:'Sending…',
    failed:'Send failed. Copy your edits before leaving this chat.',
    incomplete:'Load older messages to restore missing history.',
    conflict:'Other edits arrived. Combine the versions below before sharing.',
};

export function LiveNote({chatId,messages,send,open,close,wire}:{
    wire?:Parameters<typeof useNoteCursor>[2];
    chatId:string; messages:Message[]; send:(body:string)=>Promise<boolean>; open:boolean; close:()=>void;
}) {
    const {text,edit,status,versions,resolve,flush}=useLiveDoc(chatId,messages,send);
    const cursor=useNoteCursor(chatId,open,wire);
    if (!open) return null;
    return <section aria-label="Live note" className="bg-slate-900 p-3 text-xs text-slate-200 max-h-[50vh] overflow-y-auto shrink-0">
        <div className="flex items-center justify-between mb-1">
            <strong className="text-sm">Live note</strong>
            <button onClick={close} className="text-sky-300 p-1">Hide</button>
        </div>
        <p>Everyone in this chat can read revisions. Pausing for 1.2 seconds sends a chat message, even when hidden. Only loaded history is included. Send changes before leaving this chat.</p>
        <p role="status" className="my-2 text-amber-200">{labels[status]}</p>
        {status==='conflict' && versions.map((version,index)=>
            <div className="mb-2 rounded bg-slate-800 p-2" key={index}>
                <strong>Version {index+1}</strong>
                <p className="whitespace-pre-wrap break-words">{version || '(empty)'}</p>
            </div>)}
        <label><input type="checkbox" checked={cursor.enabled} onChange={cursor.toggle}/> Share cursor position with server and chat until hidden</label>
        {cursor.peers.map(p=><p key={p.user_id} className="text-sky-300 break-words">
            {p.name} · character {p.offset}
            {p.offset<=text.length && <bdi className="ml-2 whitespace-pre-wrap font-mono text-slate-200">
                {text.slice(Math.max(0,p.offset-12),p.offset)}<span className="border-l-2 border-sky-300" aria-hidden="true"/>{text.slice(p.offset,p.offset+12)}
            </bdi>}
        </p>)}
        <textarea value={text} maxLength={1000} rows={4} aria-label="Shared note text"
            onSelect={e=>cursor.move(e.currentTarget.selectionEnd)}
            className="w-full rounded bg-slate-800 p-2 text-sm text-white" readOnly={status==='incomplete' || status==='sending'}
            onChange={event=>edit(event.target.value)} />
        <div className="flex justify-between items-center">
            <span>{text.length}/1000</span>
            {status==='conflict' ? <button className="p-2 text-sky-300" onClick={()=>resolve(text)}>Share merged version</button>
                : (status==='waiting' || status==='failed') && <button className="p-2 text-sky-300" onClick={flush}>
                    {status==='failed'?'Retry':'Send now'}
                </button>}
        </div>
        <Board chatId={chatId} messages={messages} send={send}/>
    </section>;
}
