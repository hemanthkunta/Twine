import { useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, Track, type Participant } from 'livekit-client';
import { ApiService } from '../services/api';

function Media({track, self}:{track:Track; self:boolean}) {
    const host = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!host.current) return;
        const element = track.attach();
        element.muted = self;
        element.className = 'w-full max-h-[55vh] object-contain rounded-lg bg-black';
        host.current.appendChild(element);
        return () => { track.detach(element); element.remove(); };
    },[track,self]);
    return <div ref={host}/>;
}

function Tile({peer,self}:{peer:Participant; self:boolean}) {
    const tracks = Array.from(peer.trackPublications.values());
    return <article className="rounded-xl bg-slate-900 p-3 min-w-0">
        {tracks.map(pub => pub.track && !(self && pub.kind === Track.Kind.Audio)
            && <Media key={pub.trackSid} track={pub.track} self={self}/>)}
        <p className="truncate">{self ? 'You' : peer.name || peer.identity}</p>
        <small>{peer.isMicrophoneEnabled ? 'Mic on' : 'Muted'} · {peer.isCameraEnabled ? 'Camera on' : 'Camera off'}</small>
    </article>;
}

export default function LargeRoom({chat,close}:{chat:string;close:()=>void}) {
    const [room,setRoom] = useState<Room>();
    const [state,setState] = useState('Connecting');
    const [notice,setNotice] = useState('');
    const [busy,setBusy] = useState(false);
    const [attempt,retry] = useState(0);
    const [,render] = useState(0);
    useEffect(()=>{
        let active = true;
        const session = new Room({adaptiveStream:true,dynacast:true});
        const refresh = () => { if (active) render(n=>n+1); };
        setState('Connecting');
        setRoom(undefined);
        setNotice('');
        session.on(RoomEvent.ParticipantConnected,refresh)
            .on(RoomEvent.ParticipantDisconnected,refresh)
            .on(RoomEvent.TrackSubscribed,refresh)
            .on(RoomEvent.TrackUnsubscribed,refresh)
            .on(RoomEvent.TrackMuted,refresh)
            .on(RoomEvent.TrackUnmuted,refresh)
            .on(RoomEvent.LocalTrackPublished,refresh)
            .on(RoomEvent.LocalTrackUnpublished,refresh)
            .on(RoomEvent.AudioPlaybackStatusChanged,refresh)
            .on(RoomEvent.Reconnecting,()=>setState('Reconnecting'))
            .on(RoomEvent.Reconnected,()=>setState('Connected'))
            .on(RoomEvent.Disconnected,()=>{ if(active){setRoom(undefined);setState('Disconnected');} });
        void (async()=>{
            try {
                const grant = await ApiService.joinLargeRoom(chat);
                if (!active) return;
                if (grant.url !== 'ws://127.0.0.1:7880') throw Error('Unexpected endpoint');
                await session.connect(grant.url,grant.token);
                if (!active) { await session.disconnect(); return; }
                setRoom(session);
                setState('Connected');
            } catch {
                if (active) {
                    setState('Disconnected');
                    setNotice('Could not join. Check group access, room capacity and the local media server.');
                }
                void session.disconnect();
            }
        })();
        return ()=>{active=false;session.removeAllListeners();void session.disconnect();};
    },[chat,attempt]);

    const me = room?.localParticipant;
    async function change(action:()=>Promise<unknown>) {
        if (busy) return;
        setBusy(true);
        setNotice('');
        try { await action(); }
        catch { setNotice('Media unavailable. Check your browser permissions and try again.'); }
        finally {setBusy(false);}
    }
    const style = 'rounded-lg bg-slate-700 px-4 py-2 disabled:opacity-50';
    return <section role="dialog" aria-modal="true" aria-label="Large group call"
        className="fixed inset-0 z-[100] flex flex-col gap-4 bg-slate-950 text-white p-4">
        <header className="flex items-center justify-between flex-wrap gap-2">
            <h2 role="status">{state}{room && ' · '+(room.remoteParticipants.size+1)+' / 32'}</h2>
            <button autoFocus className="bg-red-700 rounded-lg px-4 py-2" onClick={close}>Leave room</button>
        </header>
        <p className="text-sm">Local media server · No end-to-end media encryption. Membership changes end this room.</p>
        {notice && <p role="alert">{notice}</p>}
        {state==='Disconnected' && <button className={style} onClick={()=>retry(n=>n+1)}>Rejoin</button>}
        {room && me && <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 content-start flex-1 overflow-auto">
                <Tile peer={me} self/>
                {Array.from(room.remoteParticipants.values()).map(peer=><Tile key={peer.sid} peer={peer} self={false}/>)}
            </div>
            <fieldset disabled={busy || state!=='Connected'} className="flex flex-wrap gap-2 justify-center">
                {!room.canPlaybackAudio && <button className={style} onClick={()=>change(()=>room.startAudio())}>Enable sound</button>}
                <button className={style} onClick={()=>change(()=>me.setMicrophoneEnabled(!me.isMicrophoneEnabled))}>{me.isMicrophoneEnabled?'Mute':'Unmute'}</button>
                <button className={style} onClick={()=>change(()=>me.setCameraEnabled(!me.isCameraEnabled))}>{me.isCameraEnabled?'Turn camera off':'Turn camera on'}</button>
                <button className={style} onClick={()=>change(()=>me.setScreenShareEnabled(!me.isScreenShareEnabled))}>{me.isScreenShareEnabled?'Stop sharing':'Share screen'}</button>
            </fieldset>
        </>}
    </section>;
}
