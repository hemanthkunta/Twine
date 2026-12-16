import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {LiveNote} from '../src/components/LiveNote';

const note=vi.hoisted(()=>({text:'merged',status:'conflict',versions:['first','second'],
    flush:vi.fn(),edit:vi.fn(),resolve:vi.fn()}));
vi.mock('../src/services/useLiveDoc',()=>({useLiveDoc:()=>note}));

it('requires explicit resolution and exposes retry and incomplete history states',async()=>{
    const node=document.createElement('div');
    const root=createRoot(node);
    const draw=async()=>act(async()=>{root.render(<LiveNote open close={vi.fn()} messages={[]} chatId="chat" send={vi.fn()}/>);});
    try {
        await draw();
        expect(node.textContent).toContain('second');
        expect(note.resolve).not.toHaveBeenCalled();
        node.querySelectorAll('button')[1].click();
        expect(note.resolve).toHaveBeenCalledWith('merged');
        note.status='failed';
        await draw();
        node.querySelectorAll('button')[1].click();
        expect(note.flush).toHaveBeenCalledOnce();
        note.status='incomplete';
        await draw();
        expect(node.querySelector('textarea')?.readOnly).toBe(true);
    } finally {await act(async()=>root.unmount());}
});
