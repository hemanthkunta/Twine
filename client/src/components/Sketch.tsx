import React, {useRef, useState} from 'react';

const prefix = '[Twine sketch v1] ';
const colors = ['#15324a','#057964','#b52e47','#6445c7'];
const names = ['Ink','Green','Red','Purple'];
type Stroke = { color: number; points: string };
const limit = 3800;

export function encodeSketch(lines: Stroke[]) {
    return prefix + lines.map(line => line.color + ':' + line.points).join(';');
}

export function decodeSketch(text?: string): Stroke[] | null {
    if (!text?.startsWith(prefix) || text.length > limit) return null;
    const lines: Stroke[] = [];
    for (const item of text.slice(prefix.length).split(';')) {
        if (!/^[0-3]:\d{1,3},\d{1,3}( \d{1,3},\d{1,3})*$/.test(item)) return null;
        const points = item.slice(2);
        for (const point of points.split(' ')) {
            const [x,y] = point.split(',').map(Number);
            if (x > 360 || y > 200) return null;
        }
        lines.push({color:Number(item[0]),points});
    }
    return lines;
}

export function marks(lines: Stroke[]) {
    return lines.map(({color,points},i) => <polyline key={i}
        points={points.includes(' ') ? points : points+' '+points}
        stroke={colors[color]} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none"/>);
}

export function sketchPreview(text:string) {
    const lines = decodeSketch(text);
    return lines && <div>
        <svg role="img" aria-label="Shared sketch" viewBox="0 0 360 200"
            className="w-72 max-w-full rounded-lg bg-white">{marks(lines)}</svg>
        <span className="text-xs">Reply and choose Sketch to add a revision</span>
    </div>;
}

export function SketchEditor({base,send,close}:{
    base?:string; send:(text:string)=>Promise<boolean>; close:()=>void;
}) {
    const [lines,setLines] = useState(() => decodeSketch(base) ?? []);
    const [color,choose] = useState(0);
    const [busy,setBusy] = useState(false);
    const [error,report] = useState('');
    const pointer = useRef<number | null>(null);
    function draw(e:React.PointerEvent<SVGSVGElement>,start:boolean) {
        if (busy || !e.isPrimary || (!start && pointer.current !== e.pointerId)) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.max(0,Math.min(360,Math.round((e.clientX-rect.left)*360/rect.width)));
        const y = Math.max(0,Math.min(200,Math.round((e.clientY-rect.top)*200/rect.height)));
        const point = x+','+y;
        if (start) {
            e.currentTarget.setPointerCapture(e.pointerId);
            pointer.current = e.pointerId;
        }
        const last = lines[lines.length-1];
        if (!start && (!last || last.points.split(' ').pop() === point)) return;
        const next = start ? [...lines,{color,points:point}] :
            [...lines.slice(0,-1),{...last,points:last.points+' '+point}];
        // Match the mobile preview budget of 384 segments, including single dots.
        if (encodeSketch(next).length > limit ||
            next.reduce((sum,line)=>sum+Math.max(1,line.points.split(' ').length-1),0)>384) {
            pointer.current = null;
            report('Sketch full. Undo a stroke or send this version.');
            return;
        }
        report('');
        setLines(next);
    }
    return <fieldset disabled={busy} aria-label="Sketch" className="absolute bottom-16 left-2 z-30 w-96 max-w-[95%] bg-slate-800 text-white p-3 rounded-xl shadow-lg">
        <legend className="sr-only">Sketch</legend>
        <svg aria-label="Drawing surface" viewBox="0 0 360 200" preserveAspectRatio="none"
            className="w-full touch-none rounded-lg bg-white"
            onPointerDown={e=>draw(e,true)} onPointerMove={e=>draw(e,false)}
            onLostPointerCapture={()=>{pointer.current=null;}}>{marks(lines)}</svg>
        <div className="flex gap-2 items-center flex-wrap mt-2 text-sm">
            {colors.map((paint,i)=><button type="button" key={paint} aria-label={names[i]}
                aria-pressed={color===i} onClick={()=>choose(i)} style={{background:paint}}
                className={'rounded-full w-7 h-7 border '+(color===i?'ring-2 ring-sky-300':'')}/>)}
            <button type="button" disabled={!lines.length} onClick={()=>{setLines(lines.slice(0,-1));report('');}}>Undo</button>
            <button type="button" onClick={close}>Cancel</button>
            <button type="button" className="text-sky-300 disabled:opacity-50"
                disabled={!lines.length || encodeSketch(lines)===base} onClick={async()=>{
                    setBusy(true);
                    try { if (await send(encodeSketch(lines))) { close(); return; } }
                    catch { /* preserve the sketch on refusal */ }
                    finally { setBusy(false); }
                    report('Sketch could not be sent. Try again.');
                }}>Send sketch</button>
        </div>
        <p role="status" className="text-xs mt-2">{error || 'Sends a separate copy. Unsupported clients show encoded text.'}</p>
    </fieldset>;
}
