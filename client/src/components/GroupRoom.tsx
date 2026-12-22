import { attachTracks } from '../services/attachTracks';
import React, { useEffect, useState } from 'react';
import { ApiService } from '../services/api';
import { wsClient } from '../services/ws';
import { watchRoomPeer } from '../services/roomRecovery';

function Tile({ stream, label, local = false }: { stream: MediaStream; label: string; local?: boolean }) {
    const video = React.useRef<HTMLVideoElement>(null);
    const audio = React.useRef<HTMLAudioElement>(null);
    useEffect(() => {
        const pending = new Set<MediaStreamTrack>();
        const sync = () => {
            for (const track of pending) track.removeEventListener('unmute', sync);
            pending.clear();
            // A remote receiver can be announced before its first frame.
            // Starting the WebKit decoder on that empty stream can stall it.
            for (const track of stream.getVideoTracks()) {
                if (track.muted) {
                    pending.add(track);
                    track.addEventListener('unmute', sync);
                }
            }
            if (video.current) attachTracks(video.current, stream.getVideoTracks().filter(track => !track.muted));
            if (audio.current) attachTracks(audio.current, stream.getAudioTracks());
        };
        sync();
        stream.addEventListener('addtrack', sync);
        stream.addEventListener('removetrack', sync);
        return () => {
            for (const track of pending) track.removeEventListener('unmute', sync);
            stream.removeEventListener('addtrack', sync);
            stream.removeEventListener('removetrack', sync);
        };
    }, [stream]);
    return <figure className="relative overflow-hidden rounded-xl bg-slate-900">
        <video ref={video} autoPlay playsInline muted className="w-full h-full object-contain" />
        {!local && <audio ref={audio} autoPlay />}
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
    const [display, setDisplay] = useState<MediaStream>();
    const [shareNotice, setShareNotice] = useState('');
    const [switching, setSwitching] = useState(false);
    const share = React.useRef<() => void>(() => {});
    useEffect(() => {
        let stopped = false;
        let joined = false;
        let media: MediaStream | undefined;
        let configuration: RTCConfiguration;
        const peers = new Map<string, RTCPeerConnection>();
        let reduced = false;
        let adjustment = Promise.resolve();
        function balanceCamera() {
            if (reduced === (peers.size >= 4)) return;
            reduced = peers.size >= 4;
            adjustment = adjustment.then(async () => {
                if (stopped) return;
                const track = media?.getVideoTracks()[0];
                if (track?.applyConstraints) await track.applyConstraints(reduced
                    ? {width:320,height:180,frameRate:12} : {width:640,height:360,frameRate:24});
            }).catch(() => { if (!stopped) setShareNotice('Could not adjust video quality. Turn off your camera if audio breaks up.'); });
        }
        const watchers = new Map<string, () => void>();
        let screen: MediaStream | undefined;
        let changing = false;
        async function replaceVideo(track: MediaStreamTrack) {
            await Promise.all([...peers.values()].map(async pc => {
                const sender = pc.getSenders().find(sender => sender.track?.kind === 'video');
                if (sender) await sender.replaceTrack(track);
            }));
        }
        async function restoreCamera() {
            const previous = screen;
            screen = undefined;
            previous?.getTracks().forEach(t => t.stop());
            if (stopped || !media) return;
            setDisplay(undefined);
            try { await replaceVideo(media.getVideoTracks()[0]); }
            catch { fail('Camera could not be restored. Rejoin the room.'); }
        }
        share.current = async () => {
            if (changing || stopped || !media) return;
            changing = true;
            setSwitching(true);
            setShareNotice('');
            try {
                if (screen) return await restoreCamera();
                const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
                if (stopped) { stream.getTracks().forEach(t => t.stop()); return; }
                screen = stream;
                const track = stream.getVideoTracks()[0];
                track.onended = () => { if (screen === stream) void restoreCamera(); };
                await replaceVideo(track);
                if (!stopped && screen === stream) setDisplay(stream);
            } catch {
                if (screen) await restoreCamera();
                if (!stopped) setShareNotice('Screen sharing did not start. Check your browser permissions or try again.');
            } finally {
                changing = false;
                if (!stopped) setSwitching(false);
            }
        };
        const queue = new Map<string, RTCIceCandidateInit[]>();
        const signal = (fields: object) => {
            if (wsClient.getIsReady()) wsClient.send('room:signal', { chat, ...fields });
        };
        const remove = (id: string) => {
            watchers.get(id)?.();
            watchers.delete(id);
            peers.get(id)?.close();
            peers.delete(id);
            balanceCamera();
            queue.delete(id);
            setRemote(old => { const copy = { ...old }; delete copy[id]; return copy; });
        };
        const stop = () => {
            if (stopped) return;
            stopped = true;
            if (joined) signal({ action: 'leave' });
            watchers.forEach(dispose => dispose());
            peers.forEach(pc => pc.close());
            peers.clear();
            watchers.clear();
            queue.clear();
            screen?.getTracks().forEach(track => track.stop());
            media?.getTracks().forEach(track => track.stop());
        };
        const fail = (reason: string) => { if (!stopped) { stop(); setError(reason); } };
        const offline = () => fail('Connection lost. Close and rejoin the room.');
        function peer(target: string, offerer = false) {
            const existing = peers.get(target);
            if (existing) return existing;
            const pc = new RTCPeerConnection(configuration);
            peers.set(target, pc);
            balanceCamera();
            media!.getTracks().forEach(track => pc.addTrack(
                track.kind === 'video' && screen ? screen.getVideoTracks()[0] : track, media!));
            pc.onicecandidate = ({ candidate }) => {
                if (candidate && peers.get(target) === pc) signal({ target, candidate });
            };
            pc.ontrack = e => {
                if (peers.get(target) === pc && e.streams[0]) setRemote(old => ({ ...old, [target]: e.streams[0] }));
            };
            watchers.set(target,watchRoomPeer(pc,offerer,
                () => signal({target,description:pc.localDescription}),
                () => {
                    remove(target);
                    setShareNotice('A participant disconnected. They may need to rejoin.');
                }));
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
                        const pc = peer(target,true);
                        await pc.setLocalDescription(await pc.createOffer());
                        if (peers.get(target) === pc) signal({ target, description: pc.localDescription });
                    }
                    return;
                }
                const target = event.from;
                if (event.description?.type === 'answer' && !peers.has(target)) return;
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
                    if (peers.get(target) === pc) signal({ target, description: pc.localDescription });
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
                media = await navigator.mediaDevices.getUserMedia({ audio: true, video: {width:640,height:360,frameRate:24} });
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
        <h2>Group video · {1 + Object.keys(remote).length}/8</h2>
        {error ? <p role="alert">{error}</p> : <>
            {!local ? <p>Opening camera and microphone…</p> : !Object.keys(remote).length &&
                <p>Waiting for others to join from the group header.</p>}
            <div className="grid h-[56vh] w-full max-w-4xl grid-cols-2 md:grid-cols-[repeat(auto-fit,minmax(220px,1fr))] auto-rows-fr gap-2">
                {local && <Tile stream={display ?? local} label={display ? 'Your screen' : 'You'} local />}
                {Object.entries(remote).map(([id, stream]) => <Tile key={id} stream={stream} label={names[id] || id} />)}
            </div>
        </>}
        {shareNotice && <p role="status">{shareNotice}</p>}
        {local && !error && typeof navigator.mediaDevices?.getDisplayMedia === 'function' && <p className="text-sm text-slate-300">
            {display ? 'Sharing your screen. Your camera setting resumes when you stop.' : 'Everyone in the room, including new arrivals, can see a shared screen.'}
        </p>}
        <div className="flex flex-wrap items-center justify-center gap-4">
            {local && !error && <>
                <button onClick={() => { local.getAudioTracks().forEach(t => t.enabled = mute); setMute(!mute); }}>{mute ? 'Unmute' : 'Mute'}</button>
                <button disabled={!!display || switching} onClick={() => { local.getVideoTracks().forEach(t => t.enabled = !camera); setCamera(!camera); }}>{camera ? 'Camera off' : 'Camera on'}</button>
                {typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
                    <button disabled={switching} onClick={() => share.current()}>{display ? 'Stop sharing' : 'Share screen'}</button>}
            </>}
            <button className="rounded-xl bg-red-700 px-4 py-2" onClick={close}>Leave room</button>
        </div>
    </div>;
}
