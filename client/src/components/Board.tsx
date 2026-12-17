import React,{useRef} from 'react';
import {useBoard,type BoardProps} from '../services/useBoard';
import {marks,decodeSketch} from './Sketch';

export function Board(props:BoardProps) {
  const board=useBoard(props);
  const pointer=useRef<number|null>(null);
  function paint(e:React.PointerEvent<SVGSVGElement>,start=false) {
    if(board.busy || board.failed || !e.isPrimary || e.button>0) return;
    if(start) {
      e.currentTarget.setPointerCapture(e.pointerId);
      pointer.current=e.pointerId;
    }
    if(pointer.current!==e.pointerId) return;
    const r=e.currentTarget.getBoundingClientRect();
    board.draw(360*(e.clientX-r.left)/r.width,200*(e.clientY-r.top)/r.height,start);
  }
  return <details className="mt-2">
    <summary className="text-sky-300 cursor-pointer">Shared whiteboard</summary>
    <p>Each stroke sends a chat message on release. Only recent loaded strokes appear.</p>
    <svg viewBox="0 0 360 200" preserveAspectRatio="none" aria-label="Shared drawing surface"
        className="block touch-none w-full max-w-[min(28rem,104dvh)] bg-white rounded-md"
        onPointerDown={e=>paint(e,true)} onPointerMove={e=>paint(e)}
        onPointerUp={e=>{if(pointer.current===e.pointerId){pointer.current=null;void board.publish();}}}
        onLostPointerCapture={e=>{if(pointer.current===e.pointerId){pointer.current=null;board.reset();}}}>
      <g>{marks(decodeSketch(board.preview)??[])}</g>
      <g>{marks(decodeSketch(board.overlay)??[])}</g>
    </svg>
    {['Ink','Green','Red','Purple'].map((name,i)=><button key={name} type="button" className="p-2 aria-pressed:underline"
      aria-pressed={board.color===i} onClick={()=>board.choose(i)}>{name}</button>)}
    {board.busy?'Sending…':board.failed && <span role="alert">Stroke failed
      <button className="p-2" type="button" onClick={board.publish}>Retry</button>
      <button className="p-2" type="button" onClick={board.reset}>Discard</button></span>}
  </details>;
}
