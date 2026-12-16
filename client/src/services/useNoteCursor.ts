import {useEffect,useRef,useState} from 'react';

type Wire = {send:(type:string,data:any)=>unknown;on:(type:string,handler:(event:any)=>void)=>()=>unknown};
const event='chat:note_cursor';
type Peer={user_id:string;name:string;offset:number;until:number};
export function useNoteCursor(chat:string,open:boolean,wire?:Wire|null) {
    const [enabled,set]=useState(false);
    const [peers,update]=useState<Peer[]>([]);
    const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
    useEffect(()=>{
        if (!open || !wire) { set(false); return; }
        const off=wire.on(event,frame=>{
            const p=frame?.payload ?? frame;
            if(p?.chat_id!==chat || typeof p.user_id!=='string' || typeof p.name!=='string' ||
                !Number.isInteger(p.offset) || p.offset<0 || p.offset>1000) return;
            update(old=>[...old.filter(row=>row.user_id!==p.user_id).slice(-7),{...p,until:Date.now()+6000}]);
        });
        const cleanup=setInterval(()=>update(old=>old.some(row=>row.until<=Date.now())?
            old.filter(row=>row.until>Date.now()):old),500);
        return ()=>{off(); clearInterval(cleanup); clearTimeout(timer.current); update([]);};
    },[chat,open,wire]);
    function move(offset:number) {
        if(!open || !enabled || !wire) return;
        clearTimeout(timer.current);
        timer.current=setTimeout(()=>wire.send(event,{chat_id:chat,offset}),200);
    }
    function toggle(){clearTimeout(timer.current);set(!enabled);}
    return {enabled,toggle,move,peers};
}
