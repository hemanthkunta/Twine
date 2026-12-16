import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi} from 'vitest';
import {encodeSketch,decodeSketch,SketchEditor,sketchPreview} from '../src/components/Sketch';

const lines = [{color:0,points:'0,0 360,200'},{color:3,points:'5,8'}];
it('scales pointer coordinates and sends the new drawing',async()=>{
    const node = document.createElement('div');
    const root = createRoot(node);
    const send=vi.fn().mockResolvedValue(true);
    try {
        await act(async()=>{root.render(<SketchEditor send={send} close={vi.fn()}/>);});
        const svg = node.querySelector('svg')!;
        svg.getBoundingClientRect = ()=>({left:5,top:10,width:180,height:100} as DOMRect);
        svg.setPointerCapture = vi.fn();
        const pointer = (type:string,clientX:number,clientY:number) => act(async()=>{
            svg.dispatchEvent(Object.assign(new MouseEvent(type,{bubbles:true,clientX,clientY}),
                {pointerId:1,isPrimary:true}));
        });
        await pointer('pointerdown',10,15);
        await pointer('pointermove',200,200);
        await pointer('lostpointercapture',200,200);
        await pointer('pointermove',55,60);
        await act(async()=>Array.from(node.querySelectorAll('button')).find(b=>b.textContent==='Send sketch')!.click());
        expect(send).toHaveBeenCalledWith('[Twine sketch v1] 0:10,10 360,200');
    } finally {await act(async()=>root.unmount());}
});
it('accepts bounded sketch text and falls back on malformed snapshots',()=>{
    const text = encodeSketch(lines);
    expect(decodeSketch(text)).toEqual(lines);
    for (const bad of ['plain',text+';',text+' 361,0',text+' 0,201',text+';4:1,1',text+' 1,2'.repeat(1000),text+'<svg>'])
        expect(sketchPreview(bad)).toBeNull();
});
it('keeps a revision on refusal and closes only after acceptance',async()=>{
    const node = document.createElement('div');
    const root = createRoot(node);
    const close=vi.fn();
    const send=vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const button=(text:string)=>Array.from(node.querySelectorAll('button')).find(b=>b.textContent===text)!;
    try {
        await act(async()=>{root.render(<SketchEditor base={encodeSketch(lines)} send={send} close={close}/>);});
        expect(button('Send sketch').disabled).toBe(true);
        await act(async()=>button('Undo').click());
        await act(async()=>button('Send sketch').click());
        expect(close).not.toHaveBeenCalled();
        expect(node.querySelectorAll('polyline')).toHaveLength(1);
        expect(send).toHaveBeenCalledWith(encodeSketch(lines.slice(0,1)));
        await act(async()=>button('Send sketch').click());
        expect(close).toHaveBeenCalledOnce();
    } finally {await act(async()=>root.unmount());}
});
