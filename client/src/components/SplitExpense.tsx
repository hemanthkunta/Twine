import React, {useEffect, useRef, useState} from 'react';

// Only ship reviewed, bundled documents. No chat state, external URLs or
// account identifiers are passed to the opaque-origin child.
const documentSource = `<!doctype html><html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
body{margin:0;color:#eef6ff;font:15px system-ui}label{display:block;margin-bottom:12px}
input,button{display:block;font:inherit;width:100%;box-sizing:border-box;padding:10px;margin-top:4px;border:1px solid #547088;background:#122335;color:white;border-radius:10px}
button{background:#1d58ad;cursor:pointer;font-weight:600}
</style></head><body>
<form><label>Total in rupees<input id="total" type="number" required min="0.01" max="99999999.99" step=".01" inputmode="decimal"></label>
<label>People including you<input id="people" type="number" required min="2" max="5000" step="1" value="2"></label>
<button>Calculate shares</button></form>
<script>
document.querySelector('form').onsubmit=function(e){
  e.preventDefault();
  parent.postMessage({type:'twine.expense.v1',paise:Math.round(document.querySelector('#total').valueAsNumber*100),people:document.querySelector('#people').valueAsNumber},'*')
}
</script></body></html>`;

export function SplitExpense({close,insert}:{close:()=>void;insert:(text:string)=>void}) {
    const frame = useRef<HTMLIFrameElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const [preview,setPreview] = useState('');
    useEffect(()=>{
        const modal = dialog.current!;
        modal.showModal();
        function receive(event:MessageEvent) {
            if (!frame.current || event.source!==frame.current.contentWindow || event.origin!=='null') return;
            if (event.data?.type!=='twine.expense.v1') return;
            const {paise,people} = event.data;
            if (!Number.isSafeInteger(paise) || paise<1 || paise>9999999999 ||
                !Number.isInteger(people) || people<2 || people>5000) return;
            const money = (amount:number) => '₹'+(amount/100).toFixed(2);
            const base = Math.floor(paise/people);
            const extra = paise % people;
            setPreview('Split '+money(paise)+' between '+people+' people\n'+
                (extra ? extra+' × '+money(base+1)+' and '+(people-extra)+' × '+money(base)
                       : money(base)+' each'));
        }
        window.addEventListener('message',receive);
        return ()=>{window.removeEventListener('message',receive);modal.close();};
    },[]);
    return <dialog ref={dialog} onCancel={close} aria-label="Split an expense"
        className="m-auto rounded-2xl bg-slate-900 text-white p-5 w-[min(24rem,94vw)] backdrop:bg-black/60">
        <div className="flex items-center justify-between"><strong>Split an expense</strong>
            <button type="button" onClick={close} className="p-2 text-sky-200">Close</button></div>
        <p className="my-3 text-sm text-slate-300">This calculator runs locally. It cannot read the conversation.</p>
        <iframe ref={frame} title="Expense calculator" sandbox="allow-scripts" referrerPolicy="no-referrer"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
            className="w-full h-60" srcDoc={documentSource}/>
        {preview && <div className="space-y-3">
            <p role="status" className="whitespace-pre-wrap">{preview}</p>
            <button type="button" className="bg-blue-700 p-3 rounded-xl w-full" onClick={()=>insert(preview)}>Add this split to draft</button>
        </div>}
    </dialog>;
}
