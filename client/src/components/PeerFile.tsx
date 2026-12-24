import {useEffect,useRef,useState} from 'react';

const maxSize=2*1024**3;
const windowBytes=256*1024;
const chunk=16*1024;
const memoryLimit=32*1024**2;
const picker=(window as Window & {
    showSaveFilePicker?:(opts:{suggestedName:string})=>Promise<{createWritable():Promise<WritableStream<Uint8Array>>}>
}).showSaveFilePicker;
const clean=(name:string)=>name.replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'_').slice(0,160).trim()||'attachment';
type Offer={name:string;size:number};
type Transfer=Offer & {
    id:string; file?:File; offset:number; accepted?:boolean; pending?:boolean;
    writer?:WritableStreamDefaultWriter<Uint8Array>; parts:BlobPart[]; credit:number;
};

// One reliable ordered channel per direct call. Request the next window
// only after the previous bytes have actually reached the destination.
export function PeerFile({channel}:{channel:RTCDataChannel}) {
    const [ready,setReady]=useState(false);
    const [status,setStatus]=useState('');
    const [offer,setOffer]=useState<Offer>();
    const [download,setDownload]=useState<{name:string;url:string}>();
    const [busy,setBusy]=useState(false);
    const current=useRef<Transfer|undefined>(undefined);
    const progress=useRef(0);
    useEffect(()=>()=>{if(download)URL.revokeObjectURL(download.url);},[download]);

    function control(id:string,kind:string,extra:object={}) {
        channel.send(JSON.stringify({id,kind,...extra}));
    }
    function finish(message:string,notify=false) {
        const job=current.current;
        current.current=undefined;
        if(job?.writer) void job.writer.abort().catch(()=>{});
        if(job && notify && channel.readyState==='open') {
            try { control(job.id,'cancel'); } catch {}
        }
        setStatus(message);setOffer(undefined);setBusy(false);
    }
    function update(job:Transfer) {
        progress.current=Date.now();
        setStatus(job.name+' · '+Math.floor(100*job.offset/job.size)+'%');
    }
    function request(job:Transfer) {
        job.credit=Math.min(windowBytes,job.size-job.offset);
        control(job.id,'read',{offset:job.offset});
    }
    async function accept() {
        const job=current.current;
        if(!job || job.file || job.pending || job.accepted)return;
        job.pending=true;
        setOffer(undefined);
        try {
            if(picker) {
                const destination=await picker.call(window,{suggestedName:job.name+'.download'});
                if(current.current!==job)return;
                const writer=(await destination.createWritable()).getWriter();
                if(current.current!==job){await writer.abort();return;}
                job.writer=writer;
            } else if(job.size>memoryLimit) throw Error();
            job.accepted=true;
            update(job);
            request(job);
        } catch {if(current.current===job)finish('Save canceled or unavailable.',true);}
    }
    function send(file:File) {
        if(current.current || !file.size || file.size>maxSize) return setStatus('Choose a nonempty file up to 2 GiB.');
        const job={id:crypto.randomUUID(),name:clean(file.name),size:file.size,file,offset:0,parts:[],credit:0};
        current.current=job;
        progress.current=Date.now();
        setBusy(true);setStatus('Waiting for approval · '+job.name);
        try {control(job.id,'offer',{name:job.name,size:file.size});}
        catch {finish('Could not offer the file.');}
    }

    useEffect(()=>{
        channel.binaryType='arraybuffer';
        let active=true;
        let supported=false;
        const open=()=>{if(channel.readyState==='open')channel.send('hello');};
        const close=()=>{setReady(false);finish('Transfer channel closed.');};
        let queue=Promise.resolve();
        let queued=0;
        async function receive(data:unknown) {
            if(data==='hello' || data==='ready'){
                if(data==='hello')channel.send('ready');
                supported=true;
                setReady(true);
                return;
            }
            if(!supported)return;
            const job=current.current;
            if(typeof data==='string'){
                if(data.length>2048)throw Error();
                const item=JSON.parse(data);
                if(typeof item.id!=='string'||!/^[a-f0-9-]{36}$/.test(item.id))throw Error();
                if(item.kind==='offer'){
                    if(job || !Number.isSafeInteger(item.size)||item.size<1||item.size>maxSize||
                        typeof item.name!=='string')return control(item.id,'cancel');
                    const incoming={id:item.id,name:clean(item.name),size:item.size,offset:0,parts:[],credit:0};
                    current.current=incoming;progress.current=Date.now();
                    setOffer(incoming);setBusy(true);setStatus('Incoming file');
                    return;
                }
                if(!job || item.id!==job.id)return;
                if(item.kind==='cancel')return finish('Transfer declined or canceled.');
                if(!job.file)return;
                if(item.kind==='received' && job.offset===job.size)return finish('Peer received the file.');
                if(item.kind!=='read'||item.offset!==job.offset||job.offset>=job.size)throw Error();
                const end=Math.min(job.size,job.offset+windowBytes);
                const bytes=await job.file.slice(job.offset,end).arrayBuffer();
                if(!active||current.current!==job)return;
                if(bytes.byteLength!==end-job.offset || channel.bufferedAmount>2*windowBytes)throw Error();
                for(let i=0;i<bytes.byteLength;i+=chunk)channel.send(bytes.slice(i,i+chunk));
                job.offset=end;update(job);
                return;
            }
            if(!job || job.file || !job.accepted)return;
            if(!(data instanceof ArrayBuffer)||data.byteLength!==Math.min(chunk,job.credit))throw Error();
            if(job.writer)await job.writer.write(new Uint8Array(data));
            else job.parts.push(data);
            if(!active||current.current!==job)return;
            job.credit-=data.byteLength;
            job.offset+=data.byteLength;
            if(job.credit)return;
            update(job);
            if(job.offset<job.size)return request(job);
            if(job.writer){await job.writer.close();job.writer=undefined;}
            if(!active||current.current!==job)return;
            if(!picker)setDownload({url:URL.createObjectURL(new Blob(job.parts,{type:'application/octet-stream'})),name:job.name});
            control(job.id,'received');
            finish(picker?'File saved.':'File received. Select Download to save it.');
        }
        const message=(event:MessageEvent)=>{
            if(++queued>40){channel.close();close();return;}
            queue=queue.then(()=>active?receive(event.data):undefined)
                .catch(()=>{if(active)finish('Transfer interrupted. Offer the file again.',true);})
                .finally(()=>{queued--;});
        };
        const timer=setInterval(()=>{
            if(current.current && Date.now()-progress.current>120000)finish('Transfer timed out.',true);
        },5000);
        channel.addEventListener('message',message);
        channel.addEventListener('open',open);
        channel.addEventListener('close',close);
        setReady(false);
        open();
        return ()=>{
            active=false;clearInterval(timer);
            channel.removeEventListener('message',message);
            channel.removeEventListener('open',open);
            channel.removeEventListener('close',close);
            const job=current.current;
            current.current=undefined;
            if(job?.writer)void job.writer.abort().catch(()=>{});
            if(job && channel.readyState==='open')try{control(job.id,'cancel');}catch{}
        };
    },[channel]);
    if(!ready && !download)return null;
    return <div className="flex flex-wrap items-center justify-center gap-2 p-2 text-sm text-white bg-slate-900">
        {!busy && ready && <label className="cursor-pointer text-sky-300 focus-within:underline">Send file directly
            <input type="file" className="sr-only" onChange={event=>{
                const file=event.target.files?.[0];event.target.value='';if(file)send(file);
            }}/></label>}
        <span role="status" className="truncate max-w-full">{status}</span>
        {offer && <>
            <span className="break-all">{offer.name} · {offer.size.toLocaleString()} bytes</span>
            {picker || offer.size<=memoryLimit
                ? <button type="button" onClick={accept} className="text-sky-300">Accept file</button>
                : <span>Direct saving requires a compatible browser for files over 32 MiB.</span>}
        </>}
        {busy && <button type="button" onClick={()=>finish('Canceled.',true)}>{offer?'Decline':'Cancel transfer'}</button>}
        {download && <><a href={download.url} download={download.name+'.download'} className="text-sky-300">Download {download.name}</a>
            <button type="button" onClick={()=>setDownload(undefined)}>Dismiss</button></>}
    </div>;
}
