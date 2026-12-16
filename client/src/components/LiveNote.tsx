import React from 'react';
import type {Message} from '../types/index';
import {useLiveDoc} from '../services/useLiveDoc';

const labels = {
    idle:'Up to date with loaded messages', waiting:'Waiting to send…', sending:'Sending…',
    failed:'Send failed. Copy your edits before leaving this chat.',
    incomplete:'Load older messages to restore missing history.',
    conflict:'Other edits arrived. Combine the versions below before sharing.',
};

export function LiveNote({chatId,messages,send,open,close}:{
    chatId:string; messages:Message[]; send:(body:string)=>Promise<boolean>; open:boolean; close:()=>void;
}) {
    const {text,edit,status,versions,resolve,flush}=useLiveDoc(chatId,messages,send);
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
        <textarea value={text} maxLength={1000} rows={4} aria-label="Shared note text"
            className="w-full rounded bg-slate-800 p-2 text-sm text-white" readOnly={status==='incomplete' || status==='sending'}
            onChange={event=>edit(event.target.value)} />
        <div className="flex justify-between items-center">
            <span>{text.length}/1000</span>
            {status==='conflict' ? <button className="p-2 text-sky-300" onClick={()=>resolve(text)}>Share merged version</button>
                : (status==='waiting' || status==='failed') && <button className="p-2 text-sky-300" onClick={flush}>
                    {status==='failed'?'Retry':'Send now'}
                </button>}
        </div>
    </section>;
}
