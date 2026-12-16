import {useMemo,useRef,useState} from 'react';

const prefix = '[Twine board v1] ';
type Row = {chat_id:string;sender_id:string;content_text?:string|null;is_deleted?:boolean;is_edited?:boolean;expires_at?:string|null};
export type BoardProps = {chatId:string;messages:readonly Row[];send:(text:string)=>Promise<boolean>};

// Immutable strokes commute. Sort by logical clock, sender and payload even if
// gateways deliver edits in different orders. Only draw the last 384 segments.
export function readBoard(chatId:string,messages:readonly Row[]) {
  const unique = new Map<string,{clock:number;stroke:string}>();
  let clock=0;
  for(const m of messages) {
    if(m.chat_id!==chatId || m.is_deleted || m.is_edited || m.expires_at ||
        !m.content_text?.startsWith(prefix) || m.content_text.length>1500) continue;
    try {
      const [room,time,stroke]=JSON.parse(m.content_text.slice(prefix.length));
      if(room!==chatId || !Number.isSafeInteger(time) || time<1 || time>=Number.MAX_SAFE_INTEGER ||
          typeof stroke!=='string' || !/^[0-3]:\d{1,3},\d{1,3}( \d{1,3},\d{1,3}){0,127}$/.test(stroke)) continue;
      if(stroke.slice(2).split(' ').some(p=>{
        const [x,y]=p.split(',').map(Number);
        return x>360 || y>200;
      })) continue;
      clock=Math.max(clock,time);
      unique.set(JSON.stringify([m.sender_id,stroke,time]),{clock:time,stroke});
    } catch { continue; }
  }
  const sorted = [...unique].sort(([a,x],[b,y])=>y.clock-x.clock || (a<b?1:-1));
  let budget=384;
  const strokes:string[]=[];
  for(const [,entry] of sorted) {
    budget-=Math.max(1,entry.stroke.split(' ').length-1);
    if(budget<0) break;
    strokes.push(entry.stroke);
  }
  return {clock,preview:'[Twine sketch v1] '+strokes.reverse().join(';'),trimmed:strokes.length<unique.size};
}

export function useBoard({chatId,messages,send}:BoardProps) {
  const board=useMemo(()=>readBoard(chatId,messages),[chatId,messages]);
  const [color,choose]=useState(0);
  const [line,setLine]=useState('');
  const [busy,setBusy]=useState(false);
  const [failed,fail]=useState(false);
  const current=useRef('');
  const locked=useRef(false);
  const time=useRef(0);
  const payload=useRef('');
  function reset() {
    payload.current='';
    current.current='';
    setLine('');
    fail(false);
  }
  function draw(x:number,y:number,start=false) {
    if(locked.current || failed || (!start && !current.current) || !Number.isFinite(x+y)) return;
    const point=Math.max(0,Math.min(360,Math.round(x)))+','+Math.max(0,Math.min(200,Math.round(y)));
    if(start) current.current=color+':'+point;
    else {
      const parts=current.current.slice(2).split(' ');
      if(parts.length>=128) return;
      const [a,b]=parts[parts.length-1].split(',').map(Number);
      if(Math.hypot(a-x,b-y)<3) return;
      current.current+=' '+point;
    }
    setLine(current.current);
  }
  async function publish() {
    if(!current.current || locked.current) return;
    locked.current=true;
    setBusy(true);
    if(!payload.current) {
      time.current=Math.max(board.clock,time.current)+1;
      payload.current=prefix+JSON.stringify([chatId,time.current,current.current]);
    }
    try { if(await send(payload.current)) reset(); else fail(true); }
    catch { fail(true); }
    finally { locked.current=false;setBusy(false); }
  }
  return {choose,color,draw,publish,reset,busy,failed,...board,
    overlay:line?'[Twine sketch v1] '+line:''};
}
