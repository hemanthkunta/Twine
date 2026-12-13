import React, { useEffect, useState } from 'react';
import { ApiService } from '../services/api';
import { wsClient } from '../services/ws';

function Tile({ stream, label, local = false }: { stream: MediaStream; label: string; local?: boolean }) {
    return <figure className="relative overflow-hidden rounded-xl bg-slate-900">
        <video ref={el => { if (el && el.srcObject !== stream) el.srcObject = stream; }}
            autoPlay playsInline muted={local} className="w-full h-full object-contain" />
        <figcaption className="absolute left-2 bottom-2 bg-black/70 rounded p-1 text-sm">{label}</figcaption>
    </figure>;
}

export function GroupRoom({ chat, close }: { chat: string; close: () => void }) {
    const [local, setLocal] = useState<MediaStream>();
    const [remote, setRemote] = useState<Record<string, MediaStream>>({});
    const [names, setNames] = useState<Record<string, string>>({});
    const [error, setError] = useState('');
    const [mute, setMute] = useState(false);
    const [camera, setCamera] = useState(true);
    useEffect(() => {
        let stopped = false;
        let joined = false;
        let media: MediaStream | undefined;
        let configuration: RTCConfiguration;
        const peers = new Map<string, RTCPeerConnection>();
        const queue = new Map<string, RTCIceCandidateInit[]>();
        const signal = (fields: object) => {
            if (wsClient.getIsReady()) wsClient.send('room:signal', { chat, ...fields });
        };
        const remove = (id: string) => {
            peers.get(id)?.close();
            peers.delete(id);
            queue.delete(id);
            setRemote(old => { const copy = { ...old }; delete copy[id]; return copy; });
        };
        const stop = () => {
            if (stopped) return;
            stopped = true;
            if (joined) signal({ action: 'leave' });
            peers.forEach(pc => pc.close());
            media?.getTracks().forEach(track => track.stop());
        };
        const fail = (reason: string) => { if (!stopped) { stop(); setError(reason); } };
        const offline = () => fail('Connection lost. Close and rejoin the room.');
        function peer(target: string) {
            const existing = peers.get(target);
            if (existing) return existing;
            const pc = new RTCPeerConnection(configuration);
            peers.set(target, pc);
            media!.getTracks().forEach(track => pc.addTrack(track, media!));
            pc.onicecandidate = ({ candidate }) => {
                if (candidate && !stopped) signal({ target, candidate });
            };
            pc.ontrack = e => {
                if (!stopped && e.streams[0]) setRemote(old => ({ ...old, [target]: e.streams[0] }));
            };
            pc.onconnectionstatechange = () => {
                if (pc.connectionState === 'failed') remove(target);
            };
            return pc;
        }
        const unsubscribe = wsClient.on('room:event', async event => {
            if (stopped || !joined || event.chat !== chat) return;
            try {
                if (event.error) return fail(event.error);
                if (event.left) return remove(event.left);
                // Only the newcomer offers. Existing peers answer independently.
                if (event.peers) {
                    for (const target of event.peers) {
                        const pc = peer(target);
                        await pc.setLocalDescription(await pc.createOffer());
                        if (!stopped) signal({ target, description: pc.localDescription });
                    }
                    return;
                }
                const target = event.from;
                const pc = peer(target);
                if (event.candidate) {
                    if (pc.remoteDescription) await pc.addIceCandidate(event.candidate);
                    else queue.set(target, [...(queue.get(target) ?? []), event.candidate]);
                    return;
                }
                await pc.setRemoteDescription(event.description);
                for (const candidate of queue.get(target) ?? []) await pc.addIceCandidate(candidate);
                queue.delete(target);
                if (event.description.type === 'offer') {
                    await pc.setLocalDescription(await pc.createAnswer());
                    if (!stopped) signal({ target, description: pc.localDescription });
                }
            } catch { fail('Media negotiation failed. Close and rejoin the room.'); }
        });
        window.addEventListener('ws:not-ready', offline);
        void (async () => {
            try {
                const [turn, members] = await Promise.all([ApiService.getTurnCredentials(), ApiService.getChatMembers(chat)]);
                if (stopped) return;
                setNames(Object.fromEntries(members.members.map(m => [m.user_id, m.user?.display_name || m.user?.username || m.user_id])));
                configuration = { iceServers: [{ urls: turn.urls, username: turn.username, credential: turn.credential }] };
                media = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
                if (stopped) { media.getTracks().forEach(t => t.stop()); return; }
                setLocal(media);
                if (!wsClient.getIsReady()) return offline();
                joined = true;
                signal({ action: 'join' });
            } catch { fail('Cannot join. Check the network, camera and microphone permissions.'); }
        })();
        return () => { unsubscribe(); window.removeEventListener('ws:not-ready', offline); stop(); };
    }, [chat]);
    return <div role="dialog" aria-label="Group video room" className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-[#101924] p-4 text-white">
        <h2>Group video · {1 + Object.keys(remote).length}/4</h2>
        {error ? <p role="alert">{error}</p> : <>
            {!local ? <p>Opening camera and microphone…</p> : !Object.keys(remote).length &&
                <p>Waiting for others to join from the group header.</p>}
            <div className="grid max-h-[65vh] w-full max-w-4xl grid-cols-2 auto-rows-fr gap-2">
                {local && <Tile stream={local} label="You" local />}
                {Object.entries(remote).map(([id, stream]) => <Tile key={id} stream={stream} label={names[id] || id} />)}
            </div>
        </>}
        <div className="flex flex-wrap items-center justify-center gap-4">
            {local && !error && <>
                <button onClick={() => { local.getAudioTracks().forEach(t => t.enabled = mute); setMute(!mute); }}>{mute ? 'Unmute' : 'Mute'}</button>
                <button onClick={() => { local.getVideoTracks().forEach(t => t.enabled = !camera); setCamera(!camera); }}>{camera ? 'Camera off' : 'Camera on'}</button>
            </>}
            <button className="rounded-xl bg-red-700 px-4 py-2" onClick={close}>Leave room</button>
        </div>
    </div>;
}
