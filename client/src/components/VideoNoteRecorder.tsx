import React, {useEffect, useRef, useState} from 'react';

export function VideoNoteRecorder({close, send}: {close:()=>void; send:(file:File)=>void}) {
    const video = useRef<HTMLVideoElement>(null);
    const recorder = useRef<MediaRecorder | null>(null);
    const [recording, setRecording] = useState(false);
    const [clip, setClip] = useState<File>();
    const [error, setError] = useState('');
    const [attempt,retry] = useState(0);
    const [interrupted,markInterrupted] = useState(false);
    useEffect(() => {
        let disposed = false;
        let stream: MediaStream | undefined;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        let preview = '';
        function release() {
            clearTimeout(timeout);
            stream?.getTracks().forEach(track => track.stop());
        }
        function stop() {
            if (recorder.current?.state === 'recording') recorder.current.stop();
        }
        function visibility() {
            if (document.hidden && recorder.current?.state === 'recording') {
                markInterrupted(true);
                stop();
            }
        }
        document.addEventListener('visibilitychange',visibility);
        void (async () => {
            try {
                const mimeType = ['video/mp4','video/webm'].find(type => MediaRecorder.isTypeSupported(type));
                if (!mimeType) throw Error();
                stream = await navigator.mediaDevices.getUserMedia({audio:true,video:{facingMode:'user',width:{ideal:640}}});
                if (disposed || document.hidden) { release(); if (!disposed) setError('Recording paused before it started. Try again.'); return; }
                const capture = new MediaRecorder(stream,{mimeType,videoBitsPerSecond:1500000});
                recorder.current = capture;
                const chunks:Blob[] = [];
                capture.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
                capture.onerror = () => { release(); if (!disposed) { setRecording(false); setError('Recording stopped unexpectedly. Try again.'); } };
                capture.onstop = () => {
                    release();
                    if (disposed || !video.current) return;
                    setRecording(false);
                    const file = new File(chunks, mimeType === 'video/mp4' ? 'video-note.mp4' : 'video-note.webm',{type:mimeType});
                    if (!file.size || file.size > 50 * 1024 * 1024) { setError('No usable recording. Try a shorter note.'); return; }
                    const player = video.current;
                    player.srcObject = null;
                    player.autoplay = false;
                    player.muted = false;
                    preview = URL.createObjectURL(file);
                    player.src = preview;
                    setClip(file);
                };
                video.current!.srcObject = stream;
                capture.start();
                setRecording(true);
                timeout = setTimeout(stop,60000);
            } catch { release(); if (!disposed) setError('Check camera and microphone access and browser recording support.'); }
        })();
        return () => {
            disposed = true;
            document.removeEventListener('visibilitychange',visibility);
            stop();
            release();
            if (preview) URL.revokeObjectURL(preview);
        };
    }, [attempt]);
    return <div role="dialog" aria-label="Record video note" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
        <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto space-y-4 rounded-2xl bg-slate-900 p-4 text-white">
            <h3>{clip ? 'Review video note' : recording ? 'Recording · 60 second limit' : 'Video note'}</h3>
            <video ref={video} autoPlay={!clip} muted={!clip} controls={!!clip} playsInline className="w-full max-h-[50dvh] rounded-xl bg-black" />
            {error && <p role="alert">{error}</p>}
            {!error && interrupted && <p role="status">Recording stopped when you left the tab. Review the clip or record again.</p>}
            <p className="text-sm text-slate-300">Sending uploads the full frame. Media is not end-to-end encrypted.</p>
            <div className="flex flex-wrap gap-3 justify-between [&>button]:min-h-11">
                <button onClick={close}>Discard</button>
                {(error || clip) && <button type="button" className="text-sky-300" onClick={() => {
                    setClip(undefined);
                    setError('');
                    markInterrupted(false);
                    if (video.current) video.current.removeAttribute('src');
                    retry(value => value+1);
                }}>{error ? 'Retry recording' : 'Record again'}</button>}
                {!error && recording && <button onClick={() => {
                    if (recorder.current?.state === 'recording') recorder.current.stop();
                }}>Stop recording</button>}
                {!error && clip && <button onClick={() => send(clip)}>Send video note</button>}
            </div>
        </div>
    </div>;
}
