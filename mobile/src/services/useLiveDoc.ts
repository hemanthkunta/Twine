import {useEffect, useMemo, useRef, useState} from 'react';
import {mergeHeads,rebaseDraft} from './docMerge';
import {fillRandomBytes} from './cryptoPolyfill';
const randomBytes = () => fillRandomBytes(new Uint8Array(16));

const prefix = '[Twine note v1] ';
type Row = {chat_id:string;content_text?:string|null;is_deleted?:boolean;expires_at?:string|null;is_edited?:boolean};
type Revision = {id:string; parents:string[]; text:string; chat:string};
type Draft = {text:string; parents:string[]};
type Status = 'idle'|'waiting'|'sending'|'failed'|'conflict'|'incomplete';
const validId = (id:unknown) => typeof id==='string' && /^[0-9a-f]{32}$/.test(id);

export function encodeDoc(value:Revision) {
    return prefix + JSON.stringify(value).replace(/@/g,'\\u0040');
}
function parse(text?:string|null):Revision|null {
    if (!text?.startsWith(prefix) || text.length>4000) return null;
    try {
        const r = JSON.parse(text.slice(prefix.length));
        if (!validId(r.id) || !Array.isArray(r.parents) || r.parents.length>32 ||
            !r.parents.every(validId) || r.parents.includes(r.id) || typeof r.chat!=='string' ||
            typeof r.text!=='string' || r.text.length>1000) return null;
        return {id:r.id,parents:r.parents,text:r.text,chat:r.chat};
    } catch { return null; }
}
export function docLabel(text?:string|null) {
    if (text?.startsWith('[Twine board v1] ')) return 'Shared board · drawing';
    const r = parse(text);
    return r ? 'Live note · '+(r.text.slice(0,80) || 'Cleared') : null;
}

export function collectDoc(chat:string, rows:readonly Row[]) {
    const revisions = new Map<string,Revision>();
    const replaced = new Set<string>();
    let invalid = false;
    for (const row of rows) {
        if (row.chat_id!==chat || row.is_deleted || row.expires_at || row.is_edited) continue;
        const rev = parse(row.content_text);
        if (!rev || rev.chat!==chat) continue;
        const old = revisions.get(rev.id);
        if (old && encodeDoc(old)!==encodeDoc(rev)) invalid=true;
        revisions.set(rev.id,rev);
        for (const parent of rev.parents) replaced.add(parent);
    }
    const ids = [...revisions.keys()].filter(id=>!replaced.has(id)).sort();
    const versions = ids.map(id=>revisions.get(id)!.text);
    return {ids,versions,revisions,merged:mergeHeads(revisions,ids),invalid:invalid || ids.length>32 || (!!revisions.size && !ids.length)};
}

// Mount once per account/chat. Never infer causality from arrival order or device clocks.
export function useLiveDoc(chat:string, rows:readonly Row[], send:(body:string)=>Promise<boolean>) {
    const [pending,setPending] = useState<Revision[]>([]);
    // Keep every unacknowledged parent until its own echo arrives. An out-of-order
    // echo of a child must not make the grandparent look like a competing edit.
    const remote = useMemo(()=>collectDoc(chat,pending.length ? [...rows,...pending.map(r=>({
        chat_id:chat,content_text:encodeDoc(r),
    }))] : rows),[chat,rows,pending]);
    useEffect(()=>{
        if (!pending.length) return;
        const delivered = new Set(rows.filter(r=>r.chat_id===chat).map(r=>parse(r.content_text)?.id));
        if (pending.some(r=>delivered.has(r.id))) setPending(prev=>prev.filter(r=>!delivered.has(r.id)));
    },[chat,rows,pending]);
    const [draft,setDraft] = useState<Draft|null>(null);
    const [failed,setFailed] = useState(false);
    const [sending,setSending] = useState(false);
    const busy = useRef(false);
    const latest = useRef(send);
    latest.current = send;
    const {ids,versions} = remote;
    const text = draft?.text ?? remote.merged ?? versions[0] ?? '';
    const changed = draft && draft.parents.join()!==ids.join();
    const conflict = changed || (!draft && remote.merged===null);
    useEffect(()=>{
        if (!changed || !draft || sending || remote.invalid) return;
        const merged = rebaseDraft(remote.revisions,ids,remote.merged,draft.parents,draft.text);
        if (merged===null) return;
        setDraft(prev=>prev!==draft ? prev : merged===remote.merged ? null : {text:merged,parents:ids});
        if (merged===remote.merged) setFailed(false);
    },[remote,draft,changed,sending]);
    const status:Status = remote.invalid || ids.length>32 ? 'incomplete' : sending ? 'sending' :
        conflict ? 'conflict' : failed ? 'failed' : draft ? 'waiting' : 'idle';
    const signature = ids.join();
    function edit(value:string) {
        if (value.length>1000 || busy.current || status==='incomplete') return;
        setFailed(false);
        setDraft(prev=>({text:value, parents:conflict ? [] : prev?.parents ?? ids}));
    }
    function resolve(value:string) {
        if (busy.current || value.length>1000 || status!=='conflict') return;
        setFailed(false);
        setDraft({text:value,parents:ids});
    }
    async function flush() {
        if (!draft || busy.current || (status!=='waiting' && status!=='failed')) return;
        busy.current=true;
        setSending(true);
        try {
            const id = Array.from(randomBytes(),n=>n.toString(16).padStart(2,'0')).join('');
            const revision = {...draft,id,chat};
            const body = encodeDoc(revision);
            if (body.length>4000 || !await latest.current(body)) { setFailed(true); return; }
            setPending(prev=>[...prev,revision]);
            setFailed(false);
            setDraft(null);
        } catch { setFailed(true); }
        finally { busy.current=false; setSending(false); }
    }
    useEffect(()=>{
        if (status!=='waiting') return;
        const timer = setTimeout(()=>void flush(),1200);
        return ()=>clearTimeout(timer);
    },[draft,status,signature,chat]);
    return {text,edit,status,versions,resolve,flush};
}
